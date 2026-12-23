import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { loadEscribaBridge, type EscribaNativeBridge } from '../../src/escriba/bridge'
import { SessionPlans } from '../../src/escriba/sessionPlans'
import { ownAudio } from '../../src/escriba/splitAudio'
import { registerEscribaIpc } from '../../src/escriba/syncBridge'
import { mergeBackup } from '../../src/main/backup'
import { createSavedTranscriptions } from '../../src/main/savedTranscription'
import { openStore } from '../../src/escriba/medicalStore'

const { handlers } = vi.hoisted(() => ({ handlers: new Map<string, (event: unknown, arg: unknown) => any>() }))
vi.mock('electron', () => ({ ipcMain: { handle: (name: string, fn: (event: unknown, arg: unknown) => any) => handlers.set(name, fn) } }))

const cleanups: Array<() => void> = []
beforeEach(() => {
  vi.stubEnv('ESCRIBA_TEST_DEVICE_SECRET', randomUUID())
  vi.stubEnv('ESCRIBA_FAST_KDF_FOR_TESTS', '1')
})
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); vi.unstubAllEnvs() })

/** An invented recording: how loud each stretch is says whose it is. */
const VOICES = ['', 'Primer paciente', 'Segundo paciente', 'Tercer paciente', 'Vuelve el primero', 'Se despide el primero', 'Saluda el segundo']
type Stretches = Array<[voice: number, seconds: number]>
/** what was recorded before dividing, and what came after */
const STRETCHES: Stretches = [[0, 1], [1, 4], [0, 4], [5, 2], [0, 48], [6, 2], [0, 4], [2, 4], [0, 60], [3, 4], [0, 1]]
const LENGTH = 134_000
const WENT_ON: Stretches = [...STRETCHES, [0, 1], [4, 4], [0, 1]]
/** how silence comes back from the encoder */
const TRACE = 0.00001
async function* recording(stretches = STRETCHES) {
  const all = Float32Array.from(stretches.flatMap(([voice, seconds]) => Array<number>(seconds * 16_000).fill(voice / 10 || TRACE)))
  for (let i = 0; i < all.length; i += 11_111) yield all.slice(i, i + 11_111)
}
/** Stands in for the recognizer: a line for each stretch it hears. */
async function hear(audio: AsyncIterable<Float32Array>) {
  const lines: Array<{ startMs: number; endMs: number; text: string }> = []
  let at = 0, voice = 0
  for await (const samples of audio) for (const x of samples) {
    const now = Math.round(x * 10)
    if (now !== voice && voice) lines.at(-1)!.endMs = at / 16
    if (now !== voice && now) lines.push({ startMs: at / 16, endMs: at / 16, text: VOICES[now] })
    voice = now
    at++
  }
  return lines
}

async function session() {
  const dir = mkdtempSync(join(tmpdir(), 'escriba-corte-'))
  const bridge = loadEscribaBridge()
  await bridge.vaultCreate(dir, 'Prueba', 'clave-de-prueba-2026')
  bridge.syncSaveSettings(false, 'https://relay.invalid')
  const store = openStore(':memory:')
  const files = new Map<string, Partial<Record<'me' | 'them', Stretches>>>()
  const summarized: string[] = []
  const ipc = registerEscribaIpc({
    store, userDataDir: () => dir, meetingsDir: () => join(dir, 'meetings'), isVaultActive: () => true, onMeetingsChanged() {}, broadcast() {},
    summarize: id => { summarized.push(id) },
  })
  /** how sessions divided before the cut said which audio it took */
  const old: Pick<EscribaNativeBridge, 'vaultExportLegacySessions'> = {
    vaultExportLegacySessions: (ids, transcriptOnly) => bridge.vaultExportLegacySessions(ids, transcriptOnly)
      .map(m => ({ ...m, cuts: m.cuts.map(cut => ({ ...cut, from: null, to: null })) })),
  }
  const s = { reads: bridge as typeof old }
  const saved = createSavedTranscriptions({
    store, ready: () => true, recording: () => false, changed() {}, summarize() {},
    tracks: async id => ownAudio(id, store, Object.fromEntries(
      Object.entries(files.get(id) ?? { me: STRETCHES }).map(([track, stretches]) => [track, recording(stretches)])), s.reads),
    transcribe: async (id, tracks, { fromMs, save }) => {
      for (const track of ['me', 'them'] as const) {
        const lines = tracks[track] ? await hear(tracks[track]) : []
        const rows = lines.filter(line => line.startMs >= (fromMs?.[track] ?? 0)).map(line => ({ ...line, meetingId: id, track, speaker: track }))
        if (rows.length) save ? save(rows) : store.addSegments(rows)
      }
      return true
    },
  })
  cleanups.push(() => { ipc.stop(); saved.shutdown(); store.close(); bridge.vaultLock(); rmSync(dir, { recursive: true, force: true }) })
  const { id } = store.createMeeting({ title: 'Consulta', startedAt: 1, endedAt: LENGTH, eventId: null, app: null, attendees: [], state: 'done', transcriptionState: 'done' })
  const add = (startMs: number, text: string, meetingId = id) => store.addSegments([{ meetingId, track: 'me', startMs, endMs: startMs + 4000, text, speaker: 'me' }])
  const lines = (key: string) => store.segments(key).map(({ startMs, text }): [number, string] => [startMs, text])
  const texts = (key: string) => lines(key).map(([, text]) => text)
  const info = async (key: string) => handlers.get('escriba:division:info')!({}, { meetingId: key })
  const split = async (key: string, line = 1) =>
    await handlers.get('escriba:division:split')!({}, { meetingId: key, seq: (await info(key)).segments[line].boundary }) as string
  /** Goes on recording after dividing, to transcribe it at the end. `endedAt` null: the app was cut off. */
  const goOn = (key: string, startMs: number, recorded: Stretches, endedAt: number | null = Date.now() + 60_000) => {
    ipc.resumed(key, store.meeting(key)!.endedAt, startMs)
    store.updateMeeting(key, { endedAt, transcriptionDeferred: true, transcriptionPending: true, transcriptionState: 'queued' })
    files.set(key, { me: recorded })
  }
  const read = async (key = id, again = false) => {
    await saved.start(key, again)
    await vi.waitFor(() => expect(store.meeting(key)?.transcriptionState).toMatch(/done|error/))
    return store.meeting(key)?.transcriptionState
  }
  add(1000, 'Lo del primero')
  add(65_000, 'Lo del segundo')
  return Object.assign(s, { id, store, bridge, old, files, summarized, add, lines, texts, info, split, goOn, read, readAgain: (key = id) => read(key, true) })
}

it('volver a transcribir la primera sesión no trae nada de la que se separó, por más veces que se la lea', async () => {
  const s = await session()
  const second = await s.split(s.id)
  for (let i = 0; i < 3; i++) {
    expect(await s.readAgain()).toBe('done')
    expect(s.texts(s.id)).toEqual(['Primer paciente', 'Se despide el primero'])
  }
  expect(s.texts(second)).toEqual(['Lo del segundo'])
})

it.each([62_000, 65_000])('si a los %d ms hablaban a la vez, tampoco trae lo que decía la otra voz', async start => {
  const s = await session()
  s.add(start, 'Hablan a la vez')
  await s.split(s.id, 2)
  s.files.set(s.id, { me: [[0, start / 1000], [1, 3], [0, 10]], them: [[0, 65], [2, 4], [0, 10]] })
  expect(await s.readAgain()).toBe('done')
  expect(s.texts(s.id)).not.toContain('Segundo paciente')
})

it.each([
  ['', async () => {}],
  ['aunque lo separado se haya vuelto a dividir', async (s, second) => { s.add(64_000, 'Lo del tercero', second); await s.split(second) }],
  ['aunque la segunda ya no esté', async (s, second) => { s.bridge.vaultDeleteLocalData(second, false) }],
] satisfies Array<[string, (s: Awaited<ReturnType<typeof session>>, second: string) => Promise<void>]>)(
  'transcribe lo que se siguió grabando después de dividir, con su hora %s', async (_name, then) => {
    const s = await session()
    await then(s, await s.split(s.id))
    s.goOn(s.id, LENGTH, WENT_ON)
    expect(await s.read()).toBe('done')
    expect(s.lines(s.id)).toEqual([[1000, 'Lo del primero'], [9000, 'Se despide el primero'], [135_000, 'Vuelve el primero']])
    expect(await s.readAgain()).toBe('done')
    expect(s.lines(s.id)).toEqual([[1000, 'Primer paciente'], [9000, 'Se despide el primero'], [135_000, 'Vuelve el primero']])
  })

it('no pierde lo que se siguió grabando si la app se cerró de golpe, ni trae lo separado de una que ya se había cortado', async () => {
  const s = await session()
  s.store.updateMeeting(s.id, { endedAt: null })
  await s.split(s.id)
  expect(await s.readAgain()).toBe('done')
  expect(s.texts(s.id)).toEqual(['Primer paciente', 'Se despide el primero'])
  s.goOn(s.id, LENGTH, WENT_ON, null)
  expect(await s.read()).toBe('done')
  expect(s.texts(s.id)).toEqual(['Primer paciente', 'Se despide el primero', 'Vuelve el primero'])
})

it('la separada no tiene audio: si se siguió grabando y se la vuelve a transcribir, conserva lo que ya decía', async () => {
  const s = await session()
  const second = await s.split(s.id)
  // silent up to where it went on
  s.files.set(second, { me: [[0, 5], [2, 4], [0, 10]], them: [[0, 12], [3, 4], [0, 3]] })
  s.add(5000, 'Lo que siguió', second)
  expect(await s.readAgain(second)).toBe('done')
  expect(s.texts(second)).toEqual(['Lo del segundo', 'Segundo paciente', 'Tercer paciente'])
})

it('si la separada se volvió a dividir en una pausa y después se sigue, lo nuevo empieza donde estaba lo que se fue', async () => {
  const s = await session()
  s.add(76_000, 'Lo del tercero')
  const second = await s.split(s.id)
  await s.split(second)
  s.goOn(second, 10_000, [[0, 12], [2, 4], [0, 3], [6, 4], [0, 1]])
  expect(await s.read(second)).toBe('done')
  expect(s.lines(second)).toEqual([[0, 'Lo del segundo'], [12_000, 'Segundo paciente'], [19_000, 'Saluda el segundo']])
})

it('una sesión dividida antes de que el corte guardara su audio: limpia la que ya se había mezclado y sigue desde lo que tenía después', async () => {
  const s = await session()
  s.reads = s.old
  s.add(129_000, 'Lo del tercero')
  const second = await s.split(s.id)
  s.add(66_000, 'Segundo paciente')
  expect(await s.readAgain()).toBe('done')
  expect(s.texts(s.id)).toEqual(['Primer paciente', 'Se despide el primero'])

  s.files.set(s.id, { me: WENT_ON })
  s.store.updateMeeting(s.id, { endedAt: Date.now() + 60_000 })
  expect(await s.readAgain()).toBe('done')
  expect(s.texts(s.id)).toEqual(['Primer paciente', 'Se despide el primero', 'Vuelve el primero'])

  s.store.deleteSegments(s.store.segments(s.id).slice(2).map(line => line.id))
  s.bridge.vaultDeleteLocalData(second, false)
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(await s.readAgain()).toBe('error')
  expect(log).toHaveBeenCalledOnce()
  expect(s.texts(s.id)).toEqual(['Primer paciente', 'Se despide el primero'])
})

it('borrada y recuperada de una copia de seguridad, sigue sin lo que se separó', async () => {
  const s = await session()
  await s.split(s.id)
  s.bridge.vaultDeleteLocalData(s.id, false)
  const restored = openStore(':memory:')
  cleanups.push(() => restored.close())
  new SessionPlans(restored, () => s.bridge)
  mergeBackup(restored.db, s.store.db)
  expect((await hear(ownAudio(s.id, restored, { me: recording() }, s.bridge).me!)).map(line => line.text))
    .toEqual(['Primer paciente', 'Se despide el primero'])
})

it('al dividir, un resumen que nadie editó se escribe de nuevo en cada sesión, y la segunda no hereda los participantes', async () => {
  const s = await session()
  s.store.updateMeeting(s.id, { attendees: [{ name: 'Ana Prueba', email: 'ana@ejemplo.com' }], app: 'Zoom', language: 'es' })
  s.store.setNotes(s.id, { enhanced: 'Lo del primero y lo del segundo.' })
  expect((await s.info(s.id)).summaryStays).toBe(false)
  const second = await s.split(s.id)
  expect(s.summarized).toEqual([s.id, second])
  // the app closed before writing them: they are written at launch
  expect(s.store.unenhancedMeetings().map(m => m.id).sort()).toEqual([s.id, second].sort())
  expect(s.store.meeting(second)).toMatchObject({ app: 'Zoom', language: 'es', attendees: [] })
})

it('al dividir no toca un resumen editado o que se escribe a pedido, y lo avisa antes; si no había, no lo empieza', async () => {
  for (const [notes, summaryManual, stays] of [
    [{ enhanced: 'Editado.', edited: true }, false, true], [{ enhanced: 'A pedido.' }, true, true], [{}, false, false],
  ] as const) {
    const s = await session()
    s.store.updateMeeting(s.id, { summaryManual })
    s.store.setNotes(s.id, notes)
    expect((await s.info(s.id)).summaryStays).toBe(stays)
    const second = await s.split(s.id)
    expect(s.summarized).toEqual([])
    expect(s.store.notes(s.id).enhanced).toBe('enhanced' in notes ? notes.enhanced : null)
    expect([s.id, second].map(id => s.store.meeting(id)!.state)).toEqual(['done', 'done'])
    expect(!!s.store.meeting(second)!.summaryManual).toBe(summaryManual)
    for (const cleanup of cleanups.splice(0).reverse()) cleanup()
  }
})

it('la app lee así todas las grabaciones guardadas y anota desde dónde se sigue', () => {
  const main = readFileSync(new URL('../../src/main/index.ts', import.meta.url), 'utf8')
  expect(main).toContain('? ownAudio(id, store, tracks) : tracks')
  expect(main).toContain('liveSync?.resumed(id, existing.endedAt, append.startMs)')
})
