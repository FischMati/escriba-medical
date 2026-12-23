import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore, type Store } from '../src/main/store'
import { createQueue } from '../src/main/notes/queue'
import { hookVoices, type TellApart } from '../src/main/voices'
import { appendWindows, decodeWindows, encodeWindows, readWindows } from '../src/main/voices/cache'
import { BACKLOG_MS, hookPrecompute, roundClips, ROUND_MS, skipRound } from '../src/main/voices/precompute'
import { KEEP_S, RecentAudio } from '../src/main/voices/recent'
import { planWindows, RATE, voiceTurns, windowKey, type Engine } from '../src/main/voices/run'
import type { EmbedRequest } from '../src/main/voices/worker'

const dirs: string[] = []
const stores: Store[] = []
afterEach(() => {
  stores.splice(0).forEach((s) => s.close())
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }))
})
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'yogurt-early-')); dirs.push(d); return d }
/** a made-up voice: every sample of its audio has one value, and the embedding says which */
const tone = (seconds: number, value: number) => new Float32Array(Math.round(seconds * RATE)).fill(value)
const engine = (calls = { n: 0 }): Engine => ({ embed: (samples) => { calls.n++; return Float32Array.from(samples[Math.floor(samples.length / 2)] > 0 ? [1, 0.02, 0] : [0, 0.02, 1]) } })

describe("a track's recent audio", () => {
  it('gives back a stretch on meeting time, and nothing once it is too old or not here yet', () => {
    const a = new RecentAudio(10)
    for (let s = 0; s < 25; s++) a.push(s * 1000, tone(1, s))
    expect(a.slice(20_000, 21_000)?.[0]).toBe(20)
    expect(a.slice(3000, 4000)).toBeNull()
    expect(a.slice(24_500, 26_000)).toBeNull()
  })
  it('keeps every sample on its time across a small gap, and starts over after a jump (a pause)', () => {
    const a = new RecentAudio(30)
    a.push(0, tone(1, 1)); a.push(1200, tone(1, 2))
    expect(a.slice(1200, 2200)?.every((x) => x === 2)).toBe(true)
    expect(a.slice(1000, 1200)?.every((x) => x === 0)).toBe(true)
    a.push(60_000, tone(1, 3))
    expect(a.slice(0, 1000)).toBeNull()
  })
  it('holds a round and a couple of minutes more', () => { expect(KEEP_S * 1000).toBeGreaterThanOrEqual(ROUND_MS + 120_000) })
})

describe('the windows a meeting is listened to in', () => {
  const lines = [{ startMs: 0, endMs: 4000 }, { startMs: 5000, endMs: 5300 }, { startMs: 7000, endMs: 9000 }]
  it('are the same for the same lines, each known by its start and end', () => {
    const a = planWindows(lines).wanted.map((w) => w.key), b = planWindows([...lines].reverse()).wanted.map((w) => w.key)
    expect(a).toEqual(b)
    expect(a).toContain(windowKey(0, 1.5))
    expect(new Set(a).size).toBe(a.length)
  })
  it('a line whose times changed has other windows; the lines around it keep theirs', () => {
    const before = new Set(planWindows(lines).wanted.map((w) => w.key))
    const after = planWindows([lines[0], lines[1], { startMs: 7200, endMs: 9000 }]).wanted.map((w) => w.key)
    const kept = after.filter((k) => before.has(k))
    // the first line's and the short line's all stay; of the moved line only the window measured from its end
    for (const w of planWindows(lines.slice(0, 2)).wanted) expect(kept).toContain(w.key)
    expect(kept.length).toBe(planWindows(lines.slice(0, 2)).wanted.length + 1)
    expect(after.length).toBeGreaterThan(kept.length)
  })
})

describe('what was listened to, kept in a file', () => {
  const windows = [
    { track: 'me' as const, key: '0-1500', emb: Float32Array.from([0.25, -0.5, 1]) },
    { track: 'them' as const, key: '750-2250', emb: Float32Array.from([1, 2, 3]) },
  ]
  it('comes back as it was written', () => {
    expect(decodeWindows(encodeWindows(windows))).toEqual(windows)
  })
  it('a record cut off at the end (the app stopped mid-write) is left out, the ones before it kept', () => {
    const whole = encodeWindows(windows)
    expect(decodeWindows(whole.subarray(0, whole.length - 3))).toEqual([windows[0]])
    expect(decodeWindows(Buffer.from('not a cache at all'))).toEqual([])
  })
  it('is added to round by round, and a missing file is nothing known', () => {
    const file = join(tmp(), 'voices.cache')
    expect(readWindows(file)).toEqual([])
    appendWindows(file, [windows[0]]); appendWindows(file, [windows[1]])
    expect(readWindows(file)).toEqual(windows)
  })
})

describe('when a round is skipped', () => {
  it('while the one before is still running, or transcription is behind', () => {
    expect(skipRound({ running: true, backlogMs: 0 })).toMatch(/still running/)
    expect(skipRound({ running: false, backlogMs: BACKLOG_MS + 1 })).toMatch(/behind/)
    expect(skipRound({ running: false, backlogMs: BACKLOG_MS })).toBeNull()
  })
})

describe('what a round listens to', () => {
  const audio = new RecentAudio(60)
  audio.push(0, tone(40, 0.5))
  const lines = [{ startMs: 0, endMs: 3000 }, { startMs: 4000, endMs: 4300 }, { startMs: 6000, endMs: 8000 }, { startMs: 9000, endMs: 9300 }, { startMs: 38_000, endMs: 43_000 }]
  it('only windows not known yet whose audio is in memory; the last short line waits for the line after it', () => {
    const known = new Set([windowKey(0, 1.5)])
    const keys = roundClips(lines, (k) => known.has(k), audio).map(([k]) => k)
    expect(keys).not.toContain(windowKey(0, 1.5))
    expect(keys).toContain(windowKey(0.75, 2.25))
    expect(keys).toContain(planWindows(lines).wanted.find((w) => w.span === -1)!.key)
    // the line that runs past the audio heard so far
    expect(keys.some((k) => k.startsWith('38000-'))).toBe(true)
    expect(keys.some((k) => Number(k.split('-')[1]) > 40_000)).toBe(false)
    const withoutNext = lines.slice(0, 4)
    const last = planWindows(withoutNext).wanted.find((w) => w.span === -2)!.key
    expect(roundClips(withoutNext, () => false, audio).map(([k]) => k)).not.toContain(last)
    expect(roundClips(withoutNext, () => false, audio, true).map(([k]) => k)).toContain(last)
  })
})

describe('the pass with windows known from earlier', () => {
  const spans = [...Array.from({ length: 40 }, (_, i) => ({ startMs: i * 3000, endMs: i * 3000 + 2000 })), { startMs: 8400, endMs: 8700 }, { startMs: 68_400, endMs: 68_650 }]
  async function* audio() {
    const x = new Float32Array(120 * RATE)
    x.fill(0.5, 0, 60 * RATE); x.fill(-0.5, 60 * RATE)
    x.fill(-0.5, 8.3 * RATE, 8.8 * RATE); x.fill(0.5, 68.3 * RATE, 68.8 * RATE)
    yield x
  }
  const all = async () => {
    // every window's embedding, as a round would have kept it
    const known = new Map<string, Float32Array>(), e = engine()
    let x!: Float32Array
    for await (const part of audio()) x = part
    for (const w of planWindows(spans).wanted) known.set(w.key, e.embed(x.slice(Math.floor(w.a * RATE), Math.floor(w.b * RATE))))
    return known
  }
  it('gives the same voices, line for line, as listening to the whole recording', async () => {
    const full = await voiceTurns(audio(), spans, engine())
    const known = await all()
    const calls = { n: 0 }
    // the recording is not opened at all
    const never: AsyncIterable<Float32Array> = { [Symbol.asyncIterator]() { throw new Error('the recording was read') } }
    const early = await voiceTurns(never, spans, engine(calls), undefined, (k) => known.get(k))
    expect(early.turns).toEqual(full.turns)
    expect(early.voices).toBe(full.voices)
    expect(early.short).toEqual(full.short)
    expect(calls.n).toBe(0)
    expect(early.windows).toEqual({ embedded: 0, known: known.size })
  })
  it('with some known, only the rest is listened to, and the result is the same again', async () => {
    const full = await voiceTurns(audio(), spans, engine())
    const known = await all()
    // the last minute was in no round, and one line's windows went stale
    const kept = new Map([...known].filter(([k]) => Number(k.split('-')[0]) < 60_000))
    const calls = { n: 0 }
    const part = await voiceTurns(audio(), spans, engine(calls), undefined, (k) => kept.get(k))
    expect(part.turns).toEqual(full.turns)
    expect(calls.n).toBe(known.size - kept.size)
    expect(part.windows).toEqual({ embedded: known.size - kept.size, known: kept.size })
  })
})

describe('a meeting listened to while it is recorded', () => {
  function setup(o: { on?: () => boolean; model?: () => string | undefined; backlogMs?: () => number; deferred?: boolean; dir?: string; room?: boolean } = {}) {
    const dir = o.dir ?? tmp()
    const store = openStore(join(tmp(), 'yogurt.db')); stores.push(store)
    const m = store.createMeeting({ title: 'Sync', startedAt: 1, endedAt: null, eventId: null, app: null, attendees: [], state: 'recording' })
    mkdirSync(join(dir, m.id), { recursive: true })
    const starts: Array<(m: { id: string; transcriptionDeferred?: boolean }) => void> = [], stops: Array<(m: { id: string }) => void> = []
    let feed: (track: 'me' | 'them', ms: number, samples: Float32Array) => void = () => {}
    const logs: string[] = [], rounds: EmbedRequest[] = []
    const e = engine()
    let hold: Promise<void> | undefined
    const early = hookPrecompute({
      store, on: o.on ?? (() => true), model: o.model ?? (() => '/models/voices/voice.onnx'), backlogMs: o.backlogMs ?? (() => 0),
      onStart: (fn) => starts.push(fn), onStop: (fn) => stops.push(fn), onAudio: (fn) => fn(m.id, (cb) => { feed = cb }),
      embed: async (request) => { rounds.push(request); await hold; return request.clips.map(([key, samples]) => [key, e.embed(samples)]) },
      dirOf: (id) => join(dir, id), roundMs: 3_600_000, log: (s) => logs.push(s),
    })
    const track = o.room === false ? 'them' as const : 'me' as const
    let at = 0
    /** someone says a line: its audio comes in, then its saved line */
    const say = (voice: number, seconds = 3) => {
      feed(track, at, tone(seconds, voice)); feed(track, at + seconds * 1000, tone(0.5, 0.001))
      store.addSegments([{ meetingId: m.id, track, startMs: at, endMs: at + seconds * 1000, text: 'Made-up words.', speaker: track === 'me' ? 'me' : null }])
      at += seconds * 1000 + 500
    }
    const spans = () => store.segments(m.id).filter((s) => s.track === track).map((s) => ({ startMs: s.startMs, endMs: s.endMs }))
    return { store, m, dir, early, logs, rounds, say, spans, track, file: join(dir, m.id, 'voices.cache'),
      begin: () => starts.forEach((f) => f({ id: m.id, transcriptionDeferred: o.deferred })),
      end: () => { store.updateMeeting(m.id, { state: 'stopped' }); stops.forEach((f) => f({ id: m.id })) },
      hold: (p?: Promise<void>) => { hold = p } }
  }

  it('each round listens only to the lines saved since the last one, keeps what it heard, and says so in the log', async () => {
    const s = setup()
    s.begin()
    for (let i = 0; i < 4; i++) s.say(i % 2 ? 0.5 : -0.5)
    await s.early.roundNow(s.m.id)
    const first = s.rounds[0].clips.length
    expect(first).toBe(planWindows(s.spans()).wanted.length)
    expect(s.logs.at(-1)).toMatch(new RegExp(`^voices: round during the meeting: ${first} windows embedded in \\d+ ms \\(${first} known so far\\)$`))
    expect(readWindows(s.file)).toHaveLength(first)
    s.say(0.5); s.say(-0.5)
    await s.early.roundNow(s.m.id)
    expect(s.rounds[1].clips.length).toBe(planWindows(s.spans()).wanted.length - first)
    // nothing new: no round at all
    await s.early.roundNow(s.m.id)
    expect(s.rounds).toHaveLength(2)
    // and nothing is written to the transcript
    expect(s.store.segments(s.m.id).every((l) => l.speaker === 'me')).toBe(true)
  })
  it('a round is skipped while transcription is behind or the one before runs, and nothing is lost: the next one catches up', async () => {
    let backlog = 30_000
    const s = setup({ backlogMs: () => backlog })
    s.begin()
    s.say(0.5); s.say(-0.5)
    await s.early.roundNow(s.m.id)
    expect(s.rounds).toHaveLength(0)
    expect(s.logs.at(-1)).toBe('voices: round skipped: transcription is 30 s behind')
    backlog = 0
    let release!: () => void
    s.hold(new Promise<void>((r) => { release = r }))
    const running = s.early.roundNow(s.m.id)
    s.say(0.5)
    await s.early.roundNow(s.m.id)
    expect(s.logs.at(-1)).toBe('voices: round skipped: the round before is still running')
    release(); await running; s.hold()
    await s.early.roundNow(s.m.id)
    expect(readWindows(s.file)).toHaveLength(planWindows(s.spans()).wanted.length)
  })
  it('does nothing when it is off (or a small Mac), before the voice model is here, or for a meeting transcribed after the call', async () => {
    for (const o of [{ on: () => false }, { model: () => undefined }, { deferred: true }]) {
      const s = setup(o)
      s.begin(); s.say(0.5); s.say(-0.5)
      await s.early.roundNow(s.m.id)
      expect(s.rounds).toHaveLength(0)
      expect(existsSync(s.file)).toBe(false)
      expect(s.early.ready(s.m.id, 'me', s.spans())).toEqual({ known: [], clips: [], early: 0 })
    }
  })
  it('when the meeting stops, the pass gets what is known and the audio of the last lines; once it is done nothing is kept', async () => {
    const s = setup()
    s.begin()
    for (let i = 0; i < 4; i++) s.say(i % 2 ? 0.5 : -0.5)
    await s.early.roundNow(s.m.id)
    s.say(0.5); s.say(-0.5, 0.3)
    s.end()
    const r = s.early.ready(s.m.id, 'me', s.spans())
    const wanted = planWindows(s.spans()).wanted.map((w) => w.key)
    expect(r.known.length).toBe(s.rounds[0].clips.length)
    expect(r.early).toBe(r.known.length)
    // everything else, the last short line too, comes as audio: the recording need not be opened
    expect([...r.known.map(([k]) => k), ...r.clips.map(([k]) => k)].sort()).toEqual([...wanted].sort())
    s.early.done(s.m.id)
    expect(existsSync(s.file)).toBe(false)
    expect(s.early.ready(s.m.id, 'me', s.spans())).toEqual({ known: [], clips: [], early: 0 })
  })
  it('a recording carried on, or the app started again, goes on from the file; a line whose times changed is listened to again', async () => {
    const s = setup()
    s.begin()
    for (let i = 0; i < 4; i++) s.say(i % 2 ? 0.5 : -0.5)
    await s.early.roundNow(s.m.id)
    const kept = readWindows(s.file)
    // the app starts again: another hook, the same folder
    const again = setup({ dir: s.dir })
    writeFileSync(join(again.dir, again.m.id, 'voices.cache'), readFileSync(s.file))
    for (const l of s.store.segments(s.m.id)) again.store.addSegments([{ meetingId: again.m.id, track: 'me', startMs: l.startMs, endMs: l.endMs, text: l.text, speaker: 'me' }])
    again.begin()
    await again.early.roundNow(again.m.id)
    // nothing to listen to again: the audio is gone, and it is all known
    expect(again.rounds).toHaveLength(0)
    expect(again.early.ready(again.m.id, 'me', again.spans()).known).toHaveLength(kept.length)
    // the first line's start is corrected: its windows are not known any more, the others still are
    const lines = again.spans()
    const moved = [{ startMs: lines[0].startMs + 200, endMs: lines[0].endMs }, ...lines.slice(1)]
    const r = again.early.ready(again.m.id, 'me', moved)
    expect(r.known.length).toBeGreaterThanOrEqual(planWindows(lines.slice(1)).wanted.length)
    expect(r.known.length).toBeLessThan(kept.length)
  })
  it('on a Zoom call it is the other side that is listened to', async () => {
    const s = setup({ room: false })
    s.store.updateMeeting(s.m.id, { app: 'Zoom' })
    s.begin()
    s.store.addSegments([{ meetingId: s.m.id, track: 'me', startMs: 0, endMs: 2000, text: 'A few words of my own here.', speaker: 'me' }])
    for (let i = 0; i < 4; i++) s.say(i % 2 ? 0.5 : -0.5)
    await s.early.roundNow(s.m.id)
    expect(readWindows(s.file).every((w) => w.track === 'them')).toBe(true)
    expect(s.early.ready(s.m.id, 'them', s.spans()).known.length).toBeGreaterThan(0)
    expect(s.early.ready(s.m.id, 'me', s.spans()).known).toEqual([])
  })
  it('a call in another app is not listened to: its voices are never told apart', async () => {
    const s = setup({ room: false })
    s.store.updateMeeting(s.m.id, { app: 'Chrome' })
    s.begin()
    for (let i = 0; i < 4; i++) s.say(i % 2 ? 0.5 : -0.5)
    await s.early.roundNow(s.m.id)
    expect(s.rounds).toEqual([])
  })
})

describe('the pass after a meeting that was listened to as it went', () => {
  it('hands what is known to the grouping, says how much was ready, and lets it go when done', async () => {
    const store = openStore(join(tmp(), 'yogurt.db')); stores.push(store)
    const m = store.createMeeting({ title: 'Sync', startedAt: 1, endedAt: 2, eventId: null, app: null, attendees: [], state: 'stopped' })
    store.addSegments([0, 1, 2, 3].map((i) => ({ meetingId: m.id, track: 'me' as const, startMs: i * 3000, endMs: i * 3000 + 2000, text: `Room line ${i + 1}.`, speaker: 'me' })))
    const asked: Array<Parameters<TellApart>[0]> = [], logs: string[] = [], done = vi.fn()
    const known: Array<[string, Float32Array]> = [['0-1500', Float32Array.from([1, 0])]], clips: Array<[string, Float32Array]> = [['9000-10500', tone(1.5, 0.5)]]
    const voices = hookVoices({
      store, queue: createQueue({ recording: () => false, smallMac: false }), on: () => true, model: () => '/models/voices/voice.onnx',
      trackFile: () => '/meetings/me.m4a', helper: () => '/bin/yogurt-audio', changed: () => {}, log: (s) => logs.push(s),
      early: { ready: (id, track, spans) => { expect([id, track, spans.length]).toEqual([m.id, 'me', 4]); return { known, clips, early: 1 } }, done },
      tellApart: async (r) => { asked.push(r); return { turns: r.spans.map((x, i) => ({ ...x, voice: i % 2 })), voices: 2, windows: { embedded: 2, known: 2 } } },
    })
    await voices.run(m.id)
    expect(asked[0].known).toBe(known)
    expect(asked[0].clips).toBe(clips)
    expect(done).toHaveBeenCalledExactlyOnceWith(m.id)
    expect(logs.at(-1)).toMatch(/1 of 4 windows were listened to while the meeting was recorded, 2 read from the recording now$/)
  })
})
