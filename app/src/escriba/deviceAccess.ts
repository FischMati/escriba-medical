import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

type Protection = {
  isEncryptionAvailable(): boolean
  encryptString(passphrase: string): Buffer
  decryptString(ciphertext: Buffer): string
}

// Only the main process can read this file. Never fall back to base64 or
// expose the saved secret to the renderer or to the authentication helper.
export class DeviceAccess {
  private readonly file: string
  private generation = 0
  constructor(dir: string, private protection: Protection) {
    this.file = join(dir, 'medical-access.v1')
  }
  saved() { return existsSync(this.file) }
  forget() {
    this.generation++
    rmSync(this.file, { force: true })
  }
  remember(pass: string) {
    if (!pass || !this.protection.isEncryptionAvailable()) throw new Error('No se puede proteger el acceso.')
    const tmp = this.file + '.' + randomUUID()
    try {
      writeFileSync(tmp, this.protection.encryptString(pass), { flag: 'wx', mode: 0o600 })
      renameSync(tmp, this.file)
      this.generation++
    } finally { rmSync(tmp, { force: true }) }
  }
  async open(verify: () => Promise<boolean>, unlock: (pass: string) => Promise<unknown>) {
    const generation = this.generation
    if (!this.saved() || !await verify() || generation !== this.generation) {
      throw new Error('No se confirmó tu identidad. Podés volver a intentar o usar tu contraseña.')
    }
    try {
      if (!this.protection.isEncryptionAvailable()) throw new Error()
      await unlock(this.protection.decryptString(readFileSync(this.file)))
    } catch {
      throw new Error('No se pudo abrir la bóveda. Ingresá la contraseña para volver a guardar el acceso.')
    }
  }
}
