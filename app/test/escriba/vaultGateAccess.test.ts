import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { dialog, safeStorage } from 'electron'
import type { EscribaNativeBridge } from '../../src/escriba/bridge'
import { devicePrompt } from '../../src/escriba/devicePrompt'
import { createVaultGate } from '../../src/escriba/vaultGate'

const handlers = new Map<string, (event: unknown, arg?: unknown) => unknown>()
let dir: string
vi.mock('electron', () => ({
  app: { getPath: () => dir },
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
  createVaultGate(() => ({
    vaultStatus: () => ({ exists: true, unlocked: false }),
    vaultUnlock: unlock, vaultLock: vi.fn(),
  } as unknown as EscribaNativeBridge))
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

it('comprueba el cifrado una sola vez al recordar y consulta el estado sin volver a abrir el llavero', async () => {
  await call('unlock', { passphrase: 'fictional', remember: true })
  expect(readFileSync(file(), 'utf8')).toBe('sealed')
  await expect(call('access')).resolves.toMatchObject({ saved: true })
  expect(safeStorage.isEncryptionAvailable).toHaveBeenCalledOnce()
  expect(safeStorage.encryptString).toHaveBeenCalledOnce()
  expect(safeStorage.decryptString).not.toHaveBeenCalled()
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
  vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(false)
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
