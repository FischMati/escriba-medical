import type { Store } from '../store'
import type { Queue } from '../notes/queue'
import { inRoom, micBlank } from '../../shared/micVoice'
import { LABEL, nameVoices, unnamed } from './assign'
import { namesByUnmuted, unmutedPoints } from './unmuted'
import type { VoicesRequest } from './worker'

/**
 * Who said what, told apart by voice once a meeting is over. Runs after the transcript is final and the call app's
 * names are in, before the summary is written (the summary uses the names, and a summarised meeting may have its
 * audio removed). Only lines with no name yet get one (assign.ts), so the call app's names always stand.
 *
 * A room heard on one microphone (nothing from a call, shared/micVoice.ts inRoom) is what gets told apart, on the mic's
 * track: with two or more voices every one of them gets a number, the person's own too (nobody is guessed to be
 * "You"); with one voice the lines stay as they are. A call is never numbered: the mic is the person, the other side
 * is its own track, and the call app names people. The one use of voices there is carrying the names Zoom gives by who
 * is unmuted (unmuted.ts) to the rest of that voice's lines.
 *
 * Each pass is a job in the model queue (notes/queue.ts), so it never runs next to the notes model's work, and on a
 * small Mac never while a meeting records. Most of the listening is done while the meeting records (precompute.ts).
 * Nothing about a voice is kept once the pass is done.
 */

/**
 * The grouping in use. Raised when it changes, so meetings told apart by an older one are done again where their
 * recording is still on the computer (catchUp), filling in only the lines that have no name. 2: lines under half a
 * second get a voice too (they were left as the person's own, or as Them).
 */
export const VOICES_VERSION = 2

/** The summary waits this long for the voices, so it is written with them; past it the summary goes first and the labels land after it */
export const VOICES_WAIT_MS = 2 * 60_000

type Told = { turns: Array<{ startMs: number; endMs: number; voice: number }>; voices: number; short?: { byVoice: number; byNeighbour: number }; windows?: { embedded: number; known: number } }
/** One recording's voices told apart (process.ts runs the worker); rejects when stopped through the signal */
export type TellApart = (request: VoicesRequest, signal: AbortSignal) => Promise<Told>

export function hookVoices(p: {
  store: Pick<Store, 'meeting' | 'segments' | 'setSegmentSpeakers' | 'speakerOrder' | 'recordingSpeakers'>
  /** the person's own names, never another voice's */
  myNames?: () => string[]
  queue: Pick<Queue, 'enqueue' | 'later'>
  /** telling speakers apart is on in Settings */
  on: () => boolean
  /** the voice model's file once it is downloaded and checked (model.ts) */
  model: () => string | undefined
  /** a side's recording (the other side's on a call, the mic's for a room), or null when there is none */
  trackFile: (id: string, track: 'me' | 'them') => string | null
  /**
   * what was listened to while the meeting was recorded (precompute.ts): the windows known already and the audio in
   * memory of ones that are not, so the pass has little or nothing left to listen to; and the word that it is done
   */
  early?: { ready(id: string, track: 'me' | 'them', spans: Array<{ startMs: number; endMs: number }>): { known: Array<[string, Float32Array]>; clips: Array<[string, Float32Array]>; early: number }; done(id: string): void }
  /** the meetings that had a pass, kept between starts, so each is told apart once without being asked (passed.ts) */
  passed?: { version(id: string): number | undefined; add(id: string, version: number): void }
  /** every finished meeting, newest first: the ones never told apart whose recording is still here are done by themselves */
  meetings?: () => string[]
  /** the recorder, which decodes its own files */
  helper: () => string
  tellApart: TellApart
  /** lines got their names: the window reads them again, and the summary may be due */
  changed: (id: string) => void
  /** off: nothing runs (fake mode, unless a test asks for voices) */
  off?: boolean
  /** a test's stand-in for the model: no download, no worker; each line of the other side another voice, in turn,
   * with the same naming and refresh as the real thing */
  fake?: boolean
  summaryWaitMs?: number
  log?: (msg: string) => void
}) {
  const log = p.log ?? ((s: string) => console.info(s))
  const runs = new Map<string, Promise<void>>()
  /** the side to tell apart: the mic's in a room, the other side's on a call; and which of its lines have no name yet */
  const sideOf = (id: string) => {
    const all = p.store.segments(id), room = inRoom(all), track: 'me' | 'them' = room ? 'me' : 'them'
    // told apart by an older pass: only the lines it left with no name are filled in. Nothing that has a name changes
    const fill = (p.passed?.version(id) ?? VOICES_VERSION) < VOICES_VERSION
    const lines = all.filter(s => s.track === track)
    // a call whose app names people is left to those names: on call audio one voice can sound like two, and a number
    // beside the real names (the same person as Speaker 1 and Speaker 2) is worse than no name
    const named = !room && lines.some(s => !unnamed(s.speaker) && !LABEL.test(s.speaker!))
    // an uploaded recording is one file with no call behind it (a voice memo of a room), kept on the other side's track:
    // it is numbered like a room (#328)
    const numbers = room || p.store.meeting(id)?.source === 'audio-file'
    return { room, track, open: room ? micBlank : unnamed, fill, named, lines, numbers }
  }
  /** who Zoom showed unmuted through the call, the only thing voices are used for on a call (#230) */
  const unmuted = (id: string) => unmutedPoints(p.store.recordingSpeakers(id), p.myNames?.() ?? [])
  /**
   * A finished meeting with lines still to name. A room on one microphone or an uploaded file always; a call only when Zoom showed who was
   * unmuted: the call already splits the person from the other side, and numbering its voices got people wrong.
   */
  const due = (id: string) => {
    const m = p.store.meeting(id)
    if (!m || m.state === 'recording') return false
    const side = sideOf(id)
    if (side.named || !side.lines.some(s => side.open(s.speaker))) return false
    return side.numbers || unmuted(id).some(u => u.open?.length)
  }

  const pass = async (id: string, signal: AbortSignal) => {
    if (!p.on() || !due(id)) return
    const embedding = p.fake ? '' : p.model()
    if (embedding === undefined) { log('voices: the voice model is not on this computer yet'); return }
    const { room, track } = sideOf(id)
    const file = p.trackFile(id, track)
    if (!file) { log(`voices: no recording of ${room ? 'the microphone' : 'the other side'}`); return }
    const started = Date.now()
    // every line of that side, named or not: names already there carry over to the rest of their voice
    const spans = sideOf(id).lines.map(s => ({ startMs: s.startMs, endMs: s.endMs }))
    const pre = p.early?.ready(id, track, spans)
    const { turns, voices, short, windows } = p.fake ? await fakeVoices(spans) : await p.tellApart({ file, helper: p.helper(), embedding, spans, ...(pre ? { known: pre.known, clips: pre.clips } : {}) }, signal)
    // stopped for a recording: the queue runs it again from the start afterwards
    signal.throwIfAborted()
    // read again: the call app's names may have come while this ran, and they stand
    const now = sideOf(id), lines = now.lines
    if (p.store.meeting(id)?.state === 'recording' || now.track !== track || now.named) return
    // on a call, who the app showed unmuted names voices it never marked talking (#230)
    const known = room ? undefined : namesByUnmuted(turns, unmuted(id))
    const named = nameVoices(lines, turns, voices, { open: now.open, fill: now.fill, known, numbers: now.numbers })
    if (named.length) {
      p.store.setSegmentSpeakers(named)
      for (const name of new Set(named.map(n => n.speaker))) p.store.speakerOrder(id, name)
      p.changed(id)
    }
    // counts only: main.log is pasted into public issues
    p.passed?.add(id, VOICES_VERSION)
    p.early?.done(id)
    const total = (windows?.embedded ?? 0) + (windows?.known ?? 0)
    log(`voices: ${voices} told apart in ${Math.round((Date.now() - started) / 1000)} s, ${named.length} of ${lines.length} lines of ${room ? 'the microphone (a room)' : 'the other side'} named${short && voices >= 2 ? `; short lines: ${short.byVoice} by their own voice, ${short.byNeighbour} by the line next to them` : ''}${now.fill ? ' (told apart before: only lines with no name were filled in)' : ''}${pre && total ? `; ${pre.early} of ${total} windows were listened to while the meeting was recorded, ${windows?.embedded ?? 0} read from the recording now` : ''}`)
  }

  /** tells the voices of a finished meeting apart (once at a time); resolves when its lines have their names, or it gave up. Never rejects */
  const run = (id: string, low = false): Promise<void> => {
    if (p.off || !p.on()) return Promise.resolve()
    const pending = runs.get(id)
    if (pending) return pending
    const job = Promise.resolve().then(() => {
        if (!due(id)) return
        const queued = p.queue.enqueue(signal => pass(id, signal), 'voices', id)
        // low: behind everything else (a meeting from earlier, caught up on)
        if (low) p.queue.later(id, 'voices')
        return queued
      })
      .catch(e => console.error('voices: telling the voices apart failed', e))
      .finally(() => { runs.delete(id) })
    runs.set(id, job)
    return job
  }

  /**
   * Meetings recorded before this, or while the voice model was still downloading: each one whose recording is still
   * on the computer is told apart once, by itself, behind everything else in the queue.
   */
  const catchUp = () => {
    if (p.off || !p.on() || !p.passed || !p.meetings || (!p.fake && p.model() === undefined)) return
    for (const id of p.meetings()) {
      if ((p.passed.version(id) ?? 0) >= VOICES_VERSION || runs.has(id)) continue
      const m = p.store.meeting(id)
      if (!m || m.state === 'recording' || !due(id) || !p.trackFile(id, sideOf(id).track)) continue
      log(p.passed.version(id) === undefined ? 'voices: a meeting recorded earlier is told apart now' : 'voices: a meeting told apart by an older grouping is done again')
      void run(id, true)
    }
  }

  return {
    run,
    catchUp,
    /**
     * For the summary: the same pass, waited on for at most VOICES_WAIT_MS. Past that it resolves anyway, and the pass
     * goes behind the summary in the queue: its labels land afterwards.
     */
    async forSummary(id: string): Promise<void> {
      const job = run(id)
      let timer: NodeJS.Timeout | undefined
      const late = await Promise.race([job.then(() => false), new Promise<boolean>(r => { timer = setTimeout(() => r(true), p.summaryWaitMs ?? VOICES_WAIT_MS) })])
      clearTimeout(timer)
      if (late) { log('voices: the summary goes first, the voices are told apart after it'); p.queue.later(id, 'voices') }
    },
    /** resolves once no pass is waiting or running for the meeting: its recording is needed until then */
    settled: (id: string): Promise<void> => runs.get(id) ?? Promise.resolve(),
  }
}

/** tests: each line of the other side another voice in turn (two voices), after a moment */
async function fakeVoices(spans: Array<{ startMs: number; endMs: number }>): Promise<Told> {
  await new Promise(r => setTimeout(r, 300))
  return { turns: spans.map((s, i) => ({ ...s, voice: i % 2 })), voices: 2 }
}
