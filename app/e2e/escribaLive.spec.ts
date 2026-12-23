import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { spawn, type ChildProcess } from 'node:child_process'
import { readSession } from './medicalClient'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createInterface } from 'node:readline'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Requires a locally compiled debug bridge + relay (only debug permits HTTP loopback).
// All keys, profiles, speech, notes and audio belong to disposable test fixtures.
const main = join(import.meta.dirname, '../out/main/index.js')
const relayBin = join(import.meta.dirname, '../../rust/target/debug/escriba-relay' + (process.platform === 'win32' ? '.exe' : ''))
const shots = process.env.ESCRIBA_TEST_SHOTS
const snapshot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: join(shots, name + '.png'), scale: 'css', animations: 'disabled' })
}
const sync = (page: Page) => page.evaluate(() => window.escriba.sync.now())
const cards = (page: Page) => page.evaluate(() => window.yogurt.meetings.cards({ limit: 10 }))
const transcript = (page: Page, id: string) => page.evaluate(async id => (await window.yogurt.transcript.get(id)).map(l => l.text), id)
const privateNote = 'solo-en-mi-bóveda-7641'
const pass = 'ejemplo-descartable-2026'

const openProfile = async (dir: string, apps: Set<ElectronApplication>, name: string, url: string, reopen = false) => {
  const profile = join(dir, name)
  const app = await electron.launch({ args: [main], env: {
    ...process.env, YOGURT_FAKE: '1', YOGURT_FAKE_SPEECH: '1', YOGURT_FAKE_FULL_NAME: name,
    YOGURT_FAKE_LLM_MS: '20', YOGURT_SYSTEM_LANGUAGES: 'es', YOGURT_BACKGROUND: '1',
    YOGURT_USER_DATA: profile, ESCRIBA_TEST_VAULT_GATE: '1', ESCRIBA_FAST_KDF_FOR_TESTS: '1',
    ESCRIBA_TEST_DEVICE_SECRET: 'dispositivo-ficticio-' + name, ESCRIBA_LEGACY_DIR: join(dir, 'empty'), ESCRIBA_RELAY_URL: url,
  } })
  apps.add(app)
  const page = await app.firstWindow()
  page.setDefaultTimeout(12_000)
  await (await app.browserWindow(page)).evaluate(w => w.setContentSize(1088, 720))
  if (reopen) {
    await page.getByTestId('escriba-unlock-pass').fill(pass)
    await page.getByTestId('escriba-unlock-submit').click()
  } else {
    await page.getByTestId('escriba-create-name').fill(name)
    await page.getByTestId('escriba-create-pass').fill(pass)
    await page.getByTestId('escriba-create-pass2').fill(pass)
    await page.getByTestId('escriba-create-submit').click()
    await page.getByRole('checkbox', { name: 'Lo guardé en un lugar seguro' }).check()
    await page.getByTestId('escriba-recovery-continue').click()
  }
  await expect(page.getByTestId('home')).toBeVisible({ timeout: 15_000 })
  expect(await page.evaluate(async () => (await window.escriba.sync.settings()).relayUrl)).toBe(url)
  await page.evaluate(() => window.yogurt.settings.setSpoken('es'))
  return { app, page }
}

test.skip(process.env.ESCRIBA_TEST_LIVE !== '1', 'Solo con el relay local de pruebas y el puente debug')
test('dos bóvedas reciben frases antes del cierre, recuperan un corte y respetan la privacidad', async () => {
  test.setTimeout(240_000)
  const dir = mkdtempSync(join(tmpdir(), 'escriba-live-test-'))
  const apps = new Set<ElectronApplication>()
  let relay: ChildProcess | undefined
  const stopRelay = async () => {
    if (!relay || relay.exitCode !== null || relay.signalCode) return
    const closed = once(relay, 'exit')
    relay.kill()
    await closed
  }
  const startRelay = async (addr = '127.0.0.1:0') => {
    relay = spawn(relayBin, ['--addr', addr, '--db', join(dir, 'relay.db')], { stdio: ['ignore', 'ignore', 'pipe'] })
    const lines = createInterface({ input: relay.stderr! })
    const [data] = await Promise.race([once(lines, 'line'), once(relay, 'error').then(([e]) => { throw e })])
    lines.close()
    const url = String(data).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
    if (!url) throw new Error('No se inició el servidor de prueba. ' + String(data))
    return url
  }
  const open = (name: string, url: string, reopen = false) => openProfile(dir, apps, name, url, reopen)
  try {
    expect(existsSync(relayBin)).toBe(true)
    mkdirSync(join(dir, 'empty'))
    const url = await startRelay()
    const { page: a } = await open('Martina', url)
    const { page: b, app: other } = await open('Lucía', url)
    const code = await a.evaluate(async () => (await window.escriba.contacts.inviteCreate(null)).code)
    await b.evaluate(code => window.escriba.contacts.inviteJoin(code), code)
    await sync(b)
    await sync(a)
    await sync(b)
    await expect.poll(() => b.evaluate(async () => (await window.escriba.contacts.list())[0]?.status)).toBe('active')
    const [first, second] = await Promise.all([a, b].map(p => p.evaluate(async () => (await window.escriba.contacts.list())[0])))
    expect(first.safetyNumber === second.safetyNumber && !!first.safetyNumber).toBe(true)
    await a.evaluate(id => window.escriba.contacts.verify(id, true), first.id)
    await b.evaluate(id => window.escriba.contacts.verify(id, true), second.id)
    await b.getByTestId('sidebar-collapse').click()
    await b.mouse.move(500, 320)
    await a.getByTestId('new-note').click()
    await expect(a.getByTestId('medical-confirm-start')).toHaveText('Grabar en privado')
    await a.getByTestId('medical-start').getByText('Lucía', { exact: true }).click()
    await expect(a.getByTestId('share-live')).toBeChecked()
    await snapshot(a, '01-inicio')
    await a.getByTestId('medical-confirm-start').click()
    await expect(a.getByTestId('session-sync')).toContainText('En vivo con Lucía')
    const id = (await cards(a))[0].id
    await a.evaluate(([id, text]) => window.yogurt.notes.setMine(id, text, 1), [id, privateNote])
    // No manual sync, navigation or reload between here and the end of the live stream.
    await expect(b.getByTestId('incoming-live')).toBeVisible({ timeout: 13_000 })
    await expect(b.getByTestId('incoming-shortcut')).toContainText('Martina')
    await snapshot(b, '02-sesiones')
    await expect(b.getByTestId('sidebar-expand')).toBeVisible()
    await expect(b.getByTestId('incoming-open')).toContainText('Martina')
    await b.getByTestId('incoming-open').click()
    await expect(b.getByTestId('incoming-open')).toHaveCount(0)
    await b.getByTestId('sidebar-expand').click()
    await expect(b.getByTestId('note-transcript-toggle')).toHaveAttribute('aria-selected', 'true')
    await expect(b.getByTestId('session-sync')).toContainText('Recibiendo de Martina')
    await expect(b.getByTestId('incoming-shortcut')).toHaveCount(0)
    await expect(b.getByTestId('note-stop')).toHaveCount(0)
    await expect(b.getByTestId('note-resume')).toHaveCount(0)
    await expect(b.getByTestId('transcript-bubble').first()).toBeVisible({ timeout: 12_000 })
    await expect.poll(async () => (await transcript(b, id)).length, { timeout: 12_000 }).toBeGreaterThanOrEqual(2)
    await expect(a.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    expect((await b.evaluate(id => window.yogurt.transcript.get(id), id)).some(l => l.track === 'me' || l.speaker === 'me')).toBe(false)
    await snapshot(a, '03-emisor')
    await snapshot(b, '04-receptor')
    await stopRelay()
    // A missing close should not leave the reader in live mode indefinitely.
    await other.evaluate(() => {
      const clock = Date as DateConstructor & { fixtureNow?: () => number }
      clock.fixtureNow = Date.now
      clock.now = () => clock.fixtureNow!() + 6 * 60_000
    })
    try {
      await expect(b.getByTestId('session-sync')).toContainText('Sin actividad', { timeout: 14_000 })
      expect(await b.evaluate(() => window.escriba.session.incoming())).not.toContain(id)
      await expect(b.getByTestId('note-transcript-toggle')).toHaveAttribute('aria-selected', 'true')
      await snapshot(b, '05-inactiva')
      await expect(b.getByTestId('note-resume')).toHaveCount(0)
    } finally {
      await other.evaluate(() => {
        const clock = Date as DateConstructor & { fixtureNow?: () => number }
        if (clock.fixtureNow) { clock.now = clock.fixtureNow; delete clock.fixtureNow }
      })
    }
    await expect.poll(async () => (await transcript(a, id)).length, { timeout: 14_000 }).toBeGreaterThanOrEqual(4)
    await expect(a.getByTestId('session-sync')).toContainText('Sin conexión', { timeout: 12_000 })
    await snapshot(a, '05-sin-conexion')
    // After a long absence the relay may still be online but reject the
    // recipient's mailbox until their app registers it again.
    const inactive = createServer((req, res) => {
      req.resume()
      res.writeHead(req.method === 'POST' ? 404 : 200, { Connection: 'close' })
      res.end('[]')
    })
    inactive.listen(Number(new URL(url).port), '127.0.0.1')
    await once(inactive, 'listening')
    try {
      await expect(a.getByTestId('session-sync')).toContainText('Envío pendiente · Lucía', { timeout: 15_000 })
      const state = await a.evaluate(() => window.escriba.sync.status())
      expect(state.online).toBe(true)
      expect(state.inactiveContacts).toEqual([first.id])
      expect(state.pending).toBeGreaterThan(0)
      await snapshot(a, '05-pendiente')
    } finally {
      inactive.close()
      await once(inactive, 'close')
    }
    await startRelay(new URL(url).host)
    await expect.poll(() => transcript(b, id), { timeout: 24_000 }).toEqual(await transcript(a, id))
    await expect(a.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    await expect(b.getByTestId('session-sync')).toContainText('Recibiendo de Martina')
    await expect(b.getByTestId('transcript-bubble').last()).toContainText('Friday', { timeout: 8_000 })
    await a.getByTestId('note-stop').click()
    await expect(b.getByTestId('session-sync')).toHaveText('Con Martina', { timeout: 14_000 })
    await expect(b.getByTestId('note-summary-tab')).toBeVisible({ timeout: 12_000 })
    expect((await cards(b)).filter(m => m.id === id)).toHaveLength(1)
    expect((await cards(b))[0].endedAt).toBe((await cards(a))[0].endedAt)
    const final = await transcript(a, id)
    expect(await transcript(b, id)).toEqual(final)
    const note = await b.evaluate(id => window.yogurt.notes.get(id), id)
    expect(note.mine).toBe('')
    expect(note.enhanced).toBeTruthy()
    expect(JSON.stringify(note)).not.toContain(privateNote)
    expect(await b.evaluate(id => window.yogurt.audio.tracks(id), id)).toEqual([])
    await other.close()
    apps.delete(other)
    const { page: reopened } = await open('Lucía', url, true)
    expect(await transcript(reopened, id)).toEqual(final)
    expect((await cards(reopened))[0].source).toBe('escriba-vault')
    // Resuming a shared recording requires an explicit choice. Cancel leaves it closed.
    await a.getByRole('button', { name: 'Reanudar grabación', exact: true }).click()
    await expect(a.getByTestId('share-end')).toBeChecked()
    await a.keyboard.press('Escape')
    await expect(a.getByTestId('note-state')).not.toHaveAttribute('data-state', 'recording')
    await a.getByRole('button', { name: 'Reanudar grabación', exact: true }).click()
    await a.getByTestId('share-live').check()
    await a.getByTestId('medical-confirm-start').click()
    await expect(a.getByTestId('session-sync')).toContainText('En vivo con Lucía')
    await expect(reopened.getByTestId('incoming-live')).toBeVisible({ timeout: 13_000 })
    await expect(reopened.getByTestId('incoming-open')).toBeVisible()
    await reopened.getByRole('button', { name: 'Cerrar aviso', exact: true }).click()
    await expect(reopened.getByTestId('incoming-open')).toHaveCount(0)
    await reopened.getByTestId('incoming-shortcut').click()
    await expect(reopened.getByTestId('session-sync')).toContainText('Recibiendo de Martina')
    await expect(reopened.getByTestId('nav-home')).toBeVisible()
    await reopened.getByTestId('nav-home').click()
    await expect.poll(async () => (await transcript(reopened, id)).length, { timeout: 12_000 }).toBeGreaterThan(final.length)
    await a.getByTestId('note-stop').click()
    await expect(reopened.getByTestId('incoming-live')).toHaveCount(0, { timeout: 14_000 })
    expect(await transcript(reopened, id)).toEqual(await transcript(a, id))
    expect((await cards(reopened)).filter(c => c.id === id)).toHaveLength(1)
    await expect.poll(() => a.evaluate(id => window.yogurt.audio.tracks(id), id)).toContain('me')
    expect(await a.evaluate(id => window.yogurt.audio.delete(id), id)).toBe('deleted')
    expect(await a.evaluate(id => window.yogurt.audio.tracks(id), id)).toEqual([])
    expect((await transcript(a, id)).length).toBeGreaterThan(final.length)

    // An ordinary recording stays private until the user explicitly chooses a contact.
    await a.getByTestId('nav-home').click()
    await a.getByTestId('new-note').click()
    await a.getByTestId('medical-confirm-start').click()
    await expect(a.getByTestId('session-sync')).toContainText('Compartir en vivo')
    const privateId = (await cards(a))[0].id
    await expect.poll(async () => (await transcript(a, privateId)).length, { timeout: 12_000 }).toBeGreaterThan(0)
    await sync(a)
    await sync(reopened)
    expect((await cards(reopened)).some(c => c.id === privateId)).toBe(false)
    await a.getByTestId('session-sync').click()
    await a.getByTestId('medical-session').getByText('Lucía', { exact: true }).click()
    await expect(a.getByTestId('share-live')).toBeChecked()
    await snapshot(a, '06-durante')
    await a.getByTestId('session-confirm').click()
    await expect(a.getByTestId('session-sync')).toContainText('En vivo con Lucía')
    await a.keyboard.press('Escape')
    await expect(reopened.getByTestId('incoming-live')).toBeVisible({ timeout: 13_000 })
    await expect.poll(async () => (await transcript(reopened, privateId)).length, { timeout: 15_000 }).toBeGreaterThanOrEqual(2)
    await a.getByTestId('note-stop').click()
    await expect(reopened.getByTestId('incoming-live')).toHaveCount(0, { timeout: 14_000 })
    expect(await transcript(reopened, privateId)).toEqual(await transcript(a, privateId))

    // Delayed sharing is opt-in, durable and cancellable. Neither pairing nor
    // selecting the contact grants access before the transcript has settled.
    await a.getByTestId('nav-home').click()
    await a.getByTestId('new-note').click()
    await a.getByTestId('medical-start').getByText('Lucía', { exact: true }).click()
    await a.getByTestId('share-end').check()
    await a.getByTestId('medical-confirm-start').click()
    await expect(a.getByTestId('session-sync')).toContainText('Al terminar')
    const endId = (await cards(a))[0].id
    await expect.poll(async () => (await transcript(a, endId)).length, { timeout: 16_000 }).toBeGreaterThanOrEqual(2)
    await sync(a)
    await sync(reopened)
    expect((await cards(reopened)).some(c => c.id === endId)).toBe(false)
    await a.getByTestId('note-stop').click()
    await expect.poll(async () => (await cards(reopened)).some(c => c.id === endId && c.source === 'escriba-vault'), { timeout: 16_000 }).toBe(true)
    expect(await transcript(reopened, endId)).toEqual(await transcript(a, endId))

    // Ask for a split from the reader during a private resume. It must wait
    // for the new words, then move each line exactly once on both profiles.
    const beforeResume = await transcript(a, endId)
    const previousIds = (await cards(a)).map(c => c.id)
    const boundary = (await reopened.evaluate(id => window.escriba.division.info(id), endId))!.segments[1].boundary!
    await a.getByRole('button', { name: 'Reanudar grabación', exact: true }).click()
    await expect(a.getByTestId('share-end')).toBeChecked()
    await a.getByTestId('medical-confirm-start').click()
    await expect(a.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    await reopened.evaluate(({ id, seq }) => window.escriba.division.requestSplit(id, seq), { id: endId, seq: boundary })
    await sync(reopened)
    await sync(a)
    await expect.poll(async () => (await transcript(a, endId)).length, { timeout: 15_000 }).toBeGreaterThan(beforeResume.length)
    expect((await cards(a)).map(c => c.id)).toHaveLength(previousIds.length)
    expect(await transcript(reopened, endId)).toEqual(beforeResume)
    const beforeStop = await transcript(a, endId)
    await a.getByTestId('note-stop').click()
    const newPart = async () => (await cards(a)).find(c => !previousIds.includes(c.id))?.id
    await expect.poll(newPart, { timeout: 20_000 }).toBeTruthy()
    const splitId = (await newPart())!
    await expect.poll(async () => (await cards(reopened)).some(c => c.id === splitId), { timeout: 20_000 }).toBe(true)
    for (const page of [a, reopened]) {
      expect(await transcript(page, endId)).toEqual(beforeStop.slice(0, 1))
      expect((await transcript(page, splitId)).slice(0, beforeStop.length - 1)).toEqual(beforeStop.slice(1))
    }
    expect(await transcript(reopened, splitId)).toEqual(await transcript(a, splitId))

    // Splitting a live session once it is closed preserves both sides, even on retry.
    const beforeSplit = await transcript(a, privateId)
    const info = await a.evaluate(id => window.escriba.division.info(id), privateId)
    expect(info!.segments.map(s => s.text)).toEqual(beforeSplit)
    const seq = info!.segments[1].seq
    const split = () => a.evaluate(({ id, seq }) => window.escriba.division.split(id, seq), { id: privateId, seq })
    const childId = await split()
    expect(await split()).toBe(childId)
    await expect.poll(async () => (await cards(reopened)).some(c => c.id === childId), { timeout: 15_000 }).toBe(true)
    for (const page of [a, reopened]) {
      expect(await transcript(page, privateId)).toEqual(beforeSplit.slice(0, 1))
      expect(await transcript(page, childId)).toEqual(beforeSplit.slice(1))
    }

    // Cancel a delayed share and assign a voice to a private recording. Neither
    // opening the editor nor changing a name grants the previous recipient access.
    await a.getByTestId('nav-home').click()
    await a.getByTestId('new-note').click()
    await a.getByTestId('medical-start').getByText('Lucía', { exact: true }).click()
    await a.getByTestId('share-end').check()
    await a.getByTestId('medical-confirm-start').click()
    await expect(a.getByTestId('session-sync')).toContainText('Al terminar')
    const cancelled = (await cards(a))[0].id
    await a.getByTestId('session-sync').click()
    await a.getByRole('button', { name: 'Cancelar envío' }).click()
    await expect(a.getByTestId('session-sync')).toContainText('Compartir en vivo')
    await a.keyboard.press('Escape')
    await expect.poll(async () => (await transcript(a, cancelled)).length, { timeout: 12_000 }).toBeGreaterThan(0)
    await a.getByTestId('note-stop').click()
    await expect(async () => {
      const review = await a.evaluate(id => window.escriba.session.review(id), cancelled)
      expect(review!.rows.length).toBeGreaterThan(0)
    }).toPass({ timeout: 12_000 })
    const review = (await a.evaluate(id => window.escriba.session.review(id), cancelled))!
    await a.evaluate(({id, seq, revision}) => window.escriba.session.turns(id, revision, { [seq]: 'Marta' }),
      { id: cancelled, seq: review.rows[0].seq, revision: review.revision })
    expect((await a.evaluate(id => window.escriba.session.review(id), cancelled))!.rows[0].label).toBe('Marta')
    await sync(a)
    await sync(reopened)
    expect((await cards(reopened)).some(c => c.id === cancelled)).toBe(false)

    // A pending edit never leaves the recorder. Only approval updates both vaults.
    await a.evaluate(async id => {
      await window.escriba.medicalMcp('install')
      const result = await window.escriba.session.review(id)
      const options = { revision: result!.revision, otherNames: [], edit: true }
      const preview = await window.escriba.medicalMcp('preview', id, undefined, options)
      await window.escriba.medicalMcp('allow', id, preview.text!, options)
    }, privateId)
    const owner = join(dir, 'Martina')
    const list = async () => JSON.parse((await readSession(owner, 'listar_turnos')).content[0].text)
    const access = await list()
    expect(access.total).toBe(1)
    const originalLine = (await transcript(a, privateId))[0]
    const changedLine = 'Nueva frase de prueba.'
    const proposed = await readSession(owner, 'proponer_texto', {
      revision: access.revision, turno: 1, buscar: access.turnos[0].texto, reemplazo: changedLine,
    })
    expect(proposed.isError).toBe(false)
    const modal = a.getByTestId('medical-proposal')
    await expect(modal).toContainText(changedLine)
    await sync(a)
    await sync(reopened)
    expect(await transcript(reopened, privateId)).toEqual([originalLine])
    await snapshot(a, 'aprobacion-antes-de-sincronizar')
    const accept = modal.getByRole('button', { name: 'Guardar y sincronizar' })
    await accept.click()
    await expect(modal).toBeHidden()
    expect(await transcript(a, privateId)).toEqual([changedLine])
    await expect.poll(() => transcript(reopened, privateId), { timeout: 16_000 }).toEqual([changedLine])
    const rename = await readSession(owner, 'proponer_voz', { revision: (await list()).revision, turnos: [1], nombre: 'Teresa' })
    expect(rename.isError).toBe(false)
    await accept.click()
    await expect.poll(() => reopened.evaluate(async id => (await window.yogurt.transcript.get(id))[0].speaker, privateId), { timeout: 16_000 }).toBe('Teresa')
    await a.evaluate(() => window.escriba.medicalMcp('revoke'))

    // Permanent removal is local, also on a second unlock.
    expect(await reopened.evaluate(id => window.yogurt.meetings.delete(id), id)).toBe('deleted')
    const reopenedApp = [...apps].at(-1)!
    await reopenedApp.close()
    apps.delete(reopenedApp)
    const { page: last } = await open('Lucía', url, true)
    expect((await cards(last)).some(c => c.id === id)).toBe(false)
    expect((await cards(a)).some(c => c.id === id)).toBe(true)
    for (const db of ['relay.db', 'Martina/yogurt.db', 'Martina/vault.db', 'Lucía/yogurt.db', 'Lucía/vault.db']) {
      const bytes = readFileSync(join(dir, db))
      expect(bytes.includes(privateNote)).toBe(false)
      expect(bytes.includes(final[0])).toBe(false)
    }
  } catch (e) {
    for (const app of apps) {
      const page = app.windows()[0]
      if (!page || !await page.getByTestId('escriba-toolbar').count()) continue
      await snapshot(page, 'error-' + apps.size + '-' + [...apps].indexOf(app)).catch(() => {})
      console.log('Test sync', await page.evaluate(() => window.escriba.sync.status()).catch(() => null))
    }
    for (const name of ['Martina', 'Lucía']) {
      const path = join(dir, name, 'logs/main.log')
      if (existsSync(path)) console.log(readFileSync(path, 'utf8').split('\n').filter(l => /error|failed|falló|warn/i.test(l)).slice(-12))
    }
    throw e
  } finally {
    await Promise.allSettled([...apps].map(app => app.close()))
    await stopRelay()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('el aviso llega en Contactos con la barra cerrada y sobrevive al reinicio sin abrir la sesión', async () => {
  test.setTimeout(150_000)
  const dir = mkdtempSync(join(tmpdir(), 'escriba-incoming-'))
  const apps = new Set<ElectronApplication>()
  const relay = spawn(relayBin, ['--addr', '127.0.0.1:0', '--db', join(dir, 'relay.db')], { stdio: ['ignore', 'ignore', 'pipe'] })
  try {
    mkdirSync(join(dir, 'empty'))
    const lines = createInterface({ input: relay.stderr! })
    const [data] = await Promise.race([once(lines, 'line'), once(relay, 'error').then(([e]) => { throw e })])
    lines.close()
    const url = String(data).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
    if (!url) throw new Error('Se requiere el relay de prueba en loopback.')
    const { page: a } = await openProfile(dir, apps, 'Emisor', url)
    const { page: b, app: reader } = await openProfile(dir, apps, 'Receptor', url)
    const code = await a.evaluate(async () => (await window.escriba.contacts.inviteCreate(null)).code)
    await b.evaluate(value => window.escriba.contacts.inviteJoin(value), code)
    // Even the first pairing must progress without a manual sync.
    const paired = (page: Page) => page.evaluate(async () => (await window.escriba.contacts.list())[0]?.status)
    await expect.poll(() => Promise.all([paired(a), paired(b)]), { timeout: 75_000 }).toEqual(['active', 'active'])
    await b.getByTestId('medical-contacts').click()
    await expect(b.getByTestId('escriba-contacts-page')).toBeVisible()
    await b.getByTestId('sidebar-collapse').click()
    await b.mouse.move(750, 380)
    await expect(b.getByTestId('sidebar-expand')).toBeVisible()
    await a.getByTestId('new-note').click()
    await a.getByTestId('medical-start').getByText('Receptor', { exact: true }).click()
    await expect(a.getByTestId('share-live')).toBeChecked()
    await a.getByTestId('medical-confirm-start').click()
    await expect(a.getByTestId('session-sync')).toContainText('En vivo con Receptor')
    const id = (await cards(a))[0].id
    await expect(b.getByTestId('incoming-open')).toContainText('Emisor', { timeout: 13_000 })
    await expect(b.getByTestId('incoming-open')).toBeInViewport()
    await expect.poll(async () => (await transcript(b, id)).length, { timeout: 16_000 }).toBeGreaterThan(0)
    await expect(b.getByTestId('escriba-contacts-page')).toBeVisible()
    await snapshot(b, 'contactos-antes-de-abrir')
    await reader.close()
    apps.delete(reader)
    const { page: reopened } = await openProfile(dir, apps, 'Receptor', url, true)
    await expect(reopened.getByTestId('incoming-open')).toBeInViewport({ timeout: 13_000 })
    await expect.poll(async () => (await transcript(a, id)).length, { timeout: 20_000 }).toBe(4)
    await expect.poll(() => transcript(reopened, id), { timeout: 14_000 }).toEqual(await transcript(a, id))
    expect((await cards(reopened)).filter(c => c.id === id && c.source === 'escriba-live')).toHaveLength(1)
    await reopened.getByTestId('incoming-open').click()
    await expect(reopened.getByTestId('transcript-bubble')).toHaveCount(4)
    await expect(reopened.getByTestId('incoming-open')).toHaveCount(0)
    await expect(a.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    await a.getByTestId('note-stop').click()
    await expect(reopened.getByTestId('session-sync')).toHaveText('Con Emisor', { timeout: 14_000 })
    expect(await transcript(reopened, id)).toEqual(await transcript(a, id))
  } finally {
    await Promise.allSettled([...apps].map(app => app.close()))
    if (relay.pid && relay.exitCode === null && !relay.signalCode) {
      const closed = once(relay, 'exit')
      relay.kill()
      await closed
    }
    rmSync(dir, { recursive: true, force: true })
  }
})

test('una pausa real sin silencio en el audio ofrece un corte que se puede descartar', async () => {
  test.setTimeout(75_000)
  const dir = mkdtempSync(join(tmpdir(), 'escriba-pause-test-'))
  const apps = new Set<ElectronApplication>()
  try {
    mkdirSync(join(dir, 'empty'))
    const { page: a, app: desktop } = await openProfile(dir, apps, 'Martina', 'http://127.0.0.1:1')
    await a.getByTestId('new-note').click()
    await a.getByTestId('medical-confirm-start').click()
    const sessionId = (await cards(a))[0].id
    await expect.poll(async () => (await transcript(a, sessionId)).length, { timeout: 16_000 }).toBeGreaterThan(0)
    await a.getByTestId('note-stop').click()
    await expect(a.getByTestId('note-state')).toHaveAttribute('data-state', 'done', { timeout: 15_000 })
    // Simulate the time between visits in this disposable Electron process only.
    // There is deliberately no corresponding silence in the audio.
    let prior = 0
    try {
      for (const minutes of [35, 80]) {
        prior = (await transcript(a, sessionId)).length
        await desktop.evaluate((_, minutes) => {
          const clock = Date as DateConstructor & { fixtureNow?: () => number }
          const original = clock.fixtureNow ??= clock.now
          clock.now = () => original() + minutes * 60_000
        }, minutes)
        await a.getByRole('button', { name: 'Reanudar grabación', exact: true }).click()
        await expect(a.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
        await expect.poll(async () => (await transcript(a, sessionId)).length, { timeout: 16_000 }).toBeGreaterThan(prior)
        await a.getByTestId('note-stop').click()
        await expect(a.getByTestId('note-state')).toHaveAttribute('data-state', 'done', { timeout: 15_000 })
      }
    } finally {
      await desktop.evaluate(() => {
        const clock = Date as DateConstructor & { fixtureNow?: () => number }
        if (clock.fixtureNow) { clock.now = clock.fixtureNow; delete clock.fixtureNow }
      })
    }
    await a.getByTestId('note-transcript-toggle').click()
    const suggestion = a.getByTestId('medical-pause')
    await expect(suggestion).toHaveCount(2)
    await expect(suggestion.first()).toContainText('35 min')
    await snapshot(a, '07-pausa')
    await suggestion.first().getByRole('button', { name: 'Dividir acá' }).click()
    const division = a.getByTestId('escriba-division-modal')
    await expect(division.getByRole('button', { name: 'Corte elegido' })).toBeVisible()
    // Ignorar otra pausa no cambia el corte que se eligió después de abrir.
    await division.getByRole('button', { name: 'Cortar acá' }).first().click()
    const cut = await division.getByText('La segunda sesión empieza en').textContent()
    await division.getByRole('button', { name: 'Ignorar' }).last().click()
    await expect(division.getByRole('button', { name: 'Ignorar' })).toHaveCount(1)
    await expect(division.getByText('La segunda sesión empieza en')).toHaveText(cut!)
    await a.keyboard.press('Escape')
    await expect(suggestion).toHaveCount(1)
    await suggestion.getByRole('button', { name: 'Cerrar sugerencia' }).click()
    await expect(suggestion).toHaveCount(0)
    expect(await a.evaluate(id => window.escriba.division.pauses(id), sessionId)).toEqual([])
    expect((await transcript(a, sessionId)).length).toBeGreaterThan(prior)
    expect(await cards(a)).toHaveLength(1)
  } finally {
    await Promise.allSettled([...apps].map(app => app.close()))
    rmSync(dir, { recursive: true, force: true })
  }
})
