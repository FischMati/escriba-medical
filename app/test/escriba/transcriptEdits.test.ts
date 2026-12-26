import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { loadEscribaBridge } from '../../src/escriba/bridge'
import { SessionPlans } from '../../src/escriba/sessionPlans'
import { reconcileVaultIntoStore, registerEscribaIpc } from '../../src/escriba/syncBridge'
import { createIndexer } from '../../src/main/library/indexer'
import { Library } from '../../src/main/library/store'
import { openStore } from '../../src/escriba/medicalStore'

const { handlers } = vi.hoisted(() => ({ handlers: new Map<string, (event: unknown, arg: unknown) => any>() }))
vi.mock('electron', () => ({ ipcMain: { handle: (name: string, fn: (event: unknown, arg: unknown) => any) => handlers.set(name, fn) } }))

const cleanups: Array<() => void> = []
beforeEach(() => {
  vi.stubEnv('ESCRIBA_TEST_DEVICE_SECRET', randomUUID())
  vi.stubEnv('ESCRIBA_FAST_KDF_FOR_TESTS', '1')
})
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); vi.unstubAllEnvs() })

async function session() {
  const dir = mkdtempSync(join(tmpdir(), 'escriba-cambios-'))
  const bridge = loadEscribaBridge()
  await bridge.vaultCreate(dir, 'Prueba', 'clave-de-prueba-2026')
  bridge.syncSaveSettings(false, 'https://relay.invalid')
  const store = openStore(':memory:')
  const ipc = registerEscribaIpc({
    store, userDataDir: () => dir, meetingsDir: () => join(dir, 'meetings'), isVaultActive: () => true, onMeetingsChanged() {}, broadcast() {},
  })
  cleanups.push(() => { ipc.stop(); store.close(); bridge.vaultLock(); rmSync(dir, { recursive: true, force: true }) })
  const { id } = store.createMeeting({ title: 'Consulta', startedAt: 1, endedAt: 20_000, eventId: null, app: null, attendees: [], state: 'done', transcriptionState: 'done' })
  const line = (startMs: number, text: string) => ({ meetingId: id, track: 'me' as const, startMs, endMs: startMs + 4000, text, speaker: 'me' })
  const call = (channel: string, arg: unknown = id) => handlers.get(`escriba:session:${channel}`)!({}, arg)
  const correct = async (before: string, after: string) => {
    const { revision } = await call('review')
    const signed = bridge.vaultExportLegacySessions([id], true)[0].segments.find(s => !s.hidden && s.text.includes(before))!
    const local = store.segments(id).find(s => s.text === signed.text)!
    ipc.correctText(id, revision, { ...signed, localId: local.id }, signed.text.replace(before, after), [0])
  }
  const readAgain = (...lines: ReturnType<typeof line>[]) => {
    store.beginTranscriptionReplacement(id)
    store.addTranscriptionDraft(id, lines)
    store.commitTranscriptionDraft(id)
  }
  store.addSegments([line(1000, 'Toma 50 mg por noche.'), line(6000, 'Seguimos igual.')])
  return { id, store, bridge, ipc, line, call, correct, readAgain }
}

it('avisa que hay palabras corregidas hasta que se vuelve a transcribir', async () => {
  const s = await session()
  const corrected = async () => (await s.call('details')).textCorrected
  expect(await corrected()).toBe(false)
  await s.correct('50 mg', '25 mg')
  expect(s.store.segments(s.id)[0].text).toBe('Toma 25 mg por noche.')
  expect(await corrected()).toBe(true)
  s.readAgain(s.line(1000, 'Toma 25 mg por la noche.'))
  expect(await corrected()).toBe(false)
})

it('un resumen que no se puede leer no impide revisar las voces', async () => {
  const s = await session()
  s.store.setNotes(s.id, { enhanced: 'Sigue con 50 mg.' })
  const mirror = vi.spyOn(s.bridge, 'syncMirrorAndShare')
  expect(await s.call('review')).toMatchObject({ revision: 0 })
  expect(mirror.mock.calls.map(args => args[7])).toEqual([null])
})

it('también avisa si una frase quedó repartida entre dos voces', async () => {
  const s = await session()
  const { revision } = await s.call('review')
  s.ipc.applyAssignments(s.id, revision, { 0: [[0, 'Paula'], [10, 'Marta']] })
  expect((await s.call('details')).textCorrected).toBe(true)
})

it('también avisa por lo corregido con una versión que todavía no lo marcaba', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'escriba-anterior-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'yogurt.db')
  const before = openStore(file)
  const { id } = before.createMeeting({ title: 'Consulta', startedAt: 1, endedAt: 20_000, eventId: null, app: null, attendees: [], state: 'done' })
  const line = (startMs: number, text: string) => ({ track: 'me' as const, startMs, endMs: startMs + 4000, text, speaker: 'me' })
  const lines = [line(1000, 'Toma 25 mg por noche.'), line(6000, 'Seguimos igual.')]
  before.addSegments(lines.map(row => ({ ...row, meetingId: id })))
  before.db.exec('ALTER TABLE segments DROP COLUMN corrected')
  before.close()

  const signed = [{ ...line(1000, 'Toma 50 mg por noche.'), hidden: true }, lines[1], lines[0]]
  const bridge = {
    vaultExportLegacySessions: () => [{ id, title: 'Consulta', language: 'es', startedAt: 1, endedAt: 20_000, isMine: true, speakerRevision: 0, cuts: [], recording: false, partial: false, hasAudio: false, summary: null, summaryEdited: false, segments: signed.map((row, seq) => ({ hidden: false, ...row, seq })) }],
    vaultExportLegacyAudioEnc: async () => false,
  }
  const store = openStore(file)
  cleanups.push(() => store.close())
  await reconcileVaultIntoStore(store, dir, bridge, { plans: new SessionPlans(store, loadEscribaBridge) })
  expect(store.hasCorrections(id)).toBe(true)
  store.deleteSegments([store.segments(id)[0].id])
  expect(store.hasCorrections(id)).toBe(false)
})

it('una sesión abierta para poner nombres y vuelta a transcribir se puede dividir en cualquier frase, y conserva la pausa sugerida', async () => {
  const s = await session()
  const cuts = async () => (await handlers.get('escriba:division:info')!({}, { meetingId: s.id })).segments
    .map((line: { boundary: number | null; pauseMs: number }) => [line.boundary != null, line.pauseMs > 0])
  await s.call('review')
  s.store.updateMeeting(s.id, { state: 'recording' })
  s.ipc.resumed(s.id, 20_000, 10_000)
  s.store.updateMeeting(s.id, { state: 'done' })
  s.store.addSegments([s.line(11_000, 'Buen día.')])
  expect(await cuts()).toEqual([[false, false], [true, false], [true, true]])

  s.readAgain(s.line(1100, 'Toma 50 mg a la noche.'), s.line(5900, 'Sigue igual.'), s.line(10_900, 'Buen día, adelante.'))
  expect(await cuts()).toEqual([[false, false], [true, false], [true, true]])

  const [{ seq }] = await handlers.get('escriba:division:pauses')!({}, { meetingId: s.id })
  await handlers.get('escriba:division:dismiss')!({}, { meetingId: s.id, seq })
  s.readAgain(s.line(1000, 'Toma 50 mg por la noche.'), s.line(6000, 'Sigue igual.'), s.line(11_000, 'Buen día. Adelante.'))
  expect(await cuts()).toEqual([[false, false], [true, false], [true, false]])
})

it('la pausa queda delante de lo nuevo aunque lo anterior se transcriba después o se corrija, y ahí se divide', async () => {
  const s = await session()
  const texts = (id: string) => s.store.segments(id).map(row => row.text)
  const pause = async () => {
    const pauses = await handlers.get('escriba:division:pauses')!({}, { meetingId: s.id })
    expect(pauses).toMatchObject([{ startMs: 21_000 }])
    return pauses[0].seq
  }
  s.store.updateMeeting(s.id, { state: 'recording' })
  s.ipc.resumed(s.id, 20_000, 20_000)
  s.store.updateMeeting(s.id, { state: 'done' })
  s.store.addSegments([s.line(12_000, 'Nos vemos el lunes.'), s.line(21_000, 'Buen día.')])
  s.ipc.transcriptSettled(s.id)
  await pause()
  await s.correct('lunes', 'martes')
  await pause()
  await s.correct('Buen', 'Muy buen')

  const child = await handlers.get('escriba:division:split')!({}, { meetingId: s.id, seq: await pause() })
  expect(texts(s.id)).toEqual(['Toma 50 mg por noche.', 'Seguimos igual.', 'Nos vemos el martes.'])
  expect(texts(child)).toEqual(['Muy buen día.'])
})

it('«Preguntar» lee la corrección aunque tenga la misma cantidad de letras', async () => {
  const s = await session()
  const library = new Library(s.store.db)
  const indexer = createIndexer({
    store: s.store, library, embedder: { ready: () => false } as never,
    queue: { enqueue: (job: (signal: AbortSignal) => unknown) => Promise.resolve(job(new AbortController().signal)) } as never,
  })
  const asked = async () => {
    await indexer.schedule()
    expect(library.stale()).toEqual([])
    return library.chunksOf(s.id).map(c => `${c.speakers.join()}: ${c.text}`).join()
  }
  const name = async (voice: string) => {
    const { revision, rows } = await s.call('review')
    await s.call('turns', { id: s.id, revision, edits: Object.fromEntries(rows.map((row: { seq: number }) => [row.seq, voice])) })
  }
  await name('Paula')
  expect(await asked()).toContain('50 mg')

  await s.correct('50 mg', '25 mg')
  expect(await asked()).toContain('25 mg')

  await name('Marta')
  expect(await asked()).toMatch(/^Marta: /)

  // a received session, whose lines are replaced by the ones its owner corrected
  s.store.deleteSegments(s.store.segments(s.id).map(row => row.id))
  s.store.addSegments([s.line(1000, 'Toma 75 mg por noche.'), s.line(6000, 'Seguimos igual.')].map(row => ({ ...row, speaker: 'Marta' })))
  expect(await asked()).toContain('75 mg')
})

it('si no se pudo guardar el título que cambió un contacto, espera al próximo intento y recién ahí le confirma', async () => {
  const s = await session()
  await s.call('review')
  s.store.updateMeeting(s.id, { title: 'Antes' })
  const sync = () => handlers.get('escriba:sync:now')!({}, undefined)
  await sync()
  const status = { online: true, disabled: true, pending: 0, error: null, at: 0 }
  const tick = vi.spyOn(s.bridge, 'syncTick').mockImplementation(async () => ({ status: { ...status }, events: [] }))
    .mockResolvedValueOnce({ status: { ...status }, events: [{ kind: 'titleUpdated', meetingId: s.id, previous: 'Antes' }] })
  let failures = 20
  const update = s.store.updateMeeting.bind(s.store)
  const save = vi.spyOn(s.store, 'updateMeeting').mockImplementation((...args) => {
    if (failures-- > 0) throw new Error('sin espacio')
    return update(...args)
  })
  cleanups.push(() => { tick.mockRestore(); save.mockRestore() })

  const failed = await sync()
  expect(tick).toHaveBeenCalledTimes(1)
  expect(failed).toMatchObject({ error: 'sin espacio' })
  expect(s.store.meeting(s.id)?.title).toBe('Antes')

  failures = 0
  expect(await sync()).toMatchObject({ error: null })
  expect(s.store.meeting(s.id)?.title).toBe('Consulta')
  // uno que lo guarda y otro, enseguida, que manda la confirmación
  expect(tick).toHaveBeenCalledTimes(3)
})

it('un resumen corregido justo antes de salir o de bloquear queda en la bandeja de salida, una sola vez', async () => {
  const s = await session()
  await handlers.get('escriba:sync:now')!({}, undefined)
  const sent = vi.spyOn(s.bridge, 'syncUpdateSharedMeeting').mockReturnValue(true)
  const tick = vi.spyOn(s.bridge, 'syncTick')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  cleanups.push(() => { vi.useRealTimers(); sent.mockRestore(); tick.mockRestore() })
  s.store.setNotes(s.id, { enhanced: 'Toma 25 mg.', edited: true })
  s.ipc.syncMeetingUpdate(s.id, 2000)
  expect(sent).not.toHaveBeenCalled()

  await s.ipc.drainBeforeClose()
  expect(sent.mock.calls.map(args => [args[0], args[3], args[4]])).toEqual([[s.id, 'Toma 25 mg.', true]])
  expect(tick).toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(2000)
  expect(sent).toHaveBeenCalledTimes(1)
})

it('la relectura automática no toca una sesión con palabras corregidas', () => {
  expect(readFileSync(new URL('../../src/main/index.ts', import.meta.url), 'utf8')).toContain('store.hasCorrections(id)) return null')
})
