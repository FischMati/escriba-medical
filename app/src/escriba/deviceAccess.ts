import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { EscribaNativeBridge } from './bridge'

type Legacy = {
  isEncryptionAvailable(): boolean
  decryptString(ciphertext: Buffer): string
}
type Native = Pick<EscribaNativeBridge, 'vaultSealAccess' | 'vaultOpenAccess' | 'vaultForgetAccess' | 'vaultLock'>

// A v1 enrollment required device authentication. Never turn it into an
// automatic login on update. Only a new opt-in can create a v2 enrollment.
export class DeviceAccess {
  private readonly legacy: string
  private readonly file: string
  private readonly resume: string
  private readonly keepOpen: string
  private generation = 0
  constructor(private dir: string, private protection: Legacy, private native: () => Native) {
    this.legacy = join(dir, 'medical-access.v1')
    this.file = join(dir, 'medical-access.v2')
    this.resume = join(dir, 'medical-access.resume')
    this.keepOpen = join(dir, 'medical-access.keep-open')
  }
  saved() { return this.enrolled() || existsSync(this.legacy) }
  enrolled() { return existsSync(this.file) }
  canResume() { return this.enrolled() && existsSync(this.resume) }
  followsDevice() { return this.enrolled() && existsSync(this.keepOpen) }
  followDevice() {
    // Previous enrollments only authorized reopening at startup, not staying open.
    if (this.enrolled() && !this.followsDevice()) writeFileSync(this.keepOpen, '', { flag: 'wx', mode: 0o600 })
  }
  requireVerification() {
    this.generation++
    try { rmSync(this.resume, { force: true }) }
    catch {
      // If the profile becomes read-only, also revoke the OS credential.
      this.native().vaultForgetAccess(this.dir)
    }
  }
  allowResume() {
    if (!this.enrolled()) return
    try { writeFileSync(this.resume, '', { flag: 'wx', mode: 0o600 }) }
    catch { /* No permission to restore. Require identification next time. */ }
  }
  forget() {
    this.requireVerification()
    rmSync(this.keepOpen, { force: true })
    rmSync(this.legacy, { force: true })
    if (this.enrolled()) {
      rmSync(this.file, { force: true })
      try { this.native().vaultForgetAccess(this.dir) }
      catch { /* The orphaned random key cannot open anything without the deleted ciphertext. */ }
    }
  }
  remember(pass: string) {
    if (!pass) throw new Error('No se pudo proteger el acceso.')
    this.requireVerification()
    const tmp = this.file + '.' + randomUUID()
    try {
      const sealed = this.native().vaultSealAccess(this.dir, pass)
      if (!sealed?.length) throw new Error('No se pudo proteger el acceso.')
      writeFileSync(tmp, sealed, { flag: 'wx', mode: 0o600 })
      renameSync(tmp, this.file)
      rmSync(this.legacy, { force: true })
      this.followDevice()
      this.generation++
    } finally { rmSync(tmp, { force: true }) }
  }
  async open(
    verify: () => Promise<boolean>,
    unlock: (pass: string) => Promise<unknown>,
    onLegacyVerified?: (pass: string) => void,
  ) {
    const generation = this.generation
    if (!this.saved() || !await verify() || generation !== this.generation) {
      throw new Error('No se confirmó tu identidad. Podés volver a intentar o usar tu contraseña.')
    }
    let legacyPass: string | undefined
    try {
      if (this.enrolled()) {
        await this.native().vaultOpenAccess(this.dir, readFileSync(this.file))
      } else {
        // Read once only when explicitly requested with a verified device.
        if (!this.protection.isEncryptionAvailable()) throw new Error()
        legacyPass = this.protection.decryptString(readFileSync(this.legacy))
        await unlock(legacyPass)
      }
      if (generation !== this.generation) {
        this.native().vaultLock()
        throw new Error()
      }
    } catch {
      throw new Error('No se pudo abrir la bóveda. Ingresá la contraseña para volver a guardar el acceso.')
    }
    // Only after device verification, a successful unlock and the revocation check.
    // The password stays in the main process and is never returned over IPC.
    if (legacyPass) onLegacyVerified?.(legacyPass)
  }
}
