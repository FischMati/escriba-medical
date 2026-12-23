import { expect, it } from 'vitest'
import { namesByUnmuted, unmutedPoints, type UnmutedPoint } from '../src/main/voices/unmuted'

// #230: Zoom 7.2.5 never marks who is talking. In a big call several people stay unmuted, so no single moment names
// anyone, but over a whole meeting each voice speaks while its own person is unmuted, and that person unmutes far
// more then than they usually are.
const S = 1000
type Turn = { startMs: number; endMs: number; voice: number }

/** a 13-person daily: Ana and Ben unmute to talk; Cy and Dee stay unmuted the whole time; the rest stay muted */
function daily() {
  const turns: Turn[] = [], points: UnmutedPoint[] = []
  let t = 0
  const say = (voice: number, opener: string | null, ms: number) => {
    const open = ['Cy', 'Dee', ...(opener ? [opener] : [])]
    points.push({ ms: t, open })
    turns.push({ startMs: t, endMs: t + ms, voice })
    t += ms
    points.push({ ms: t, open: ['Cy', 'Dee'] })
    t += 5 * S
  }
  for (let round = 0; round < 6; round++) { say(0, 'Ana', 12 * S); say(1, 'Ben', 9 * S); say(2, null, 10 * S) }
  return { turns, points }
}

it('names each voice after the one person who unmutes while it speaks', () => {
  const { turns, points } = daily()
  const names = namesByUnmuted(turns, points)
  expect(names.get(0)).toBe('Ana')
  expect(names.get(1)).toBe('Ben')
})

it('never names a voice after someone unmuted all along: voice 2 talks while only Cy and Dee are open', () => {
  const { turns, points } = daily()
  expect(namesByUnmuted(turns, points).has(2)).toBe(false)
})

it('names nobody when two people were unmuted every time the voice spoke', () => {
  const turns: Turn[] = [], points: UnmutedPoint[] = []
  for (let i = 0; i < 6; i++) {
    points.push({ ms: i * 20 * S, open: ['Ana', 'Ben'] }, { ms: i * 20 * S + 10 * S, open: [] })
    turns.push({ startMs: i * 20 * S, endMs: i * 20 * S + 10 * S, voice: 0 })
  }
  expect(namesByUnmuted(turns, points).size).toBe(0)
})

it('needs enough of a voice to go on, and ignores time the app could not be read', () => {
  const short = namesByUnmuted([{ startMs: 0, endMs: 5 * S, voice: 0 }], [{ ms: 0, open: ['Ana'] }, { ms: 5 * S, open: [] }, { ms: 60 * S, open: [] }])
  expect(short.size).toBe(0)
  const unread = namesByUnmuted([{ startMs: 0, endMs: 40 * S, voice: 0 }], [{ ms: 0, open: null }, { ms: 100 * S, open: [] }])
  expect(unread.size).toBe(0)
})

it('keeps only the moments who is unmuted changes, without the person using Yogurt', () => {
  const samples = [
    { ms: 0, unmuted: ['Me', 'Ana'], me: 'Me' }, { ms: 400, unmuted: ['Ana', 'Me'], me: 'Me' },
    { ms: 800, unmuted: [], me: 'Me' }, { ms: 1200, ok: false, unmuted: [], me: null },
  ]
  expect(unmutedPoints(samples)).toEqual([{ ms: 0, open: ['Ana'] }, { ms: 800, open: [] }, { ms: 1200, open: null }])
})
