import type { Store } from '../store'
import { inRoom } from '../../shared/micVoice'
import { appendWindows, forgetWindows, readWindows, type Embedded, type Track } from './cache'
import { RecentAudio } from './recent'
import { planWindows, type Span } from './run'
import type { EmbedRequest } from './worker'

/**
 * The slow part of telling a meeting's voices apart, done while it is recorded: listening to every window of speech
 * (36 of the 48 seconds the pass took on a 29-minute meeting). Every few minutes the lines saved since the last
 * round are embedded from a copy of the audio in memory, and the embeddings kept (cache.ts). Nothing is written to
 * the transcript and nothing is shown. When the meeting stops, the pass (index.ts) is handed what is known and the
 * audio of what is not yet, and only has to group the voices.
 *
 * It never gets in the way of the meeting: a round is skipped while the one before runs or transcription is behind,
 * it runs on one thread in a process that is there for the round only, and a small Mac doesn't do it at all (the
 * pass then listens to the whole recording afterwards, as before). A meeting transcribed after the call has no
 * lines while it records, so there is nothing to do early either.
 */
export const ROUND_MS = 5 * 60_000
/** a round is skipped while transcription has more than this much audio waiting: it comes first */
export const BACKLOG_MS = 10_000
/** at most this many windows a round (about 40 s on one thread); the rest waits for the next */
const ROUND_WINDOWS = 600

/** Why a round is not run now, or null when it may */
export function skipRound(o: { running: boolean; backlogMs: number }): string | null {
  if (o.running) return 'the round before is still running'
  if (o.backlogMs > BACKLOG_MS) return `transcription is ${Math.round(o.backlogMs / 1000)} s behind`
  return null
}

/**
 * The windows to listen to in a round: of these lines, not known yet, their audio still in memory. A short line's
 * window reaches to the line after it, so the last line waits until there is one (or for the end of the meeting).
 */
export function roundClips(spans: Span[], known: (key: string) => boolean, audio: RecentAudio, end = false): Array<[string, Float32Array]> {
  const plan = planWindows(spans), out: Array<[string, Float32Array]> = []
  for (const w of plan.wanted) {
    if (known(w.key) || (!end && w.span < 0 && plan.brief[-1 - w.span].last)) continue
    const samples = audio.slice(w.a * 1000, w.b * 1000)
    if (samples) out.push([w.key, samples])
  }
  return out
}

type Session = { audio: Record<Track, RecentAudio>; known: Record<Track, Map<string, Float32Array>>; file: string; timer?: NodeJS.Timeout; running: boolean; recording: boolean; early: number }

export function hookPrecompute(p: {
  store: Pick<Store, 'segments' | 'meeting'>
  /** telling speakers apart is on, and this computer has the room for it while it records (not a small Mac) */
  on: () => boolean
  /** the voice model's file once it is downloaded and checked */
  model: () => string | undefined
  /** the most audio waiting for transcription, in ms */
  backlogMs: () => number
  onStart: (fn: (m: { id: string; transcriptionDeferred?: boolean }) => void) => unknown
  onStop: (fn: (m: { id: string }) => void) => unknown
  /** the recorder's audio as it comes in: (meeting, listener for 16 kHz samples of a track on meeting time) */
  onAudio: (fn: (meetingId: string, listen: (cb: (track: Track, ms: number, samples: Float32Array) => void) => void) => void) => unknown
  /** a round's windows embedded, in a process of its own (process.ts embedProcess) */
  embed: (request: EmbedRequest) => Promise<Array<[string, Float32Array]>>
  /** the meeting's folder: what is known is kept in it */
  dirOf: (id: string) => string
  roundMs?: number
  log?: (msg: string) => void
}) {
  const log = p.log ?? ((s: string) => console.info(s))
  const sessions = new Map<string, Session>()
  const fileOf = (id: string) => `${p.dirOf(id)}/voices.cache`
  const empty = (): Record<Track, Map<string, Float32Array>> => ({ me: new Map(), them: new Map() })
  const load = (file: string) => { const known = empty(); for (const w of readWindows(file)) known[w.track].set(w.key, w.emb); return known }
  /** the side being told apart, from what the meeting has heard so far, and its lines */
  const sideOf = (id: string) => {
    const all = p.store.segments(id), track: Track = inRoom(all) ? 'me' : 'them'
    return { track, spans: all.filter(s => s.track === track).map(s => ({ startMs: s.startMs, endMs: s.endMs })) }
  }

  const round = async (id: string, s: Session) => {
    const embedding = p.model()
    if (!embedding || !p.on()) return
    const { track, spans } = sideOf(id)
    // on a call the voices only carry the names Zoom gives by who is unmuted (index.ts due): other calls aren't listened to
    if (track === 'them' && p.store.meeting(id)?.app !== 'Zoom') return
    const clips = roundClips(spans, key => s.known[track].has(key), s.audio[track]).slice(0, ROUND_WINDOWS)
    if (!clips.length) return
    const skip = skipRound({ running: s.running, backlogMs: p.backlogMs() })
    if (skip) { log(`voices: round skipped: ${skip}`); return }
    s.running = true
    const started = Date.now()
    try {
      const windows = await p.embed({ embed: true, embedding, clips })
      if (sessions.get(id) !== s) return
      const fresh: Embedded[] = windows.filter(([key]) => !s.known[track].has(key)).map(([key, emb]) => ({ track, key, emb }))
      for (const w of fresh) s.known[track].set(w.key, w.emb)
      appendWindows(s.file, fresh)
      if (s.recording) s.early += fresh.length
      // counts only: main.log is pasted into public issues
      log(`voices: round during the meeting: ${fresh.length} windows embedded in ${Date.now() - started} ms (${s.known[track].size} known so far)`)
    } catch (e) {
      log(`voices: round failed after ${Date.now() - started} ms: ${e instanceof Error ? e.message : String(e)}`)
    } finally { s.running = false }
  }

  p.onStart((m) => {
    if (!p.on() || m.transcriptionDeferred || !p.model()) return
    // a meeting stopped earlier that was never told apart keeps its file; its audio in memory is let go
    for (const [id, old] of sessions) if (!old.recording && id !== m.id) sessions.delete(id)
    const file = fileOf(m.id)
    // a recording carried on (or the app started again): what was listened to before is still good
    const s: Session = { audio: { me: new RecentAudio(), them: new RecentAudio() }, known: sessions.get(m.id)?.known ?? load(file), file, running: false, recording: true, early: 0 }
    clearInterval(sessions.get(m.id)?.timer)
    sessions.set(m.id, s)
    s.timer = setInterval(() => { void round(m.id, s) }, p.roundMs ?? ROUND_MS)
    s.timer.unref?.()
  })
  p.onAudio((id, listen) => {
    listen((track, ms, samples) => {
      // a copy into the buffer and nothing else: the recorder and transcription never wait on this
      try { const s = sessions.get(id); if (s?.recording) s.audio[track].push(ms, samples) } catch { /* never the recorder's problem */ }
    })
  })
  p.onStop((m) => {
    const s = sessions.get(m.id)
    if (!s) return
    clearInterval(s.timer); s.timer = undefined
    // the audio stays in memory for the pass that follows: the last minutes were in no round yet
    s.recording = false
  })

  return {
    /**
     * For the pass after the meeting: the windows of these lines that are known already, and the audio still in
     * memory of ones that are not. early: how many were listened to before the meeting stopped.
     */
    ready(id: string, track: Track, spans: Span[]): { known: Array<[string, Float32Array]>; clips: Array<[string, Float32Array]>; early: number } {
      const s = sessions.get(id)
      const known = s?.known[track] ?? load(fileOf(id))[track]
      const wanted = new Set(planWindows(spans).wanted.map(w => w.key))
      return {
        // only what these lines need: a line whose times changed since has other windows now
        known: [...known].filter(([key]) => wanted.has(key)),
        clips: s ? roundClips(spans, key => known.has(key), s.audio[track], true) : [],
        early: s?.early ?? 0,
      }
    },
    /** the meeting has been told apart: nothing of it is kept any longer */
    done(id: string) {
      const s = sessions.get(id)
      if (s?.recording) return
      sessions.delete(id)
      forgetWindows(fileOf(id))
    },
    /** one round now (tests) */
    roundNow: (id: string): Promise<void> => { const s = sessions.get(id); return s ? round(id, s) : Promise.resolve() },
  }
}
