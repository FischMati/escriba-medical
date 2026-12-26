import { app, BrowserWindow, dialog, ipcMain, powerMonitor, safeStorage, type MessageBoxOptions } from 'electron'
import { DeviceAccess } from './deviceAccess'
import { devicePrompt } from './devicePrompt'
import { isFake, userDataDir } from '../main/paths'
import { relaunchOptions, stripAppImageEnv } from '../main/relaunch'
import { loadEscribaBridge, type EscribaNativeBridge, type VaultStatusInfo } from './bridge'
import { openVaultDatabase } from './encryptedDb'
import { resolveLegacyEscribaDir } from './legacyPaths'
import type { DbFactory } from './medicalStore'

const DEFAULT_AUTOLOCK_MS = 15 * 60_000

export type GateStatus = VaultStatusInfo & {
  gateBypassed: boolean
  ready: boolean
  /** Solo para la ventana que pregunta: no va en los avisos a todas. */
  recoveryCode?: string
}

const legacyEscribaDir = () => resolveLegacyEscribaDir({ appData: app.getPath('appData') })

export type VaultGateController = {
  /** Bloquea el arranque antes de `openStore(...)` hasta que el usuario cree/desbloquee la bóveda. */
  waitForUnlock(opts: { ensureWindow: () => void }): Promise<void>
  /** Lo que hay que preguntarle a quien quiere salir sin haber confirmado que guardó el código de recuperación. */
  quitWarning(): MessageBoxOptions | undefined
  /** Marca que `store` y los handlers de Yogurt ya están listos y avisa a la UI. */
  markReady(): void
  /** Factory SQLCipher (clave derivada en Rust) o `undefined` solo en modo fake sin gate. */
  dbFactory(): DbFactory | undefined
  /** Registra el cierre ordenado al bloquear (detener grabación, cifrar audio, cerrar DB, zeroize). */
  setLockTeardown(fn: () => Promise<void>, isRecording: () => boolean): void
  /** Indica si la bóveda real está abierta (false en fake mode sin gate). */
  isVaultActive(): boolean
}

export function createVaultGate(
  bridgeLoader: () => EscribaNativeBridge = loadEscribaBridge,
): VaultGateController {
  const bypassed = isFake() && process.env.ESCRIBA_TEST_VAULT_GATE !== '1'
  const saved = new DeviceAccess(userDataDir(), safeStorage, bridgeLoader)
  const supportsRemember = !bypassed && (process.platform === 'darwin' || process.platform === 'win32')
  let opening = false
  let ready = bypassed
  let unlocked = bypassed
  let resolveUnlock: (() => void) | undefined
  let lockTeardown: (() => Promise<void>) | undefined
  let recordingCheck: () => boolean = () => false
  let locking = false
  let screenLocked = false
  let creating: Promise<void> | undefined
  /** El código de recuperación, hasta que la persona confirma que lo guardó. Solo está en memoria: mientras falte confirmarlo, la bóveda no se cierra sola. */
  let unsavedCode: string | undefined
  const deviceState = () => {
    if (screenLocked) return 'locked'
    try { return powerMonitor.getSystemIdleState(Math.max(1, Math.ceil(autoLockMs() / 1000))) }
    catch { return 'unknown' }
  }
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
      if (!unlocked || locking || unsavedCode) return
      if (recordingCheck()) {
        lastActivity = Date.now()
        return
      }
      if (supportsRemember && saved.followsDevice()) {
        const state = deviceState()
        if (state === 'locked') {
          if (ready) void lockNow('device')
          return
        }
        if (state === 'active' || state === 'idle') return
      }
      if (Date.now() - lastActivity >= autoLockMs()) {
        console.info('ESCRIBA VAULT', 'auto-bloqueo por inactividad')
        void lockNow()
      }
    }, 15_000)
    autoLockTimer.unref?.()
  }

  const lockNow = async (reason: 'device' | 'vault' = 'vault'): Promise<boolean> => {
    if (bypassed || !unlocked || locking) return false
    // Only a lock triggered by the OS can retain the right to resume.
    try {
      if (reason !== 'device' || !saved.followsDevice()) saved.requireVerification()
    } catch {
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
    unsavedCode = undefined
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
    ipcMain.handle('escriba:vault:status', async () => {
      // Si la ventana se recargó mientras se creaba la bóveda, ya hay que mostrarle el código.
      await creating
      return { ...getStatus(), recoveryCode: unsavedCode }
    })
    ipcMain.handle('escriba:vault:recovery-saved', () => {
      unsavedCode = undefined
      lastActivity = Date.now()
    })
    ipcMain.handle('escriba:vault:touch', () => {
      // Mirar una sesión en vivo también cuenta como actividad, pero no con el equipo bloqueado.
      if (deviceState() !== 'locked') lastActivity = Date.now()
    })
    // Reading state never opens either the app keyring or Chromium Safe Storage.
    ipcMain.handle('escriba:vault:access', async () => ({
      available: supportsRemember && await devicePrompt(), supported: supportsRemember,
      saved: saved.saved(), automatic: saved.enrolled(), followsDevice: saved.followsDevice(),
      label: process.platform === 'win32' ? 'Windows Hello' : 'Touch ID o la contraseña de tu Mac',
    }))
    ipcMain.handle('escriba:vault:forget', () => saved.forget())

    const saveAccess = (passphrase?: string) => {
      try {
        if (!supportsRemember) throw new Error()
        if (passphrase) saved.remember(passphrase)
        else saved.followDevice()
        return true
      } catch {
        // Never lose a successful unlock or the recovery code if saving fails.
        dialog.showErrorBox('No se guardó el acceso', 'No se pudo activar la apertura automática. Podés volver a intentarlo al desbloquear la bóveda.')
        return false
      }
    }
    /** La contraseña ya cambió: no poder borrar el acceso guardado, que lleva la anterior, no es un error del cambio. */
    const forgetAccess = () => {
      try { saved.forget() }
      catch {
        dialog.showErrorBox('No se borró el acceso guardado', 'La contraseña de la bóveda ya cambió. El acceso guardado en este equipo tiene la anterior y no sirve para abrirla. Para borrarlo, destildá «Recordar contraseña» en Cuenta y bóveda.')
      }
    }
    const open = async <T>(operation: (verified: (pass: string) => void) => Promise<T>, remember?: string, followDevice = false) => {
      if (opening || unlocked || locking) throw new Error('La bóveda ya está abierta o cambiando de estado.')
      opening = true
      try {
        const result = await operation(pass => { remember = pass })
        if ((!remember && !followDevice) || saveAccess(remember)) saved.allowResume()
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
      const consent = args?.remember === true
      return open(verified => saved.open(() => devicePrompt(win), unlock, consent ? verified : undefined), undefined, consent)
    })
    ipcMain.handle('escriba:vault:create', (_e, args: { displayName: string; passphrase: string; remember?: boolean }) => {
      const created = open(async () => {
        if (getStatus().exists) throw new Error('La bóveda ya existe.')
        saved.forget()
        const result = await bridgeLoader().vaultCreate(userDataDir(), args.displayName, args.passphrase)
        unsavedCode = result.recoveryCode
        return result
      }, args.remember === true ? args.passphrase : undefined)
      creating = created.then(() => {}, () => {})
      return created
    })
    ipcMain.handle('escriba:vault:unlock', (_e, args: { passphrase: string; remember?: boolean }) =>
      open(() => unlock(args.passphrase), args.remember === true ? args.passphrase : undefined))
    ipcMain.handle('escriba:vault:recover', (_e, args: { recoveryCode: string; newPassphrase: string }) =>
      open(async () => {
        const profile = await bridgeLoader().vaultRecover(userDataDir(), args.recoveryCode, args.newPassphrase, legacyEscribaDir())
        forgetAccess()
        return profile
      }))
    ipcMain.handle('escriba:vault:change-passphrase', async (_e, args: { currentPassphrase: string; newPassphrase: string }) => {
      if (!unlocked || locking) throw new Error('La bóveda está bloqueada.')
      await bridgeLoader().vaultChangePassphrase(args.currentPassphrase, args.newPassphrase)
      forgetAccess()
      lastActivity = Date.now()
      return true
    })
    ipcMain.handle('escriba:vault:lock', () => lockNow())
  }

  registerIpc()

  if (supportsRemember) {
    powerMonitor.on('lock-screen', () => {
      screenLocked = true
      // Do not interrupt capture. The watch closes the vault once it finishes.
      if (ready && !unsavedCode && saved.followsDevice() && !recordingCheck()) void lockNow('device')
    })
    powerMonitor.on('unlock-screen', () => { screenLocked = false })
  }

  return {
    async waitForUnlock({ ensureWindow }) {
      if (bypassed) return
      const st = getStatus()
      if (!st.unlocked && st.exists && supportsRemember && saved.canResume()) {
        // A system lock relaunches Medical without opening its databases. Wait
        // for OS unlock before consulting the keyring, even on a cold start.
        const initialState = deviceState()
        if (saved.followsDevice() && initialState === 'locked') {
          await new Promise<void>(resolve => {
            const resume = () => {
              powerMonitor.removeListener('unlock-screen', resume)
              app.removeListener('activate', activate)
              resolve()
            }
            const activate = () => { if (deviceState() !== 'locked') resume() }
            powerMonitor.on('unlock-screen', resume)
            app.on('activate', activate)
          })
        }
        // Consume first. Denying an OS prompt or encountering a stale credential
        // must not cause an automatic retry at every launch.
        opening = true
        try {
          const permitted = initialState !== 'unknown' && saved.canResume()
          saved.requireVerification()
          const active = () => {
            const state = deviceState()
            return permitted && (state === 'active' || (state === 'idle' && saved.followsDevice()))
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
      // La ventana es la única forma de entrar y de ver el código: si se cerró, vuelve al tocar el Dock.
      // Si se cae con el código a la vista, se vuelve a cargar.
      app.on('activate', ensureWindow)
      app.on('render-process-gone', (_event, contents) => { if (unsavedCode) contents.reload() })
      await gatePromise
      app.removeListener('activate', ensureWindow)
    },
    quitWarning: () => unsavedCode ? {
      type: 'warning',
      message: 'Todavía no guardaste tu código de recuperación',
      detail: 'Si salís ahora, no se vuelve a mostrar.',
      buttons: ['Volver', 'Salir igual'],
    } : undefined,
    markReady() {
      ready = true
      broadcast('escriba:vault:ready', getStatus())
      if (screenLocked && !unsavedCode && saved.followsDevice() && !recordingCheck()) void lockNow('device')
    },
    dbFactory() {
      return bypassed ? undefined : openVaultDatabase
    },
    setLockTeardown(fn, isRecording) {
      lockTeardown = fn
      recordingCheck = isRecording
    },
    isVaultActive() {
      return !bypassed && unlocked
    },
  }
}
