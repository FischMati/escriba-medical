import { AUDIO_SPEAKER } from '../../shared/audioUpload'
import type { VoiceTurn } from './run'

/**
 * From voices to names on the transcript's lines. Only lines that say nothing yet (Them, Audio on an uploaded
 * recording, or the mic's lines in a room) get one: a name from the call app or a voice label from an earlier pass is
 * never changed.
 *
 * A voice whose already-named lines are mostly one name, with no other name having a real share of them, is that
 * person, so the call app's names carry over to that voice's unnamed lines. A wrong name is worse than none, so a
 * voice with two names in it stays a number. Any other voice is "Speaker N", numbered after those already used, the
 * one heard most first. A recording with one voice and nothing named stays as it is: there is no one to tell apart.
 */

export type NamedLine = { id: number; startMs: number; endMs: number; speaker: string | null }

/** a name carries over to a voice's other lines when at least this many of its lines have it, and most of them */
const MIN_NAMED = 3
const MOST = 0.6
/** and no other name has this much of them: then two people may have been put together as one voice */
const OTHER = 0.2
/** a voice's number, as this pass gives it */
export const LABEL = /^Speaker (\d+)$/
/** no one yet: Them on a call, Audio on an uploaded recording */
export const unnamed = (speaker: string | null) => speaker === null || speaker === AUDIO_SPEAKER

/** The name a voice's named lines give the rest of it (name → how many lines have it), or undefined when none is sure enough */
function carried(m: Map<string, number>): string | undefined {
  if (!m.size) return undefined
  const total = [...m.values()].reduce((a, b) => a + b, 0)
  const [[top, n], second] = [...m].sort((a, b) => b[1] - a[1])
  return n >= MIN_NAMED && n / total >= MOST && (second?.[1] ?? 0) / total < OTHER ? top : undefined
}

/** The voice heard most over each line, or null when no turn covers it */
export function voiceOfLines(lines: NamedLine[], turns: VoiceTurn[]): Map<number, number | null> {
  const sorted = [...turns].sort((a, b) => a.startMs - b.startMs)
  const out = new Map<number, number | null>()
  let from = 0
  for (const l of [...lines].sort((a, b) => a.startMs - b.startMs)) {
    while (from < sorted.length && sorted[from].endMs <= l.startMs) from++
    const time = new Map<number, number>()
    for (let i = from; i < sorted.length && sorted[i].startMs < l.endMs; i++) {
      const t = sorted[i], o = Math.min(l.endMs, t.endMs) - Math.max(l.startMs, t.startMs)
      if (o > 0) time.set(t.voice, (time.get(t.voice) ?? 0) + o)
    }
    out.set(l.id, time.size ? [...time].sort((a, b) => b[1] - a[1])[0][0] : null)
  }
  return out
}

/** The names to give the lines that have none: [{ id, speaker }] */
export function nameVoices(lines: NamedLine[], turns: VoiceTurn[], voices: number, o: { /** a line with no name yet (the mic's lines in a room: as recorded) */ open?: (speaker: string | null) => boolean
  /** a meeting told apart before: only lines with no name get one, the one most of their voice's named lines have. No new numbers, nothing renamed */ fill?: boolean
  /** names for voices from the call app's other readings (who was unmuted, voices/unmuted.ts), used where lines name none */ known?: Map<number, string>
  /** false on a call: a voice with no name stays as it is, never Speaker 1 */ numbers?: boolean } = {}): Array<{ id: number; speaker: string }> {
  const blank = o.open ?? unnamed
  const voiceOf = voiceOfLines(lines, turns)
  const open = lines.filter(l => blank(l.speaker) && voiceOf.get(l.id) != null)
  if (!open.length) return []

  // what each voice's named lines say
  const said = new Map<number, Map<string, number>>()
  for (const l of lines) {
    const v = voiceOf.get(l.id)
    if (v == null || blank(l.speaker)) continue
    const m = said.get(v) ?? new Map<string, number>()
    m.set(l.speaker!, (m.get(l.speaker!) ?? 0) + 1)
    said.set(v, m)
  }
  const nameOf = new Map<number, string>()
  for (const [v, m] of said) { const name = o.fill ? [...m].sort((a, b) => b[1] - a[1])[0][0] : carried(m); if (name) nameOf.set(v, name) }
  // a name another voice has already, or two voices would take, is no one's
  const taken = new Set(nameOf.values()), count = new Map<string, number>()
  for (const n of o.known?.values() ?? []) count.set(n, (count.get(n) ?? 0) + 1)
  for (const [v, n] of o.known ?? []) if (!nameOf.has(v) && !taken.has(n) && count.get(n) === 1) nameOf.set(v, n)

  const heard = [...new Set(open.map(l => voiceOf.get(l.id)!))]
  const left = heard.filter(v => !nameOf.has(v))
  // one voice, nothing to carry over: telling it apart from no one adds nothing
  if (voices <= 1 && (o.fill || nameOf.size === 0)) return []
  // after the numbers that stand (a meeting recorded on); numbers being given again don't count
  let next = Math.max(0, ...lines.map(l => (blank(l.speaker) ? 0 : Number(LABEL.exec(l.speaker ?? '')?.[1] ?? 0)))) + 1
  // voices come numbered by how much they are heard (cluster.ts), so Speaker 1 is the one heard most
  if (!o.fill && o.numbers !== false) for (const v of left.sort((a, b) => a - b)) nameOf.set(v, `Speaker ${next++}`)
  return open.flatMap(l => { const speaker = nameOf.get(voiceOf.get(l.id)!); return speaker ? [{ id: l.id, speaker }] : [] })
}
