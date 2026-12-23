import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { medicalAsr } from '../../src/escriba/medicalAsr'
import { hookTranscription, settleTranscription, transcriptOpen, transcriptionBacklogMs, type RecordedOptions } from '../../src/escriba/transcription'
import { Capture, encodeFrame, hookCapture, recordingFinished, type CaptureProc } from '../../src/main/capture'
import { activeMeeting, initMeetings, onMeetingStart, onMeetingStop, startMeeting, stopMeeting } from '../../src/main/meeting'
import { continueMeeting } from '../../src/main/recordingContinuity'
import { createSavedTranscriptions } from '../../src/main/savedTranscription'
import { openStore } from '../../src/escriba/medicalStore'

vi.mock('../../src/main/yogurt/aec3', () => ({ loadAec3: async () => {}, aec3: () => null }))
const cleanup: Array<() => void> = []
afterEach(async () => {
  const left = activeMeeting()
  if (left) { stopMeeting(left.id); await recordingFinished(left.id) }
  await settleTranscription(500)
  cleanup.splice(0).reverse().forEach(fn => fn())
  vi.restoreAllMocks()
})

/** A live session with only the recorder process and the speech reader replaced: `read` gets how many turns it was asked for. */
function rig(read: (turn: number) => string | Promise<string>) {
  const store = openStore(':memory:')
  cleanup.push(() => store.close())
  initMeetings(store)
  const events = new EventEmitter(), stdout = new PassThrough(), stdin = new PassThrough()
  stdin.on('data', data => { if (String(data).includes('stop')) setImmediate(() => events.emit('exit', 0, null)) })
  const proc: CaptureProc = { stdout, stdin, on(event, fn) { events.on(event, fn); return proc }, kill: () => true }
  const onStart: typeof onMeetingStart = fn => { const off = onMeetingStart(fn); cleanup.push(off); return off }
  const onStop: typeof onMeetingStop = fn => { const off = onMeetingStop(fn); cleanup.push(off); return off }
  let turns = 0, at = 0
  const send = vi.fn(), refresh = vi.fn(), warn = vi.fn()
  hookTranscription({ store, modelPath: () => undefined, send, refresh, warn, onStart, onStop,
    transcriber: async ({ track, startMs }) => {
      const text = await read(++turns)
      return [{ track, startMs, endMs: startMs + 1000, text }]
    } })
  hookCapture({ dirOf: () => '/unused', onStart, onStop, stopMeeting: id => { stopMeeting(id) }, start: () => new Capture(proc), join: async () => {} })
  return {
    store, send, refresh, warn,
    start: () => startMeeting({ title: 'Sesión de prueba', event: null, app: null }).id,
    /** The other side talks for two seconds, then the pause that closes the turn; `from`: where a continued recording starts. */
    say(from = at) {
      at = from
      for (let i = 0; i < 35; i++) {
        const samples = Float32Array.from({ length: 1600 }, (_, k) => i < 20 ? 0.3 * Math.sin(k / 10) : 0)
        stdout.write(encodeFrame({ t: 'pcm', track: 'them', ms: at + i * 100, samples }))
      }
      at += 3500
    },
    async stop(id: string) { stopMeeting(id, 'quit'); await recordingFinished(id) },
  }
}

/** The saved queue as the app makes it; the calls to its reader say where each track's reading starts. */
async function reread(store: ReturnType<typeof openStore>) {
  const transcribe = vi.fn(async (_id: string, _tracks: unknown, _options: RecordedOptions) => true)
  const jobs = createSavedTranscriptions({ store, ready: () => true, recording: () => false, transcribe, summarize: vi.fn(), changed: vi.fn(),
    tracks: async () => ({ them: (async function* () { yield new Float32Array(1600) })() }) })
  await jobs.pump()
  jobs.shutdown()
  return transcribe.mock.calls.map(([id, , { fromMs }]) => [id, fromMs])
}

it('quitting or locking lets go of what is still unread past the limit, and the next launch reads it from the last line', async () => {
  let stuck = false
  const r = rig(turn => stuck ? new Promise(() => {}) : `Turno ${turn}.`)
  const id = r.start()
  r.say()
  await vi.waitFor(() => expect(r.store.segments(id)).toHaveLength(1))
  stuck = true
  r.say(); r.say()
  await vi.waitFor(() => expect(transcriptionBacklogMs()).toBeGreaterThan(0))
  await r.stop(id)
  await medicalAsr({ savedNames: () => undefined }).settleTranscription!(20)
  // sealing the audio waits for this
  await vi.waitFor(() => expect(transcriptOpen(id)).toBe(false))
  expect(r.store.meeting(id)).toMatchObject({ state: 'stopped', transcriptionPending: true, transcriptionState: 'queued' })
  const [line] = r.store.segments(id)
  expect(await reread(r.store)).toEqual([[id, { them: line.endMs }]])
})

it.each([undefined, 'error', 'stopped'] as const)('a session continued with part of it still unread (%s) is read from its last line, not from the new part', async transcriptionState => {
  const read = vi.fn(async (turn: number) => `Turno ${turn}.`)
  const r = rig(read)
  // five minutes recorded, read up to minute one
  const { id } = r.store.createMeeting({ title: 'Sesión de prueba', startedAt: 1, endedAt: 300_001, durationMs: 300_000, eventId: null, app: null, attendees: [], state: 'done' })
  r.store.addSegments([{ meetingId: id, track: 'them', startMs: 0, endMs: 60_000, text: 'Primer minuto.', speaker: null }])
  r.store.updateMeeting(id, { transcriptionPending: true, transcriptionState })
  continueMeeting(r.store, id, { part: 1, startMs: 300_000 })
  r.say(300_000); r.say()
  await r.stop(id)
  await settleTranscription(500)
  expect(await reread(r.store)).toEqual([[id, { them: 60_000 }]])
  expect(read).not.toHaveBeenCalled()
  expect(r.store.meeting(id)).toMatchObject({ transcriptionState: 'done' })
})

it('a session continued with its whole transcript is still read live', async () => {
  const r = rig(turn => `Turno ${turn}.`)
  const { id } = r.store.createMeeting({ title: 'Sesión de prueba', startedAt: 1, endedAt: 60_001, durationMs: 60_000, eventId: null, app: null, attendees: [], state: 'done' })
  r.store.addSegments([{ meetingId: id, track: 'them', startMs: 0, endMs: 60_000, text: 'Primer minuto.', speaker: null }])
  continueMeeting(r.store, id, { part: 1, startMs: 60_000 })
  r.say(60_000)
  await vi.waitFor(() => expect(r.store.segments(id).map(line => line.text)).toEqual(['Primer minuto.', 'Turno 1.']))
  await r.stop(id)
  await settleTranscription(500)
  expect(await reread(r.store)).toEqual([])
})

it('a line that could not be saved goes in with the next one, in order, and the screens read the transcript again', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const r = rig(turn => `Turno ${turn}.`)
  const write = vi.spyOn(r.store, 'addSegments')
  const texts = (id: string) => r.store.segments(id).map(line => line.text)
  const id = r.start()
  r.say()
  await vi.waitFor(() => expect(texts(id)).toEqual(['Turno 1.']))
  write.mockImplementationOnce(() => { throw new Error('busy') })
  r.say()
  await vi.waitFor(() => expect(r.warn).toHaveBeenCalledExactlyOnceWith('transcribe-failed'))
  expect(texts(id)).toEqual(['Turno 1.'])
  r.say(); r.say()
  await vi.waitFor(() => expect(texts(id)).toEqual(['Turno 1.', 'Turno 2.', 'Turno 3.', 'Turno 4.']))
  expect(r.refresh).toHaveBeenCalledExactlyOnceWith(id)
  expect(r.send.mock.calls.map(([line]) => [line.id, line.text])).toEqual(r.store.segments(id).filter(line => line.text !== 'Turno 2.').map(line => [line.id, line.text]))
  expect(r.warn).toHaveBeenCalledOnce()
  // the saved recording still gets the last word
  await r.stop(id)
  await settleTranscription(500)
  expect(await reread(r.store)).toEqual([[id, { them: r.store.segments(id).at(-1)!.endMs }]])
})

it('audio that got no lines is read again after a crash, with everything saved after it', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const r = rig(turn => { if (turn === 2) throw new Error('reader'); return `Turno ${turn}.` })
  const id = r.start()
  r.say()
  await vi.waitFor(() => expect(r.store.segments(id)).toHaveLength(1))
  r.say(); r.say(); r.say()
  await vi.waitFor(() => expect(r.store.segments(id).map(line => line.text)).toEqual(['Turno 1.', 'Turno 3.', 'Turno 4.']))
  // the app dies here: nothing else runs before the next launch
  r.store.markInterrupted()
  const [line] = r.store.segments(id)
  expect(await reread(r.store)).toEqual([[id, { them: line.endMs }]])
  expect(r.store.segments(id)).toEqual([line])
})

it('audio that fails in the session that just stopped does not cost the next one its lines', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  let fail: (() => void) | undefined
  const r = rig(turn => turn === 1 ? new Promise((_, reject) => { fail = () => reject(new Error('reader')) }) : `Turno ${turn}.`)
  const before = r.start()
  r.say()
  await vi.waitFor(() => expect(fail).toBeDefined())
  await r.stop(before)
  const id = r.start()
  fail!()
  await vi.waitFor(() => expect(r.warn).toHaveBeenCalledWith('transcribe-failed'))
  r.say(0)
  await vi.waitFor(() => expect(r.store.segments(id)).toHaveLength(1))
  await r.stop(id)
  await settleTranscription(500)
  expect(r.store.meeting(id)?.transcriptionPending).toBeFalsy()
  // its audio may be gone by then: continuing the session never reads this part again
  r.store.retryAsrCleanup(id)
  expect(r.store.segments(id)).toHaveLength(1)
})

it('nothing is saved past a line that was still missing at Stop: the saved recording is read from before it', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  let finish = () => {}
  const r = rig(turn => turn < 3 ? `Turno ${turn}.` : new Promise(resolve => { finish = () => resolve(`Turno ${turn}.`) }))
  const write = vi.spyOn(r.store, 'addSegments')
  const id = r.start()
  r.say()
  await vi.waitFor(() => expect(r.store.segments(id)).toHaveLength(1))
  write.mockImplementationOnce(() => { throw new Error('busy') })
  r.say(); r.say()
  await vi.waitFor(() => expect(r.warn).toHaveBeenCalledOnce())
  await r.stop(id)
  finish()
  await settleTranscription(500)
  const [line, ...rest] = r.store.segments(id)
  expect(rest).toEqual([])
  expect(await reread(r.store)).toEqual([[id, { them: line.endMs }]])
})
