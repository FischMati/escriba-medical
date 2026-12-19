import { _electron as electron, expect, test } from '@playwright/test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import type { EscribaNativeBridge } from '../src/escriba/bridge'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const main = join(import.meta.dirname, '../out/main/index.js')
const win = process.platform === 'win32'

// Exercise the actual stdio command configured by Medical in the isolated profile.
async function readSession(profile: string) {
  const config = JSON.parse(readFileSync(join(profile, '.gemini/config/mcp_config.json'), 'utf8'))
  const { command, args } = config.mcpServers['escriba-medical']
  expect(command).toBe(join(import.meta.dirname, '../resources/bin/escriba-medical-mcp' + (win ? '.exe' : '')))
  expect(args).toEqual([join(profile, win ? 'medical-mcp.pipe' : 'medical-mcp.sock')])
  const child = spawn(command, args, { stdio: 'pipe' })
  const lines = createInterface({ input: child.stdout })
  try {
    const reply = once(lines, 'line', { signal: AbortSignal.timeout(6000) })
    child.stdin.write(JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'leer_sesion_protegida', arguments: {} },
    }) + '\n')
    return JSON.parse((await reply)[0]).result
  } finally {
    lines.close()
    child.stdin.end()
    child.kill()
  }
}

const launchProfile = (profile: string) => electron.launch({ args: [main], env: {
  ...process.env, YOGURT_FAKE: '1', YOGURT_FAKE_SPEECH: '1', YOGURT_FAKE_LLM_MS: '20',
  YOGURT_SYSTEM_LANGUAGES: 'es', YOGURT_BACKGROUND: '1', YOGURT_USER_DATA: profile,
  ESCRIBA_TEST_VAULT_GATE: '1', ESCRIBA_FAST_KDF_FOR_TESTS: '1', ESCRIBA_TEST_DEVICE_SECRET: 'test-mcp-only',
  ESCRIBA_LEGACY_DIR: join(profile, 'empty'), ESCRIBA_RELAY_URL: 'https://127.0.0.1:1',
} })

test('corrige todas las intervenciones antes de autorizar exactamente la vista previa en MCP', async () => {
  const profile = mkdtempSync(join(win ? tmpdir() : '/tmp', 'mcp-'))
  const launch = () => launchProfile(profile)
  let app = await launch()
  try {
    const page = await app.firstWindow()
    page.setDefaultTimeout(8000)
    await page.getByTestId('escriba-create-name').fill('Matías')
    await page.getByTestId('escriba-create-pass').fill('clave-de-prueba')
    await page.getByTestId('escriba-create-pass2').fill('clave-de-prueba')
    await page.getByTestId('escriba-create-submit').click()
    await page.getByRole('checkbox', { name: 'Lo guardé en un lugar seguro' }).check()
    await page.getByTestId('escriba-recovery-continue').click()
    await expect(page.getByTestId('home')).toBeVisible({ timeout: 15000 })
    const id = await app.evaluate(() => {
      const fake = (globalThis as unknown as { __fake__: { bigMeeting(n: number): string; go(route: string): void } }).__fake__
      const id = fake.bigMeeting(10)
      fake.go('/note/' + id)
      return id
    })
    const labels = () => page.evaluate(async id => (await window.yogurt.transcript.get(id)).map(s => s.speaker), id)
    await page.evaluate(async id => {
      const session = window.escriba.session
      const review = await session.review(id)
      await session.voices(id, review!.revision, { 'Ann Lee': 'Voz 1', 'Micrófono': 'Voz 2' })
    }, id)
    const speakers = (a: string, b: string) => [b, b, b, a, a, a, a, b, b, b]
    expect(await labels()).toEqual(speakers('Voz 1', 'Voz 2'))
    await page.getByTestId('note-transcript-toggle').click()
    const who = page.getByTestId('transcript-who')
    await expect(who).toHaveText(['Voz 2', 'Voz 1', 'Voz 2'])
    await page.getByTestId('session-voices').click()
    const editor = page.getByTestId('medical-voices')
    await editor.getByRole('textbox', { name: 'Voz 1' }).fill('Farid')
    await editor.getByRole('button', { name: 'Guardar voces' }).click()
    await expect.poll(labels).toEqual(speakers('Farid', 'Voz 2'))
    await page.keyboard.press('Escape')
    await expect(who).toHaveText(['Voz 2', 'Farid', 'Voz 2'])
    await page.getByTestId('share-button').click()
    await page.getByTestId('medical-antigravity').click()
    const dialog = page.getByTestId('medical-agent-dialog')
    await dialog.getByRole('button', { name: 'Instalar en Antigravity' }).click()
    const confirm = page.getByTestId('medical-confirm-voices')
    await expect(confirm).toBeDisabled()
    expect((await readSession(profile)).isError).toBe(true)
    await dialog.getByLabel('Voz 2', { exact: true }).fill('Matías')
    await dialog.getByRole('button', { name: /Agregar otro nombre/ }).click()
    await dialog.getByRole('textbox', { name: /Otro nombre/ }).fill('Line')
    const shots = process.env.ESCRIBA_TEST_SHOTS
    if (shots) await dialog.screenshot({ path: join(shots, 'confirmar-apodo.png'), animations: 'disabled' })
    await confirm.click()
    await expect.poll(labels).toEqual(speakers('Farid', 'Matías'))
    const preview = page.getByTestId('medical-agent-preview')
    const expected = 'Título\nLong meeting\n\nTranscripción\n' + speakers('F', 'M').map((who, i) => who + ': L ' + (i + 1) + ' of the long meeting.').join('\n')
    await expect(preview).toHaveJSProperty('textContent', expected)
    if (shots) await dialog.screenshot({ path: join(shots, 'previa-apodo.png'), animations: 'disabled' })
    expect((await readSession(profile)).isError).toBe(true)
    expect(await page.evaluate(async id => {
      const detail = await window.escriba.session.review(id)
      return window.escriba.medicalMcp('allow', id, 'otra versión', { revision: detail!.revision, otherNames: ['Line'] })
        .then(() => true, () => false)
    }, id)).toBe(false)
    const grant = page.getByTestId('medical-grant')
    await grant.click()
    await expect(grant).toHaveText('Quitar acceso')
    expect(await readSession(profile)).toEqual({ isError: false, content: [{ type: 'text', text: expected }] })
    await page.keyboard.press('Escape')
    await expect(who).toHaveText(['Matías', 'Farid', 'Matías'])
    await page.getByTestId('share-button').click()
    await page.getByTestId('medical-antigravity').click()
    await expect(preview).toHaveJSProperty('textContent', expected)
    await grant.click()
    await expect(confirm).toBeEnabled()
    expect((await readSession(profile)).isError).toBe(true)
    await confirm.click()
    await grant.click()
    await expect(grant).toHaveText('Quitar acceso')
    await page.evaluate(async id => {
      const session = window.escriba.session
      const review = await session.review(id)
      await session.voices(id, review!.revision, { Farid: 'Fernando' })
    }, id)
    expect((await readSession(profile)).isError).toBe(true)
    await page.keyboard.press('Escape')
    await page.getByTestId('share-button').click()
    await page.getByTestId('medical-antigravity').click()
    await confirm.click()
    await grant.click()
    await expect(grant).toHaveText('Quitar acceso')
    await page.keyboard.press('Escape')
    await page.getByTestId('escriba-lock-btn').click()
    await expect(page.getByTestId('escriba-vault-gate')).toBeVisible()
    // Production relaunches Electron on lock. The test gate leaves that to us.
    await app.close()
    app = await launch()
    const again = await app.firstWindow()
    await again.getByTestId('escriba-unlock-pass').fill('clave-de-prueba')
    await again.getByTestId('escriba-unlock-submit').click()
    await expect(again.getByTestId('escriba-toolbar')).toBeVisible({ timeout: 15000 })
    expect(await again.evaluate(async id => (await window.yogurt.transcript.get(id)).map(s => s.speaker), id))
      .toEqual(speakers('Fernando', 'Matías'))
    expect((await readSession(profile)).isError).toBe(true)
  } finally {
    await app.close()
    rmSync(profile, { recursive: true, force: true })
  }
})

test('una sesión anterior conserva el diálogo, los nombres de terceros, las fechas y la puntuación', async () => {
  const profile = mkdtempSync(join(win ? tmpdir() : '/tmp', 'mcp-'))
  const id = randomUUID()
  // More than 1 MiB over the native MCP transport in the long-session check.
  const middle = Array.from({ length: process.env.ESCRIBA_MCP_LONG ? 1200 : 0 }, (_, i) => [
    i % 2 ? 'Voz 1' : 'Voz 2', i + ' · Matías, Farid. ' + 'Julia anota 12:45. ¿Seguimos? 👋  '.repeat(28) + 'Fin.',
  ])
  const turns = [
    ['Voz 2', 'vos sos Farid y sos un buen psicólogo'],
    ['Voz 1', 'Gracias, Matías. ¿Y qué dijo Julia?'],
    ...middle,
    ['Voz 2', 'Que el jueves a las 18:00 está bien.'],
    ['Voz 1', 'Perfecto. El jueves, entonces.'],
  ]
  const expected = [
    'Título\nReunión de M y F con Julia\n',
    'Resumen\n**Julia** llamó a M.\nF confirmó el jueves a las 18:00.\n',
    'Transcripción',
    'M: vos sos F y sos un buen psicólogo',
    'F: Gracias, M. ¿Y qué dijo Julia?',
    ...middle.map(([voice, text]) => (voice === 'Voz 1' ? 'F: ' : 'M: ') + text.replace('Matías, Farid', 'M, F')),
    'M: Que el jueves a las 18:00 está bien.',
    'F: Perfecto. El jueves, entonces.',
  ].join('\n')
  if (middle.length) {
    expect(Buffer.byteLength(expected)).toBeGreaterThan(1024 * 1024)
    console.log('MCP synthetic transcript', turns.length, 'turns', Buffer.byteLength(expected), 'bytes')
  }
  const previous = process.env.ESCRIBA_TEST_DEVICE_SECRET
  process.env.ESCRIBA_TEST_DEVICE_SECRET = 'test-mcp-only'
  try {
    const bridge = createRequire(import.meta.url)('../resources/bin/escriba-bridge.node') as EscribaNativeBridge
    await bridge.vaultCreate(profile, 'Matías', 'clave-de-prueba')
    try {
      const segments = turns.map(([speaker, text], i) => ({ speaker, text, startMs: i * 3500, endMs: i * 3500 + 3000 }))
      bridge.syncMirrorAndShare(id, 'Reunión de Matías y Farid con Julia', 'es', Date.now() - 15000, Date.now(),
        JSON.stringify(segments), [], '**Julia** llamó a Matías.\nFarid confirmó el jueves a las 18:00.')
    } finally { bridge.vaultLock() }
  } catch (error) {
    rmSync(profile, { recursive: true, force: true })
    throw error
  } finally {
    if (previous === undefined) delete process.env.ESCRIBA_TEST_DEVICE_SECRET
    else process.env.ESCRIBA_TEST_DEVICE_SECRET = previous
  }
  const app = await launchProfile(profile)
  try {
    const page = await app.firstWindow()
    page.setDefaultTimeout(10000)
    await page.getByTestId('escriba-unlock-pass').fill('clave-de-prueba')
    await page.getByTestId('escriba-unlock-submit').click()
    await expect(page.getByTestId('home')).toBeVisible({ timeout: 15000 })
    await app.evaluate((_electron, id) => {
      const fake = (globalThis as unknown as { __fake__: { go(route: string): void } }).__fake__
      fake.go('/note/' + id)
    }, id)
    await page.evaluate(id => window.yogurt.notes.setMine(id, 'Apunte privado que no debe salir', 1), id)
    await page.getByTestId('share-button').click()
    await page.getByTestId('medical-antigravity').click()
    const dialog = page.getByTestId('medical-agent-dialog')
    await dialog.getByRole('button', { name: 'Instalar en Antigravity' }).click()
    await dialog.getByLabel('Voz 1', { exact: true }).fill('Farid')
    await dialog.getByLabel('Voz 2', { exact: true }).fill('Matías')
    const shots = process.env.ESCRIBA_TEST_SHOTS
    if (shots) await dialog.screenshot({ path: join(shots, 'confirmar.png'), scale: 'css', animations: 'disabled' })
    await page.getByTestId('medical-confirm-voices').click()
    await expect(page.getByTestId('medical-agent-preview')).toHaveJSProperty('textContent', expected)
    if (shots) await dialog.screenshot({ path: join(shots, 'previa.png'), scale: 'css', animations: 'disabled' })
    await page.getByTestId('medical-grant').click()
    await expect(page.getByTestId('medical-grant')).toHaveText('Quitar acceso')
    expect((await readSession(profile)).content).toEqual([{ type: 'text', text: expected }])
    expect(await page.evaluate(async id => (await window.yogurt.transcript.get(id)).map(s => s.text), id))
      .toEqual(turns.map(([, text]) => text))
    await page.evaluate(id => window.yogurt.notes.setEnhanced(id, 'Otro resumen', 1), id)
    expect((await readSession(profile)).isError).toBe(true)
  } finally {
    await app.close()
    rmSync(profile, { recursive: true, force: true })
  }
})
