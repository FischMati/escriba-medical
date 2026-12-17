import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DeviceAccess } from '../../src/escriba/deviceAccess'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'medical-access-'))
  dirs.push(dir)
  const protection = {
    isEncryptionAvailable: () => true,
    encryptString: vi.fn(() => Buffer.from('opaque')),
    decryptString: vi.fn(() => 'fictional'),
  }
  const access = new DeviceAccess(dir, protection)
  const unlock = vi.fn(async (_pass: string) => 'profile')
  return { access, dir, protection, unlock }
}
describe('Acceso recordado en el dispositivo', () => {
  it('requiere autorización cada vez y no devuelve la clave al cliente', async () => {
    const { access, dir, protection, unlock } = setup()
    expect(access.saved()).toBe(false)
    access.remember('fictional')
    const reopened = new DeviceAccess(dir, protection)
    await expect(reopened.open(async () => false, unlock)).rejects.toThrow()
    expect(protection.decryptString).not.toHaveBeenCalled()
    expect(unlock).not.toHaveBeenCalled()
    await expect(reopened.open(async () => true, unlock)).resolves.toBeUndefined()
    expect(unlock).toHaveBeenCalledWith('fictional')
    reopened.forget()
    expect(access.saved()).toBe(false)
    expect(readdirSync(dir)).toEqual([])
  })
  it('no admite almacenamiento inseguro ni deja temporales', () => {
    const { access, protection, dir } = setup()
    protection.isEncryptionAvailable = () => false
    expect(() => access.remember('fictional')).toThrow()
    expect(protection.encryptString).not.toHaveBeenCalled()
    expect(readdirSync(dir)).toEqual([])
  })
  it('olvidar durante el aviso del sistema cancela el acceso', async () => {
    const { access, unlock } = setup()
    access.remember('fictional')
    const pending = access.open(async () => true, unlock)
    access.forget()
    await expect(pending).rejects.toThrow()
    expect(unlock).not.toHaveBeenCalled()
  })
  it('un archivo dañado no revela datos y permite volver a ingresar la clave', async () => {
    const { access, protection, unlock } = setup()
    access.remember('fictional')
    protection.decryptString.mockImplementation(() => { throw Error('secret details') })
    await expect(access.open(async () => true, unlock)).rejects.toThrow('Ingresá la contraseña')
    expect(unlock).not.toHaveBeenCalled()
    access.forget()
  })
})
