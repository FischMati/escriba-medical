/**
 * Names for voices from who was unmuted while they spoke (#230). Zoom 7.2.5 never marks who is talking, and in a big
 * call several people stay unmuted, so no single moment names anyone. Over a whole meeting, though, a voice speaks
 * while its own person is unmuted, and that person is unmuted far more then than usual. A voice gets a name only when
 * exactly one person fits: unmuted for most of what the voice said, not unmuted most of the meeting anyway, and much
 * more often while it spoke. Anything else stays a number: a wrong name is worse than none.
 */

/** who on the other side was unmuted from this moment on (meeting time); null: the call app could not be read */
export type UnmutedPoint = { ms: number; open: string[] | null }
type Turn = { startMs: number; endMs: number; voice: number }

/** a voice needs this much speech read from the app before it is named */
const MIN_SPEECH_MS = 20_000
/** its person was unmuted for at least this share of it */
const SHARE = 0.8
/** someone unmuted for more than this share of the whole meeting can't be told apart this way */
const MAX_USUAL = 0.6
/** and was unmuted this many times more often while the voice spoke than usual */
const LIFT = 1.5

/** The moments who is unmuted changes, from the call readings, without the person using Yogurt */
export function unmutedPoints(samples: ReadonlyArray<{ ms: number; ok?: boolean; unmuted?: string[]; me: string | null }>, myNames: string[] = []): UnmutedPoint[] {
  const mine = new Set([...myNames].filter(Boolean).map(n => n.toLocaleLowerCase()))
  const out: UnmutedPoint[] = []
  let last: string | undefined
  for (const s of samples) {
    const open = s.ok === false ? null : (s.unmuted ?? []).filter(n => n !== s.me && !mine.has(n.toLocaleLowerCase())).sort()
    const key = JSON.stringify(open)
    if (key !== last) { out.push({ ms: s.ms, open }); last = key }
  }
  return out
}

/** voice → name, for the voices exactly one person fits */
export function namesByUnmuted(turns: readonly Turn[], points: readonly UnmutedPoint[]): Map<number, string> {
  const names = new Map<number, string>()
  if (!points.length || !turns.length) return names
  const sorted = [...points].sort((a, b) => a.ms - b.ms)
  const end = Math.max(sorted.at(-1)!.ms, ...turns.map(t => t.endMs))
  const spans = sorted.map((p, i) => ({ from: p.ms, to: sorted[i + 1]?.ms ?? end, open: p.open }))
  /** readable time and each person's unmuted time within [from, to) */
  const tally = (from: number, to: number, read: { ms: number }, open: Map<string, number>) => {
    for (const s of spans) {
      const o = Math.min(to, s.to) - Math.max(from, s.from)
      if (o <= 0 || !s.open) continue
      read.ms += o
      for (const n of s.open) open.set(n, (open.get(n) ?? 0) + o)
    }
  }
  const all = { ms: 0 }, usual = new Map<string, number>()
  tally(sorted[0].ms, end, all, usual)
  if (!all.ms) return names
  for (const voice of new Set(turns.map(t => t.voice))) {
    const read = { ms: 0 }, open = new Map<string, number>()
    for (const t of turns) if (t.voice === voice) tally(t.startMs, t.endMs, read, open)
    if (read.ms < MIN_SPEECH_MS) continue
    const fits = [...open].filter(([n, ms]) => {
      const share = ms / read.ms, base = (usual.get(n) ?? 0) / all.ms
      return share >= SHARE && base <= MAX_USUAL && share >= LIFT * base
    })
    if (fits.length === 1) names.set(voice, fits[0][0])
  }
  return names
}
