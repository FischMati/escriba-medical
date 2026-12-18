import { _electron as electron, expect, test } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unpack } from '../src/main/zip'

const main = join(import.meta.dirname, '../out/main/index.js')
// Run with the same test bridge as escribaLive. All audio and profiles are disposable.
test.skip(process.env.ESCRIBA_TEST_LIVE !== '1', 'Requiere el puente de pruebas de Medical')

test('al bloquear tras un reinicio, las dos pistas quedan cifradas y una unión fallida se recupera al abrir', async () => {
  test.setTimeout(100_000)
  const data = mkdtempSync(join(tmpdir(), 'escriba-gate-capture-'))
  const profile = join(data, 'profile'), legacy = join(data, 'legacy')
  mkdirSync(legacy)
  const zip = join(data, 'export.zip'), pass = randomUUID()
  const env = {
    ...process.env, YOGURT_FAKE: '1', YOGURT_FAKE_SPEECH: '1', YOGURT_FAKE_LLM_MS: '10',
    YOGURT_SYSTEM_LANGUAGES: 'es', YOGURT_USER_DATA: profile, YOGURT_BACKUP_PATH: zip,
    ESCRIBA_TEST_VAULT_GATE: '1', ESCRIBA_TEST_DEVICE_SECRET: randomUUID(),
    ESCRIBA_FAST_KDF_FOR_TESTS: '1', ESCRIBA_LEGACY_DIR: legacy,
  }
  const prefix = createHash('sha256').update(join(profile, 'meetings')).digest('hex').slice(0, 24)
  const abandoned = mkdtempSync(join(tmpdir(), 'escriba-join-' + prefix + '-'))
  writeFileSync(join(abandoned, 'me.wav'), 'TEMPORAL DE LA ÚLTIMA UNIÓN')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    app = await electron.launch({ args: [main], env })
    const page = await app.firstWindow()
    await expect(page.getByTestId('escriba-vault-gate')).toBeVisible()
    expect(existsSync(abandoned)).toBe(false)
    await page.evaluate(async password => { await window.escriba.vault.create('Prueba', password) }, pass)
    await expect.poll(() => page.evaluate(async () => (await window.escriba.vault.status()).ready)).toBe(true)
    const m = await page.evaluate(() => window.yogurt.meetings.start(null))
    if (!('id' in m)) throw new Error(m.error)
    const id = m.id, dir = join(profile, 'meetings', id), live = join(profile, '.escriba-capture', id)
    await expect.poll(() => existsSync(live)).toBe(true)
    expect(await page.evaluate(() => window.yogurt.backup.export())).toMatchObject({ ok: false, error: 'recording' })
    await page.evaluate(id => window.yogurt.meetings.stop(id), id)
    await expect.poll(() => page.evaluate(id => window.yogurt.audio.tracks(id), id)).toEqual(['me', 'them'])
    expect(readdirSync(dir).sort()).toEqual(['me.wav.enc', 'them.wav.enc'])
    const first = readFileSync(join(dir, 'me.wav.enc'))
    expect(await page.evaluate(id => window.yogurt.meetings.resume(id), id)).toMatchObject({ id })
    expect(readFileSync(join(dir, 'me.wav.enc')).equals(first)).toBe(true)
    await app.evaluate(() => (globalThis as unknown as { __fake__: { crashCapture(): void } }).__fake__.crashCapture())
    await expect.poll(() => existsSync(join(live, 'part.2.json'))).toBe(true)
    expect(await page.evaluate(() => window.escriba.vault.lock())).toBe(true)
    expect(existsSync(live)).toBe(false)
    expect(readdirSync(dir).sort()).toEqual(['me.wav.enc', 'original', 'them.wav.enc'])
    const originals = readdirSync(join(dir, 'original'))
    expect(originals).toHaveLength(6)
    for (const name of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
      if (name === 'original') continue
      expect(name).toMatch(/\.enc$/)
      expect(readFileSync(join(dir, name)).toString('ascii', 0, 8)).toBe('ESCAUD01')
    }
    await app.close()
    app = await electron.launch({ args: [main], env })
    const next = await app.firstWindow()
    await expect(next.getByTestId('escriba-vault-gate')).toBeVisible()
    await next.evaluate(async password => { await window.escriba.vault.unlock(password) }, pass)
    await expect.poll(() => next.evaluate(async () => (await window.escriba.vault.status()).ready)).toBe(true)
    await expect.poll(() => next.evaluate(id => window.yogurt.audio.tracks(id), id)).toEqual(['me', 'them'])
    writeFileSync(join(dir, 'me.wav.joined'), 'TEMPORAL')
    writeFileSync(join(dir, 'original', 'raw.wav'), 'ORIGINAL')
    expect(await next.evaluate(() => window.yogurt.backup.export())).toMatchObject({ ok: true })
    await unpack(zip, join(data, 'read'))
    const saved = join(data, 'read', 'meetings', id)
    expect(readdirSync(saved).sort()).toEqual(['me.wav.enc', 'them.wav.enc'])
    for (const name of readdirSync(saved)) expect(readFileSync(join(saved, name)).equals(readFileSync(join(dir, name)))).toBe(true)
    rmSync(join(dir, 'me.wav.joined'))
    rmSync(join(dir, 'original', 'raw.wav'))
    const old = readFileSync(join(dir, 'me.wav.enc'))
    expect(await next.evaluate(id => window.yogurt.meetings.resume(id), id)).toMatchObject({ id })
    renameSync(join(dir, 'original'), join(data, 'previous-original'))
    writeFileSync(join(dir, 'original'), 'bloqueado')
    await next.evaluate(id => window.yogurt.meetings.stop(id), id)
    await expect.poll(() => existsSync(join(dir, '.escriba-joined'))).toBe(true)
    expect(await next.evaluate(id => window.yogurt.audio.tracks(id), id)).toEqual([])
    rmSync(join(dir, 'original'))
    renameSync(join(data, 'previous-original'), join(dir, 'original'))
    expect(await next.evaluate(id => window.yogurt.meetings.delete(id), id)).toBe('failed')
    expect(readFileSync(join(dir, 'me.wav.enc')).equals(old)).toBe(true)
    expect(existsSync(join(dir, 'part.1.json'))).toBe(true)
    expect(await next.evaluate(() => window.escriba.vault.lock())).toBe(true)
    await app.close()
    app = await electron.launch({ args: [main], env })
    const reopened = await app.firstWindow()
    await expect(reopened.getByTestId('escriba-vault-gate')).toBeVisible()
    await reopened.evaluate(async password => { await window.escriba.vault.unlock(password) }, pass)
    await expect.poll(() => reopened.evaluate(async () => (await window.escriba.vault.status()).ready)).toBe(true)
    await expect.poll(() => reopened.evaluate(id => window.yogurt.audio.tracks(id), id)).toEqual(['me', 'them'])
    expect(readdirSync(dir).sort()).toEqual(['me.wav.enc', 'original', 'them.wav.enc'])
    expect(readdirSync(join(dir, 'original'))).toHaveLength(10)
    expect(readdirSync(join(dir, 'original')).every(file => file.endsWith('.enc'))).toBe(true)
  } finally {
    await app?.close().catch(() => undefined)
    rmSync(abandoned, { recursive: true, force: true })
    rmSync(data, { recursive: true, force: true })
  }
})
