import { app, BrowserWindow, dialog, ipcMain, powerMonitor, safeStorage } from 'electron'
import { DeviceAccess } from './deviceAccess'
import { devicePrompt } from './devicePrompt'
import { join } from 'node:path'
import { isFake, userDataDir } from '../main/paths'
import { relaunchOptions, stripAppImageEnv } from '../main/relaunch'
import { loadEscribaBridge, type EscribaNativeBridge, type VaultStatusInfo } from './bridge'
import { openVaultDatabase } from './encryptedDb'
import { resolveLegacyEscribaDir } from './legacyPaths'
import type { DbFactory } from '../main/store'

const DEFAULT_AUTOLOCK_MS = 15 * 60_000

export type GateStatus = VaultStatusInfo & {
  gateBypassed: boolean
  ready: boolean
}

export function legacyEscribaDir(): string {
  return (
    resolveLegacyEscribaDir({ appData: app.getPath('appData'), marker: 'vault.db' }) ??
    join(app.getPath('appData'), 'com.fischmati.escriba')
  )
}

export function isVaultGateBypassed(): boolean {
  return isFake() && process.env.ESCRIBA_TEST_VAULT_GATE !== '1'
}

export type VaultGateController = {
  /** Bloquea el arranque antes de `openStore(...)` hasta que el usuario cree/desbloquee la bóveda. */
  waitForUnlock(opts: { ensureWindow: () => void }): Promise<void>
  /** Marca que `store` y los handlers de Yogurt ya están listos y avisa a la UI. */
  markReady(): void
  /** Factory SQLCipher (clave derivada en Rust) o `undefined` solo en modo fake sin gate. */
  dbFactory(): DbFactory | undefined
  /** Registra el cierre ordenado al bloquear (detener grabación, cifrar audio, cerrar DB, zeroize). */
  setLockTeardown(fn: () => Promise<void>, isRecording: () => boolean): void
  /** Ejecuta bloqueo inmediato (manual o por inactividad). */
  lockNow(): Promise<boolean>
  /** Reinicia el contador de auto-bloqueo por actividad del usuario. */
  touch(): void
  /** Indica si la bóveda real está abierta (false en fake mode sin gate). */
  isVaultActive(): boolean
}

export function createVaultGate(
  bridgeLoader: () => EscribaNativeBridge = loadEscribaBridge,
): VaultGateController {
  const bypassed = isVaultGateBypassed()
  const saved = new DeviceAccess(userDataDir(), safeStorage, bridgeLoader)
  const supportsRemember = !bypassed && (process.platform === 'darwin' || process.platform === 'win32')
  let opening = false
  let ready = bypassed
  let unlocked = bypassed
  let resolveUnlock: (() => void) | undefined
  let lockTeardown: (() => Promise<void>) | undefined
  let recordingCheck: () => boolean = () => false
  let locking = false
  let lastActivity = Date.now()
  let autoLockTimer: NodeJS.Timeout | undefined

  const autoLockMs = (): number => {
    const raw = Number(process.env.ESCRIBA_AUTOLOCK_MS)
    return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_AUTOLOCK_MS
  }

  const broadcast = (channel: string, payload?: unknown) => {
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send(channel, payload)
    }
  }

  const getStatus = (): GateStatus => {
    if (bypassed) {
      return {
        exists: true,
        unlocked: true,
        hasLegacy: false,
        legacyPath: null,
        displayName: 'Escriba',
        identityFingerprint: null,
        gateBypassed: true,
        ready: true,
      }
    }
    const st = bridgeLoader().vaultStatus(userDataDir(), legacyEscribaDir())
    return {
      ...st,
      gateBypassed: false,
      ready,
    }
  }

  const startAutoLockWatch = () => {
    if (bypassed || autoLockTimer) return
    autoLockTimer = setInterval(() => {
      if (!unlocked || locking) return
      if (recordingCheck()) {
        lastActivity = Date.now()
        return
      }
      if (Date.now() - lastActivity >= autoLockMs()) {
        console.info('ESCRIBA VAULT', 'auto-bloqueo por inactividad')
        void lockNow()
      }
    }, 15_000)
    autoLockTimer.unref?.()
  }

  const lockNow = async (): Promise<boolean> => {
    if (bypassed || !unlocked || locking) return false
    // A relaunch after Bloquear (including an idle timeout) must stay locked.
    try { saved.requireVerification() } catch {
      dialog.showErrorBox('No se pudo actualizar el acceso', 'Revisá los permisos de la carpeta de Escriba.')
    }
    locking = true
    if (autoLockTimer) {
      clearInterval(autoLockTimer)
      autoLockTimer = undefined
    }
    try {
      await lockTeardown?.()
    } catch (err) {
      console.error('ESCRIBA VAULT teardown al bloquear falló', err)
    }
    try {
      bridgeLoader().vaultLock()
    } catch (err) {
      console.error('ESCRIBA VAULT vaultLock falló', err)
    }
    unlocked = false
    ready = false
    broadcast('escriba:vault:locked', getStatus())
    if (process.env.ESCRIBA_TEST_VAULT_GATE !== '1') {
      stripAppImageEnv()
      app.relaunch(relaunchOptions(process.platform, app.isPackaged, process.execPath, process.env.APPIMAGE))
      app.exit(0)
    }
    locking = false
    return true
  }

  const registerIpc = () => {
    ipcMain.handle('escriba:vault:status', () => getStatus())
    ipcMain.handle('escriba:vault:touch', () => {
      lastActivity = Date.now()
    })
    // Reading state never opens either the app keyring or Chromium Safe Storage.
    ipcMain.handle('escriba:vault:access', async () => ({
      available: supportsRemember && await devicePrompt(), supported: supportsRemember,
      saved: saved.saved(), automatic: saved.enrolled(),
      label: process.platform === 'win32' ? 'Windows Hello' : 'Touch ID o la contraseña de tu Mac',
    }))
    ipcMain.handle('escriba:vault:forget', () => saved.forget())

    const saveAccess = (passphrase: string) => {
      try {
        if (!supportsRemember) throw new Error()
        saved.remember(passphrase)
        return true
      } catch {
        // Never lose a successful unlock or the recovery code if saving fails.
        dialog.showErrorBox('No se guardó el acceso', 'No se pudo activar la apertura automática. Podés volver a intentarlo al desbloquear la bóveda.')
        return false
      }
    }
    const open = async <T>(operation: (verified: (pass: string) => void) => Promise<T>, remember?: string) => {
      if (opening || unlocked || locking) throw new Error('La bóveda ya está abierta o cambiando de estado.')
      opening = true
      try {
        const result = await operation(pass => { remember = pass })
        if (!remember || saveAccess(remember)) saved.allowResume()
        unlocked = true
        lastActivity = Date.now()
        startAutoLockWatch()
        resolveUnlock?.()
        resolveUnlock = undefined
        return result
      } finally { opening = false }
    }
    const unlock = (pass: string) => bridgeLoader().vaultUnlock(userDataDir(), pass, legacyEscribaDir())
    ipcMain.handle('escriba:vault:unlock-saved', (event, args?: { remember?: boolean }) => {
      const win = BrowserWindow.fromWebContents(event.sender)
      if (!win || !saved.saved() || !getStatus().exists) throw new Error('Ingresá tu contraseña.')
      return open(verified => saved.open(() => devicePrompt(win), unlock, args?.remember === true ? verified : undefined))
    })
    ipcMain.handle('escriba:vault:create', (_e, args: { displayName: string; passphrase: string; remember?: boolean }) =>
      open(async () => {
        if (getStatus().exists) throw new Error('La bóveda ya existe.')
        saved.forget()
        return bridgeLoader().vaultCreate(userDataDir(), args.displayName, args.passphrase)
      }, args.remember === true ? args.passphrase : undefined))
    ipcMain.handle('escriba:vault:unlock', (_e, args: { passphrase: string; remember?: boolean }) =>
      open(() => unlock(args.passphrase), args.remember === true ? args.passphrase : undefined))
    ipcMain.handle('escriba:vault:recover', (_e, args: { recoveryCode: string; newPassphrase: string }) =>
      open(async () => {
        const profile = await bridgeLoader().vaultRecover(userDataDir(), args.recoveryCode, args.newPassphrase, legacyEscribaDir())
        saved.forget()
        return profile
      }))
    ipcMain.handle('escriba:vault:change-passphrase', async (_e, args: { currentPassphrase: string; newPassphrase: string }) => {
      if (!unlocked || locking) throw new Error('La bóveda está bloqueada.')
      await bridgeLoader().vaultChangePassphrase(args.currentPassphrase, args.newPassphrase)
      saved.forget()
      lastActivity = Date.now()
      return true
    })
    ipcMain.handle('escriba:vault:lock', () => lockNow())
  }

  registerIpc()

  return {
    async waitForUnlock({ ensureWindow }) {
      if (bypassed) return
      const st = getStatus()
      if (!st.unlocked && st.exists && supportsRemember && saved.canResume()) {
        // Consume first. Denying an OS prompt or encountering a stale credential
        // must not cause an automatic retry at every launch.
        opening = true
        try {
          saved.requireVerification()
          const active = () => {
            try { return powerMonitor.getSystemIdleState(Math.ceil(autoLockMs() / 1000)) === 'active' }
            catch { return false }
          }
          if (active()) {
            await saved.open(async () => saved.enrolled() && active(), async () => { throw new Error() })
            if (active()) {
              saved.allowResume()
              unlocked = true
              lastActivity = Date.now()
              startAutoLockWatch()
              return
            }
            bridgeLoader().vaultLock()
          }
        } catch { /* Keep the password form available without a retry. */ }
        finally { opening = false }
      }
      if (st.unlocked) {
        unlocked = true
        startAutoLockWatch()
        return
      }
      const gatePromise = new Promise<void>((resolve) => {
        resolveUnlock = resolve
      })
      ensureWindow()
      await gatePromise
    },
    markReady() {
      ready = true
      broadcast('escriba:vault:ready', getStatus())
    },
    dbFactory() {
      if (bypassed) return undefined
      return (file: string) => openVaultDatabase(file)
    },
    setLockTeardown(fn, isRecording) {
      lockTeardown = fn
      recordingCheck = isRecording
    },
    lockNow,
    touch() {
      lastActivity = Date.now()
    },
    isVaultActive() {
      return !bypassed && unlocked
    },
  }
}
