import { MissingDictationModel, type DictationProblem, type DictationView } from '../../shared/dictation'
import { cleanSpoken } from '../../shared/cleanRead'
import { pcmLevel, micFloor, silentSpeech, speechSample, type MeterPacket, type SpeechAnchor } from '../../shared/speechWave'
import type { DictationDelivery } from './clipboard'
import { spellWords } from './words'
import { duckPurr, findPurr, outsidePurr } from './purr'
import { removeStartCue, startCueMs } from './startCue'

export type { DictationView }

/** two escapes this close throw a dictation away (one alone is just a key for the app underneath) */
const ESCAPE_TWICE_MS = 800
/** the longest a take runs: 10 minutes at 16 kHz */
const MAX_SAMPLES = 10 * 60 * 16_000
/** under this, the shortcut was pressed twice by mistake: nothing to read */
const TOO_SHORT = 16000 * 0.3
/** held at least this long, the shortcut is push to talk: letting go types it. Shorter is a tap: press again to finish */
export const HOLD_MS = 400
/** a take still being read when the next one starts is typed if its words come this soon after that press; later, Recent only */
const QUICK_MS = 2000

/**
 * Capture one dictation, then read the complete recording and deliver it with the person's preferred spelling.
 */
export function createDictation(d: {
  hasSpeech(samples: Float32Array, signal: AbortSignal): Promise<boolean>
  /** Reads the final 16 kHz mono recording. */
  read(samples: Float32Array, signal: AbortSignal): Promise<string>
  /** the person's own words, spelled as typed (Settings → Language) */
  words(): string[]
  /** the spoken language is English only: its fillers come out of every dictation, however short */
  english?(): boolean
  /** puts the text into the app in front */
  type(text: string, signal: AbortSignal, beforePaste: () => void): Promise<DictationDelivery>
  show(): void; hide(): void; doneSound(): void
  /** the pill's microphone */
  listen(signal: AbortSignal): void; stopListening(): void
  level(packet: MeterPacket): void
  send(view: DictationView): void
  /** a dictation started (true) or ended (false): other model work waits meanwhile */
  active?(on: boolean): void
  /** starts the speech model if it isn't loaded: settles once it is (undefined: loaded already) */
  warm?(): Promise<void> | undefined
  save(text: string, ms: number): void
}) {
  type Run = {
    chunks: Float32Array[]; length: number; firstSampleAt?: number
    /** when the start sound began (cueAt), and when the read looks for it to take it out (the Mac) */
    cueAt?: number; startCueRequestedAt?: number
    floor: number[]; speech: SpeechAnchor; abort: AbortController
    escapeAt: number; finishing: boolean
    /** when the next take started while this one was still being read */
    replacedAt?: number
    /** its start cue came back through the microphone: the cue is muted in a password field, so it didn't start in one */
    cueHeard?: boolean
  }
  let run: Run | undefined
  let noteTimer: ReturnType<typeof setTimeout> | undefined
  let holding = false, pressedAt = 0
  /** when any take's words last started going into the app */
  let typedAt = 0

  const read = async (r: Run) => {
    const samples = new Float32Array(r.length)
    let offset = 0
    for (const chunk of r.chunks) { samples.set(chunk, offset); offset += chunk.length }
    const expected = r.startCueRequestedAt !== undefined && r.firstSampleAt !== undefined
      ? Math.round((r.startCueRequestedAt - r.firstSampleAt) * 16) : undefined
    const removed = expected !== undefined && removeStartCue(samples, expected)
    const onset = expected !== undefined && !removed ? findPurr(samples, expected) : undefined
    r.cueHeard = removed || onset !== undefined
    const speech = await d.hasSpeech(onset === undefined ? samples : outsidePurr(samples, onset), r.abort.signal)
    if (!speech || r.abort.signal.aborted) return ''
    if (onset !== undefined) duckPurr(samples, onset)
    return d.read(samples, r.abort.signal)
  }
  const end = (r: Run) => {
    r.abort.abort()
    // a finishing one stopped the microphone already
    if (!r.finishing) d.stopListening()
    if (run === r) { run = undefined; d.active?.(false) }
    // the keys of the press that ended it may still be down: their release no longer comes (its signal is aborted)
    holding = false
  }
  const keep = (text: string, ms: number) => { try { d.save(text, ms) } catch { console.warn('DICTATION history-write-failed') } }
  const note = (problem: DictationProblem) => {
    d.send({ state: 'error', problem })
    clearTimeout(noteTimer)
    noteTimer = setTimeout(() => { if (!run) d.hide() }, 8500)
  }

  const finish = async (r: Run) => {
    d.stopListening()
    r.finishing = true
    d.doneSound()
    const ms = Math.round(r.length / 16)
    if (r.length < TOO_SHORT) { end(r); d.hide(); return }
    d.send({ state: 'finishing' })
    let text: string
    const readFrom = Date.now()
    try { text = spellWords(cleanSpoken((await read(r)).trim(), d.english?.()), d.words()) } catch (error) {
      if (run !== r) return
      const problem = error instanceof MissingDictationModel ? 'model' : 'read'
      console.warn(problem === 'model' ? 'DICTATION model-missing' : 'DICTATION read-failed')
      end(r); note(problem); return
    }
    const replaced = run !== r
    // Nothing tells the app the field a replaced take started in but its start cue, muted in a password field: not
    // heard, it may have started in one, so none of it is kept.
    const keepable = !replaced || r.cueHeard
    if (replaced) {
      // Cancelled, or the next take started while this one was read. Typed only if it came quickly and ahead of any
      // newer words; otherwise kept in Recent, so nothing lands after the person has moved on and nothing is lost.
      if (r.abort.signal.aborted || !text) return
      if (Date.now() - r.replacedAt! > QUICK_MS || typedAt >= r.replacedAt!) { if (keepable) keep(text, ms); return }
    } else if (!text) { end(r); d.hide(); return }
    typedAt = Date.now()
    const deliverFrom = Date.now()
    const typed = await d.type(text, r.abort.signal, () => {
      if (run !== r) return
      // The target can paint the words before the native paste helper returns.
      d.send({ state: 'pasting' })
    }).catch(() => 'failed' as const)
    const deliveredIn = Date.now() - deliverFrom
    // The words are in: the pill goes at once, and the rest (Recent, the log, model work, the helper
    // putting the old clipboard back) follows unseen. A replaced take leaves the pill, the microphone and the sounds
    // to the one listening now.
    if (run === r) {
      if (typed === 'failed') { end(r); note('clipboard') }
      else {
        d.hide()
        end(r)
      }
    }
    // kept after delivery, so words meant for a password field are never in history; kept when delivery failed, so
    // they can be copied again from there
    if (typed !== 'secure' && keepable) keep(text, ms)
    // where a slow dictation's time went (a summary being written alongside made it lag, 12-07): numbers only
    console.info(`DICTATION took ${ms} ms of audio: read ${deliverFrom - readFrom} ms, delivered in ${deliveredIn} ms (${typed})`)
  }

  const cancel = () => {
    if (run) end(run)
    holding = false
    clearTimeout(noteTimer)
    d.hide()
  }
  return {
    cancel,
    /**
     * The shortcut went down: start, or finish the one going (the keys repeat while held: those presses don't count until
     * release). One still being read goes on reading while the next starts: see finish for where its words go.
     */
    press() {
      if (holding) return
      if (run && !run.finishing) {
        const r = run
        holding = true
        void finish(r)
        return r.abort.signal
      }
      if (run) run.replacedAt = Date.now()
      holding = true
      pressedAt = Date.now()
      clearTimeout(noteTimer)
      const r: Run = { chunks: [], length: 0, floor: [], speech: silentSpeech, abort: new AbortController(), escapeAt: 0, finishing: false }
      run = r
      d.show()
      d.listen(r.abort.signal)
      d.active?.(true)
      // the speech model loads while the person talks (it took 14 s cold, 12-08); the pill shows it's loading meanwhile
      const warming = d.warm?.()
      d.send({ state: warming ? 'loading' : 'listening' })
      warming?.then(() => { if (run === r && !r.finishing) d.send({ state: 'listening' }) }, () => { /* the read says what went wrong */ })
      return r.abort.signal
    },
    /** the shortcut's keys came up: after a hold, that's the end of the dictation */
    release() {
      holding = false
      if (run && !run.finishing && Date.now() - pressedAt >= HOLD_MS) void finish(run)
    },
    /**
     * The helper can start before or after the mic. The meter stays flat while its sound plays (the pill shows the bars
     * then); removable (the Mac), the read also takes that sound out of this capture.
     */
    startCueRequested(at: number, signal: AbortSignal, removable = true) {
      if (run?.abort.signal !== signal || signal.aborted) return
      run.cueAt = at
      if (removable) run.startCueRequestedAt = at
    },
    /** Time of the first sample in this 16 kHz mono microphone packet, in epoch milliseconds. */
    audio(samples: Float32Array, startedAt = performance.timeOrigin + performance.now() - samples.length / 16) {
      if (!run || run.finishing || !samples.length) return
      run.firstSampleAt ??= startedAt
      run.chunks.push(samples)
      run.length += samples.length
      // a tap that's never finished ends by itself, as a hold does: the mic doesn't stay open for good
      if (run.length > MAX_SAMPLES) { void finish(run); return }
      // Yogurt's own start sound reaches the mic: the meter shouldn't jump for it as if the person spoke. The read
      // removes it from the audio; the meter just stays flat for as long as it plays.
      const cue = run.cueAt
      const end = startedAt + samples.length / 16
      const levels = { me: cue !== undefined && end > cue && startedAt < cue + startCueMs() ? 0 : pcmLevel(samples), them: 0 }
      run.speech = speechSample(run.speech, levels, performance.timeOrigin + performance.now(), micFloor(run.floor, levels))
      d.level({ ...levels, speech: run.speech })
    },
    escape() {
      const r = run
      if (!r || r.finishing) return
      const now = Date.now()
      if (now - r.escapeAt < ESCAPE_TWICE_MS) { cancel(); return }
      r.escapeAt = now
    },
    /** the microphone couldn't be opened: this dictation ends and the pill says so */
    fail(problem: DictationProblem) { if (!run || run.finishing) return; end(run); note(problem) },
    active: () => !!run,
    /** the microphone is open: the next press finishes this one (one being read is not: the next press starts another) */
    listening: () => !!run && !run.finishing,
  }
}
