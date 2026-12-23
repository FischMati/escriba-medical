import { stopMeeting } from '../../src/main/meeting'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Capture, encodeFrame, hookCapture, recordingFinished, type CaptureProc } from '../../src/main/capture'
import { hookTranscription, settleTranscription, stopTranscriptionServer } from '../../src/main/asr'
import type { TranscriptPartial } from '../../src/shared/types'
import { openStore, type Meeting, type Store } from '../../src/escriba/medicalStore'
import type { Line } from '../../src/main/asr/transcribe'
import type { Chunk } from '../../src/main/asr/chunker'

// these tests are about the session around the pipeline; the echo canceller is tested on its own (aec.test.ts), and its
// work on minutes of test audio would only make them slow on CI
vi.mock('../../src/main/asr/aec3', () => ({ loadAec3: async () => {}, aec3: vi.fn(() => null) }))

const RATE = 16000
const tone = (sec: number) => Float32Array.from({ length: Math.round(sec * RATE) }, (_, i) => 0.3 * Math.sin(i / 10))
const tick = () => new Promise((r) => setTimeout(r, 15))

/** a stand-in recorder process: frames go in through `out`, 'stop' on stdin ends it */
function fakeProc() {
  const ev = new EventEmitter(), out = new PassThrough(), stdin = new PassThrough()
  /** what the recorder still sends after it is asked to stop (the real one flushes its last buffers), before it exits */
  const f = { lastWords: undefined as (() => void) | undefined }
  stdin.on('data', (d: Buffer) => {
    if (!d.toString().includes('stop')) return
    if (!f.lastWords) { setImmediate(() => ev.emit('exit', 0, null)); return }
    setTimeout(() => { f.lastWords!(); setTimeout(() => ev.emit('exit', 0, null), 30) }, 30)
  })
  const proc: CaptureProc = { stdout: out, stdin, on: (e, fn) => { ev.on(e, fn); return proc }, kill: () => { ev.emit('exit', null, 'SIGKILL'); return true } }
  return Object.assign(f, {
    proc, exit: (code: number | null, sig: NodeJS.Signals | null = null) => ev.emit('exit', code, sig),
    /** one phrase: 1 s of tone then 1 s of quiet, from meeting time `ms` */
    say: (track: 'me' | 'them', ms: number) => {
      const all = Float32Array.from([...tone(1), ...new Float32Array(RATE)])
      for (let i = 0; i < all.length; i += 1600) out.write(encodeFrame({ t: 'pcm', track, ms: ms + i / 16, samples: all.subarray(i, i + 1600) }))
    },
  })
}

let store: Store
beforeEach(() => { store = openStore(':memory:') })
const meeting = (source?: string): Meeting => store.createMeeting({ source, title: 't', startedAt: 1, endedAt: null, eventId: null, app: null, attendees: [], state: 'recording' })
const says = (c: Chunk): Line[] => [{ track: c.track, startMs: c.startMs, endMs: c.startMs + 1000, text: `${c.track} said it at ${c.startMs}` }]

const disposers: Array<() => void> = []
afterEach(async () => { disposers.splice(0).forEach((d) => d()); await settleTranscription(2000); stopTranscriptionServer() })

/** both hooks over one shared start/stop fan-out, registered in the order asked for */
function rig(order: 'capture-first' | 'transcription-first', t: { transcriber?: (c: Chunk, heard?: (language: string, chars: number) => void, opts?: { partial?: boolean }) => Promise<Line[]> | Line[]; sendPartial?: (p: TranscriptPartial) => void; modelPath?: () => string | undefined; refresh?: (id: string) => void; holdMs?: number; queued?: (id: string) => void } = {}) {
  const starts: Array<(m: Meeting) => void> = [], stops: Array<(m: Meeting) => void> = []
  const onStart = (fn: (m: Meeting) => void) => { starts.push(fn); return () => {} }
  const onStop = (fn: (m: Meeting) => void) => { stops.push(fn); return () => {} }
  const procs: ReturnType<typeof fakeProc>[] = []
  const sent: string[] = [], warns: string[] = [], committed: (number | undefined)[] = []
  const hookT = () => disposers.push(hookTranscription({
    store, modelPath: t.modelPath ?? (() => '/model.bin'), send: (s) => { committed.push(s.id); sent.push(`${s.track}:${s.text}`) }, warn: (c) => warns.push(c),
    sendPartial: t.sendPartial, refresh: t.refresh, holdMs: t.holdMs, queued: t.queued, transcriber: 'transcriber' in t ? t.transcriber : async (c) => says(c), onStart, onStop, pidFile: undefined,
  }))
  const hookC = () => hookCapture({
    dirOf: (id) => `/m/${id}`, onStart, onStop, stopMeeting: (id) => stops.forEach((f) => f({ id } as Meeting)),
    start: (_d, o) => { const f = fakeProc(); procs.push(f); return new Capture(f.proc, { startMs: o?.startMs }) }, join: async () => {},
  })
  if (order === 'capture-first') { hookC(); hookT() } else { hookT(); hookC() }
  return {
    procs, sent, warns, committed,
    begin: (m: Meeting) => starts.forEach((f) => f(m)),
    stop: async (m: Meeting) => { stops.forEach((f) => f(m)); procs.at(-1)!.exit(0); await recordingFinished(m.id); await settleTranscription(5000) },
    /** the way the app stops: the recorder is asked to, flushes its last audio and exits on its own */
    stopGently: async (m: Meeting) => { stops.forEach((f) => f(m)); await recordingFinished(m.id); await settleTranscription(5000) },
  }
}

describe('live transcription of a meeting', () => {
  it('emits the stored segment IDs so the recording widget can reconcile its live tail', async () => {
    const r = rig('transcription-first')
    const m = meeting()
    r.begin(m)
    r.procs[0].say('them', 250)
    r.procs[0].say('them', 3500)
    await r.stopGently(m)
    const saved = store.segments(m.id)
    expect(saved).toHaveLength(2)
    expect(r.committed).toEqual(saved.map(row => row.id))
  })

  it('does not emit uncommitted final lines to the widget or the sharing adapter', async () => {
    const r = rig('transcription-first')
    const m = meeting()
    const fail = vi.spyOn(store, 'addSegments').mockImplementation(() => { throw new Error('disk full') })
    try {
      r.begin(m)
      r.procs[0].say('them', 250)
      await r.stopGently(m)
      expect(fail).toHaveBeenCalled()
      expect(r.sent).toEqual([])
      expect(r.warns).toContain('transcribe-failed')
      expect(store.segments(m.id)).toEqual([])
    } finally { fail.mockRestore() }
  })

  it('a resumed recording spells new words from the current invite without rewriting retained transcript', async () => {
    const r = rig('transcription-first', { transcriber: (c) => [{ track: c.track, startMs: c.startMs, endMs: c.startMs + 1000, text: 'Gonzales ships Tuesday.' }] })
    const m = meeting()
    store.updateMeeting(m.id, { attendees: [{ name: 'Ana González', email: 'ana@example.com' }] })
    store.addSegments([{ meetingId: m.id, track: 'them', startMs: 0, endMs: 1000, text: 'Earlier Gonzales discussion.', speaker: null }])
    const prior = store.segments(m.id)
    r.begin(m)
    r.procs[0].say('them', 5000)
    await tick()
    await r.stop(m)
    const all = store.segments(m.id)
    expect(all.slice(0, prior.length)).toEqual(prior)
    expect(all.at(-1)?.text).toBe('González ships Tuesday.')
    expect(r.sent).toEqual(['them:González ships Tuesday.'])
  })
})
