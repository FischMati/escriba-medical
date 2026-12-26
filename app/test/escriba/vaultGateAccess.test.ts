import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { app, BrowserWindow, dialog, powerMonitor, safeStorage } from 'electron'
import type { EscribaNativeBridge } from '../../src/escriba/bridge'
import { DeviceAccess } from '../../src/escriba/deviceAccess'
import { devicePrompt } from '../../src/escriba/devicePrompt'
import { createVaultGate } from '../../src/escriba/vaultGate'

const handlers = new Map<string, (event: unknown, arg?: unknown) => unknown>()
let dir: string
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
  app: Object.assign(new EventEmitter(), { getPath: () => dir }),
  powerMonitor: Object.assign(new EventEmitter(), { getSystemIdleState: vi.fn(() => 'active') }),
  BrowserWindow: { fromWebContents: () => ({}), getAllWindows: vi.fn(() => []) },
  dialog: { showErrorBox: vi.fn() },
  ipcMain: { handle: (name: string, handler: (event: unknown) => unknown) => handlers.set(name, handler) },
  safeStorage: {
    isEncryptionAvailable: vi.fn(() => true),
    encryptString: vi.fn(() => Buffer.from('sealed')),
    decryptString: vi.fn(() => 'fictional'),
  },
}})
vi.mock('../../src/main/paths', () => ({ isFake: () => false, userDataDir: () => dir }))
vi.mock('../../src/escriba/devicePrompt', () => ({ devicePrompt: vi.fn(async () => true) }))

const unlock = vi.fn(async () => ({}))
const vaultSealAccess = vi.fn(() => Buffer.from('sealed'))
const vaultOpenAccess = vi.fn(async () => {})
const vaultForgetAccess = vi.fn()
const makeGate = (exists = true, vaultCreate = async () => ({ recoveryCode: 'FICTICIO' })) => createVaultGate(() => ({
  vaultStatus: () => ({ exists, unlocked: false }), vaultCreate,
  vaultRecover: async () => ({ displayName: 'Demo' }), vaultChangePassphrase: async () => {},
  vaultUnlock: unlock, vaultLock: vi.fn(), vaultSealAccess, vaultOpenAccess, vaultForgetAccess,
} as unknown as EscribaNativeBridge))
const call = async (name: string, arg?: unknown) => handlers.get('escriba:vault:' + name)!({ sender: {} }, arg)
const file = () => join(dir, 'medical-access.v1')
const expectNoStorage = () => {
  expect(safeStorage.isEncryptionAvailable).not.toHaveBeenCalled()
  expect(safeStorage.encryptString).not.toHaveBeenCalled()
  expect(safeStorage.decryptString).not.toHaveBeenCalled()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  dir = mkdtempSync(join(tmpdir(), 'medical-gate-'))
  vi.stubEnv('ESCRIBA_LEGACY_DIR', join(dir, 'legacy'))
  vi.stubEnv('ESCRIBA_TEST_VAULT_GATE', '1')
  makeGate()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  app.removeAllListeners()
  powerMonitor.removeAllListeners()
  handlers.clear()
  rmSync(dir, { recursive: true, force: true })
})

it('no consulta Safe Storage al mostrar el bloqueo, entrar con contraseña, abrir Cuenta o volver a bloquear', async () => {
  await expect(call('access')).resolves.toMatchObject({ available: true, saved: false })
  await call('unlock', { passphrase: 'fictional', remember: false })
  await call('access')
  await call('lock')
  await call('access')
  expect(unlock).toHaveBeenCalledOnce()
  expectNoStorage()
})

it('recuerda con el almacén nativo y abre una vez sin consultar Safe Storage', async () => {
  await call('unlock', { passphrase: 'fictional', remember: true })
  expect(readFileSync(join(dir, 'medical-access.v2'), 'utf8')).toBe('sealed')
  await expect(call('access')).resolves.toMatchObject({ saved: true, automatic: true })
  expect(vaultSealAccess).toHaveBeenCalledOnce()
  const restart = makeGate()
  const ensureWindow = vi.fn()
  await restart.waitForUnlock({ ensureWindow })
  expect(ensureWindow).not.toHaveBeenCalled()
  expect(vaultOpenAccess).toHaveBeenCalledExactlyOnceWith(dir, Buffer.from('sealed'))
  expect(restart.isVaultActive()).toBe(true)
  expectNoStorage()
})

it('mantiene el bloqueo explícito después de cerrar y reabrir hasta identificar al usuario', async () => {
  await call('unlock', { passphrase: 'fictional', remember: true })
  await call('lock')
  const restart = makeGate()
  const ensureWindow = vi.fn()
  const waiting = restart.waitForUnlock({ ensureWindow })
  expect(ensureWindow).toHaveBeenCalledOnce()
  expect(vaultOpenAccess).not.toHaveBeenCalled()
  await call('unlock-saved')
  await waiting
  expect(devicePrompt).toHaveBeenCalledOnce()
  expect(vaultOpenAccess).toHaveBeenCalledOnce()
  await call('forget')
  expect(vaultForgetAccess).toHaveBeenCalledOnce()
  await expect(call('access')).resolves.toMatchObject({ saved: false, automatic: false })
  expectNoStorage()
})

it('si se desconoce el estado del equipo o el almacén falla, no encadena intentos de apertura', async () => {
  await call('unlock', { passphrase: 'fictional', remember: true })
  vi.mocked(powerMonitor.getSystemIdleState).mockReturnValueOnce('unknown')
  const ensureWindow = vi.fn()
  void makeGate().waitForUnlock({ ensureWindow })
  expect(vaultOpenAccess).not.toHaveBeenCalled()
  await call('unlock', { passphrase: 'fictional', remember: true })
  vaultOpenAccess.mockRejectedValueOnce(new Error('unavailable'))
  const waiting = makeGate().waitForUnlock({ ensureWindow })
  await vi.advanceTimersByTimeAsync(1)
  expect(ensureWindow).toHaveBeenCalledTimes(2)
  await call('unlock', { passphrase: 'fictional' })
  await waiting
  expect(vaultOpenAccess).toHaveBeenCalledOnce()
  expectNoStorage()
})

it('no abre automáticamente ni cambia los permisos de la versión anterior', async () => {
  writeFileSync(file(), 'sealed')
  const ensureWindow = vi.fn()
  const waiting = makeGate().waitForUnlock({ ensureWindow })
  expect(ensureWindow).toHaveBeenCalledOnce()
  await expect(call('access')).resolves.toMatchObject({ saved: true, automatic: false })
  expectNoStorage()
  await call('unlock', { passphrase: 'fictional' })
  await waiting
  expect(vaultOpenAccess).not.toHaveBeenCalled()
  expectNoStorage()
})

it('solo lee el acceso guardado después de confirmar la identidad y conserva el archivo al cancelar', async () => {
  writeFileSync(file(), 'sealed')
  await expect(call('access')).resolves.toMatchObject({ available: true, saved: true })
  vi.mocked(devicePrompt).mockResolvedValueOnce(false)
  await expect(call('unlock-saved')).rejects.toThrow('No se confirmó')
  expectNoStorage()
  expect(unlock).not.toHaveBeenCalled()
  await call('unlock-saved')
  expect(safeStorage.isEncryptionAvailable).toHaveBeenCalledOnce()
  expect(safeStorage.decryptString).toHaveBeenCalledExactlyOnceWith(Buffer.from('sealed'))
  expect(unlock).toHaveBeenCalledExactlyOnceWith(dir, 'fictional', join(dir, 'legacy'))
})

it('si falta cifrado avisa sin escribir en claro ni perder el desbloqueo por contraseña', async () => {
  vaultSealAccess.mockImplementationOnce(() => { throw Error('keychain unavailable') })
  await call('unlock', { passphrase: 'fictional', remember: true })
  expect(dialog.showErrorBox).toHaveBeenCalledOnce()
  expect(safeStorage.encryptString).not.toHaveBeenCalled()
  await expect(call('access')).resolves.toMatchObject({ saved: false })
  expect(unlock).toHaveBeenCalledOnce()
})

it('si no se puede borrar el acceso guardado, la contraseña cambia igual y se avisa', async () => {
  const gate = makeGate()
  const waiting = gate.waitForUnlock({ ensureWindow: vi.fn() })
  const forget = vi.spyOn(DeviceAccess.prototype, 'forget').mockImplementation(() => { throw Object.assign(Error('EPERM'), { code: 'EPERM' }) })
  try {
    await expect(call('recover', { recoveryCode: 'FICTICIO', newPassphrase: 'otra' })).resolves.toEqual({ displayName: 'Demo' })
    await waiting
    expect(gate.isVaultActive()).toBe(true)
    expect(dialog.showErrorBox).toHaveBeenCalledTimes(1)
    await expect(call('change-passphrase', { currentPassphrase: 'otra', newPassphrase: 'nueva' })).resolves.toBe(true)
    expect(dialog.showErrorBox).toHaveBeenCalledTimes(2)
    // A quien lo quita a mano se le sigue diciendo que no se pudo.
    await expect(call('forget')).rejects.toThrow('EPERM')
  } finally { forget.mockRestore() }
})

it('si se deniega el llavero conserva el acceso y permite entrar con contraseña sin reintentar', async () => {
  writeFileSync(file(), 'sealed')
  vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(false)
  await expect(call('unlock-saved')).rejects.toThrow('Ingresá la contraseña')
  expect(unlock).not.toHaveBeenCalled()
  await expect(call('access')).resolves.toMatchObject({ saved: true })
  await call('unlock', { passphrase: 'fictional' })
  expect(safeStorage.isEncryptionAvailable).toHaveBeenCalledOnce()
  expect(safeStorage.decryptString).not.toHaveBeenCalled()
  expect(readFileSync(file(), 'utf8')).toBe('sealed')
  expect(unlock).toHaveBeenCalledOnce()
})

it('dos intentos simultáneos de usar el acceso guardado producen una sola autenticación y lectura', async () => {
  writeFileSync(file(), 'sealed')
  const results = await Promise.allSettled([call('unlock-saved'), call('unlock-saved')])
  expect(results.map(r => r.status)).toEqual(['fulfilled', 'rejected'])
  expect(devicePrompt).toHaveBeenCalledOnce()
  expect(safeStorage.decryptString).toHaveBeenCalledOnce()
  expect(unlock).toHaveBeenCalledOnce()
})

it('migra con una sola verificación del equipo y reabre sin otra lectura del acceso anterior', async () => {
  writeFileSync(file(), 'sealed')
  const ensureWindow = vi.fn()
  const waiting = makeGate().waitForUnlock({ ensureWindow })
  expectNoStorage()
  await expect(call('unlock-saved', { remember: true })).resolves.toBeUndefined()
  await waiting
  expect(devicePrompt).toHaveBeenCalledOnce()
  expect(vaultSealAccess).toHaveBeenCalledExactlyOnceWith(dir, 'fictional')
  expect(existsSync(file())).toBe(false)
  expect(readFileSync(join(dir, 'medical-access.v2'), 'utf8')).toBe('sealed')
  for (let i = 0; i < 2; i++) {
    const next = makeGate()
    await next.waitForUnlock({ ensureWindow })
    expect(next.isVaultActive()).toBe(true)
  }
  expect(ensureWindow).toHaveBeenCalledOnce()
  expect(vaultOpenAccess).toHaveBeenCalledTimes(2)
  expect(devicePrompt).toHaveBeenCalledOnce()
  expect(safeStorage.decryptString).toHaveBeenCalledOnce()
  expect(unlock).toHaveBeenCalledOnce()
})

it('abrir solo esta vez no permite la apertura automática', async () => {
  writeFileSync(file(), 'sealed')
  await call('unlock-saved', { remember: false })
  expect(vaultSealAccess).not.toHaveBeenCalled()
  expect(existsSync(file())).toBe(true)
  const ensureWindow = vi.fn()
  void makeGate().waitForUnlock({ ensureWindow })
  expect(ensureWindow).toHaveBeenCalledOnce()
  expect(vaultOpenAccess).not.toHaveBeenCalled()
})

it('cancelar, fallar al desbloquear o no poder guardar no descarta el acceso anterior', async () => {
  writeFileSync(file(), 'sealed')
  vi.mocked(devicePrompt).mockResolvedValueOnce(false)
  await expect(call('unlock-saved', { remember: true })).rejects.toThrow('No se confirmó')
  expectNoStorage()
  unlock.mockRejectedValueOnce(new Error('stale'))
  await expect(call('unlock-saved', { remember: true })).rejects.toThrow('No se pudo abrir')
  expect(vaultSealAccess).not.toHaveBeenCalled()
  vaultSealAccess.mockImplementationOnce(() => { throw Error('unavailable') })
  await call('unlock-saved', { remember: true })
  expect(dialog.showErrorBox).toHaveBeenCalledOnce()
  expect(readFileSync(file(), 'utf8')).toBe('sealed')
  expect(existsSync(join(dir, 'medical-access.resume'))).toBe(false)
  expect(existsSync(join(dir, 'medical-access.v2'))).toBe(false)
})

it('si se revoca el acceso durante la confirmación no se vuelve a guardar', async () => {
  writeFileSync(file(), 'sealed')
  vi.mocked(devicePrompt).mockImplementationOnce(async () => {
    await call('forget')
    return true
  })
  await expect(call('unlock-saved', { remember: true })).rejects.toThrow('No se confirmó')
  expectNoStorage()
  expect(vaultSealAccess).not.toHaveBeenCalled()
  expect(existsSync(file())).toBe(false)
})

it('al elegir contraseña con el casillero marcado migra sin pedir Safe Storage', async () => {
  writeFileSync(file(), 'sealed')
  await call('unlock', { passphrase: 'fictional', remember: true })
  expect(existsSync(file())).toBe(false)
  await expect(call('access')).resolves.toMatchObject({ saved: true, automatic: true })
  expectNoStorage()
})

it('un acceso antiguo no amplía su consentimiento sin confirmación al actualizar', async () => {
  const gate = makeGate()
  await call('unlock', { passphrase: 'fictional', remember: true })
  rmSync(join(dir, 'medical-access.keep-open'))
  await vi.advanceTimersByTimeAsync(15 * 60_000)
  expect(gate.isVaultActive()).toBe(false)
  expect(existsSync(join(dir, 'medical-access.resume'))).toBe(false)
  const next = makeGate()
  const waiting = next.waitForUnlock({ ensureWindow: vi.fn() })
  await call('unlock-saved', { remember: true })
  await waiting
  expect(next.isVaultActive()).toBe(true)
  expect(devicePrompt).toHaveBeenCalledOnce()
  expect(unlock).toHaveBeenCalledOnce()
  expect(vaultOpenAccess).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(30 * 60_000)
  expect(next.isVaultActive()).toBe(true)
  expectNoStorage()
})

it('con permiso sigue abierta después de una hora y al revocarlo recupera el bloqueo por inactividad', async () => {
  const gate = makeGate()
  await call('unlock', { passphrase: 'fictional', remember: true })
  gate.markReady()
  vi.mocked(powerMonitor.getSystemIdleState).mockReturnValue('idle')
  await vi.advanceTimersByTimeAsync(60 * 60_000)
  expect(gate.isVaultActive()).toBe(true)
  expect(devicePrompt).not.toHaveBeenCalled()
  await call('forget')
  await call('touch')
  await vi.advanceTimersByTimeAsync(15 * 60_000)
  expect(gate.isVaultActive()).toBe(false)
  expect(existsSync(join(dir, 'medical-access.keep-open'))).toBe(false)
})

it.each(['se deja de mirar', 'se bloquea el equipo'])('sin permiso sigue abierta mientras se mira una sesión en vivo, hasta que %s', async end => {
  const gate = makeGate()
  vi.mocked(powerMonitor.getSystemIdleState).mockReturnValue('idle')
  await call('unlock', { passphrase: 'fictional' })
  gate.markReady()
  const watching = setInterval(() => void call('touch'), 30_000)
  await vi.advanceTimersByTimeAsync(60 * 60_000)
  expect(gate.isVaultActive()).toBe(true)
  if (end === 'se deja de mirar') clearInterval(watching)
  else vi.mocked(powerMonitor.getSystemIdleState).mockReturnValue('locked')
  await vi.advanceTimersByTimeAsync(14 * 60_000)
  expect(gate.isVaultActive()).toBe(true)
  await vi.advanceTimersByTimeAsync(90_000)
  expect(gate.isVaultActive()).toBe(false)
})

it('al bloquear el equipo cierra y espera al sistema para reabrir sin pedir la contraseña', async () => {
  const gate = makeGate()
  await call('unlock', { passphrase: 'fictional', remember: true })
  const teardown = vi.fn(async () => {})
  gate.setLockTeardown(teardown, () => false)
  gate.markReady()
  vi.mocked(powerMonitor.getSystemIdleState).mockReturnValue('locked')
  powerMonitor.emit('lock-screen')
  await vi.advanceTimersByTimeAsync(1)
  expect(teardown).toHaveBeenCalledOnce()
  expect(gate.isVaultActive()).toBe(false)
  const next = makeGate()
  const ensureWindow = vi.fn()
  const waiting = next.waitForUnlock({ ensureWindow })
  await vi.advanceTimersByTimeAsync(1)
  expect(vaultOpenAccess).not.toHaveBeenCalled()
  expect(next.isVaultActive()).toBe(false)
  vi.mocked(powerMonitor.getSystemIdleState).mockReturnValue('active')
  powerMonitor.emit('unlock-screen')
  await waiting
  expect(next.isVaultActive()).toBe(true)
  expect(ensureWindow).not.toHaveBeenCalled()
  expect(unlock).toHaveBeenCalledOnce()
  expect(vaultOpenAccess).toHaveBeenCalledOnce()
  expect(devicePrompt).not.toHaveBeenCalled()
  expectNoStorage()
})

const create = (remember = false) => call('create', { displayName: 'Demo', passphrase: 'fictional', remember })

it('el código de recuperación se vuelve a ver cada vez que la ventana se recarga, hasta confirmar que se guardó', async () => {
  makeGate(false)
  await create()
  for (let i = 0; i < 2; i++) await expect(call('status')).resolves.toMatchObject({ recoveryCode: 'FICTICIO' })
  await call('recovery-saved')
  expect(JSON.stringify(await call('status'))).not.toContain('FICTICIO')
})

it('si la ventana se recarga mientras se crea la bóveda, espera al código para mostrarlo', async () => {
  let finish = () => {}
  makeGate(false, () => new Promise(resolve => { finish = () => resolve({ recoveryCode: 'FICTICIO' }) }))
  const creating = create()
  const answer = vi.fn()
  const status = call('status').then(answer)
  await vi.advanceTimersByTimeAsync(1000)
  expect(answer).not.toHaveBeenCalled()
  finish()
  await Promise.all([creating, status])
  expect(answer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ recoveryCode: 'FICTICIO' }))
})

it('si no se pudo crear la bóveda, la ventana recargada vuelve a ofrecer crearla', async () => {
  let fail = () => {}
  const gate = makeGate(false, () => new Promise((_, reject) => { fail = () => reject(new Error('disco lleno')) }))
  const creating = expect(create()).rejects.toThrow('disco lleno')
  const status = call('status')
  fail()
  await creating
  await expect(status).resolves.toMatchObject({ exists: false })
  expect(await status).not.toHaveProperty('recoveryCode', expect.anything())
  expect(gate.isVaultActive()).toBe(false)
})

it('el código de recuperación no va en los avisos a las ventanas ni queda en el disco, en los registros o después de bloquear', async () => {
  const send = vi.fn()
  vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([{ isDestroyed: () => false, webContents: { send } }] as never)
  const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map(level => vi.spyOn(console, level).mockImplementation(() => {}))
  const gate = makeGate(false)
  await create(true)
  await call('status')
  gate.markReady()
  await call('lock')
  expect(send.mock.calls.map(([channel]) => channel)).toEqual(['escriba:vault:ready', 'escriba:vault:locked'])
  const written = readdirSync(dir).map(name => readFileSync(join(dir, name), 'utf8'))
  expect(written.length).toBeGreaterThan(0)
  expect(JSON.stringify([send.mock.calls, logs.map(log => log.mock.calls), written, await call('status')])).not.toContain('FICTICIO')
})

it.each([false, true])('no cierra la bóveda hasta que se confirma que se guardó el código de recuperación (recordar: %s)', async remember => {
  const gate = makeGate(false)
  await create(remember)
  powerMonitor.emit('lock-screen')
  gate.markReady()
  powerMonitor.emit('lock-screen')
  await vi.advanceTimersByTimeAsync(60 * 60_000)
  // Volver a verlo no es haberlo guardado.
  await call('status')
  await vi.advanceTimersByTimeAsync(60 * 60_000)
  expect(gate.isVaultActive()).toBe(true)

  await call('recovery-saved')
  // Quince segundos después: sin recordar, vuelven a contar los quince minutos.
  await vi.advanceTimersByTimeAsync(15_000)
  expect(gate.isVaultActive()).toBe(!remember)
  await vi.advanceTimersByTimeAsync(15 * 60_000)
  expect(gate.isVaultActive()).toBe(false)
})

it('avisa antes de salir solo mientras falta confirmar que se guardó el código de recuperación', async () => {
  const gate = makeGate(false)
  expect(gate.quitWarning()).toBeUndefined()
  await create()
  expect(gate.quitWarning()).toMatchObject({ message: 'Todavía no guardaste tu código de recuperación' })
  expect(JSON.stringify(gate.quitWarning())).not.toContain('FICTICIO')
  await call('recovery-saved')
  expect(gate.quitWarning()).toBeUndefined()
})

it('mientras la bóveda espera, el Dock vuelve a mostrar la ventana, y si se cae con el código a la vista se vuelve a cargar', async () => {
  const ensureWindow = vi.fn(), reload = vi.fn()
  const waiting = makeGate(false).waitForUnlock({ ensureWindow })
  app.emit('activate')
  expect(ensureWindow).toHaveBeenCalledTimes(2)
  await create()
  await waiting
  app.emit('activate')
  expect(ensureWindow).toHaveBeenCalledTimes(2)

  app.emit('render-process-gone', {}, { reload })
  expect(reload).toHaveBeenCalledOnce()
  await call('recovery-saved')
  app.emit('render-process-gone', {}, { reload })
  expect(reload).toHaveBeenCalledOnce()
})

it('no corta una grabación si se bloquea la pantalla', async () => {
  const gate = makeGate()
  await call('unlock', { passphrase: 'fictional', remember: true })
  let recording = true
  gate.setLockTeardown(async () => {}, () => recording)
  gate.markReady()
  powerMonitor.emit('lock-screen')
  await vi.advanceTimersByTimeAsync(30_000)
  expect(gate.isVaultActive()).toBe(true)
  recording = false
  await vi.advanceTimersByTimeAsync(15_000)
  expect(gate.isVaultActive()).toBe(false)
})

it('bloquear no espera a que el modelo termine lo que está escribiendo', () => {
  const main = readFileSync(new URL('../../src/main/index.ts', import.meta.url), 'utf8')
  const start = main.indexOf('setLockTeardown('), closing = main.slice(start, main.indexOf('store.close()', start))
  expect(closing).toContain('engine.dispose()')
  // Descargar el modelo hace cola detrás del texto que se está generando.
  expect(closing).not.toMatch(/(?:model|embedder)\.unload\(\)/)
})
