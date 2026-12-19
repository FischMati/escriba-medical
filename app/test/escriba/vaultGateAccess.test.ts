import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { dialog, powerMonitor, safeStorage } from 'electron'
import type { EscribaNativeBridge } from '../../src/escriba/bridge'
import { devicePrompt } from '../../src/escriba/devicePrompt'
import { createVaultGate } from '../../src/escriba/vaultGate'

const handlers = new Map<string, (event: unknown, arg?: unknown) => unknown>()
let dir: string
vi.mock('electron', () => ({
  app: { getPath: () => dir },
  powerMonitor: { getSystemIdleState: vi.fn(() => 'active') },
  BrowserWindow: { fromWebContents: () => ({}), getAllWindows: () => [] },
  dialog: { showErrorBox: vi.fn() },
  ipcMain: { handle: (name: string, handler: (event: unknown) => unknown) => handlers.set(name, handler) },
  safeStorage: {
    isEncryptionAvailable: vi.fn(() => true),
    encryptString: vi.fn(() => Buffer.from('sealed')),
    decryptString: vi.fn(() => 'fictional'),
  },
}))
vi.mock('../../src/main/paths', () => ({ isFake: () => false, userDataDir: () => dir }))
vi.mock('../../src/escriba/devicePrompt', () => ({ devicePrompt: vi.fn(async () => true) }))

const unlock = vi.fn(async () => ({}))
const vaultSealAccess = vi.fn(() => Buffer.from('sealed'))
const vaultOpenAccess = vi.fn(async () => {})
const vaultForgetAccess = vi.fn()
const makeGate = () => createVaultGate(() => ({
  vaultStatus: () => ({ exists: true, unlocked: false }),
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

it('si el equipo está bloqueado o el almacén falla, no encadena intentos de apertura', async () => {
  await call('unlock', { passphrase: 'fictional', remember: true })
  vi.mocked(powerMonitor.getSystemIdleState).mockReturnValueOnce('locked')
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

it('tras la inactividad se puede entrar con el dispositivo sin pedir la contraseña de Escriba', async () => {
  const gate = makeGate()
  await call('unlock', { passphrase: 'fictional', remember: true })
  await vi.advanceTimersByTimeAsync(15 * 60_000)
  expect(gate.isVaultActive()).toBe(false)
  expect(existsSync(join(dir, 'medical-access.resume'))).toBe(false)
  const next = makeGate()
  const waiting = next.waitForUnlock({ ensureWindow: vi.fn() })
  await call('unlock-saved')
  await waiting
  expect(next.isVaultActive()).toBe(true)
  expect(devicePrompt).toHaveBeenCalledOnce()
  expect(unlock).toHaveBeenCalledOnce()
  expect(vaultOpenAccess).toHaveBeenCalledOnce()
  expectNoStorage()
})
