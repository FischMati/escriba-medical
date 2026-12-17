/** The split protocol moves a signed *suffix*. Never offer a cut which would
 * put a late-arriving earlier sentence into the new session (or the inverse).
 * The displayed first line need not have the smallest seq in that suffix. */
export const LONG_PAUSE_MS = 30 * 60_000

type Timed = { seq: number; startMs: number; endMs: number }

export function splitTimeline<T extends Timed>(signed: T[], resumes: Record<number, number>, dismissed: number[], threshold: number, echoes: number[] = []) {
  const ordered = [...signed].sort((a, b) => a.startMs - b.startMs || a.seq - b.seq)
  const first: number[] = []
  let minSeq = Infinity
  for (let i = ordered.length - 1; i >= 0; i--) {
    first[i] = minSeq = Math.min(minSeq, ordered[i].seq)
  }
  let maxSeq = -1, end = 0
  const hidden = new Set(dismissed)
  const rows = ordered.map((line, i) => {
    const boundary = i > 0 && maxSeq < first[i] ? first[i] : null
    const gap = boundary == null || hidden.has(boundary) ? 0 : Math.max(line.startMs - end, resumes[boundary] ?? 0)
    maxSeq = Math.max(maxSeq, line.seq)
    end = Math.max(end, line.endMs)
    return { ...line, boundary, pauseMs: gap >= threshold ? gap : 0 }
  })
  if (!echoes.length) return rows
  // An echo still has a signed sequence number. If it opened a new visit,
  // show the real cut on the next visible line, never on an invisible row.
  const muted = new Set(echoes)
  const visible: typeof rows = []
  let pending: { boundary: number; pauseMs: number } | undefined
  for (const row of rows) {
    if (muted.has(row.seq)) {
      if (row.boundary != null && (!pending || row.pauseMs)) pending = { boundary: row.boundary, pauseMs: row.pauseMs }
      continue
    }
    const cut = !visible.length ? { boundary: null, pauseMs: 0 } :
      pending && !row.pauseMs ? pending : { boundary: row.boundary, pauseMs: row.pauseMs }
    visible.push({ ...row, ...cut })
    pending = undefined
  }
  return visible
}
