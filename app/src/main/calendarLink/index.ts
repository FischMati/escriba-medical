import { calendarAddress as normalize } from '../../shared/calendarLink'
export { normalize }
import { randomUUID } from 'node:crypto'
import { loadSettings, updateSettings } from '../settings'
import { CalendarTooBig } from './get'
import { icsFeed, type IcsFeed, type RawEvent } from './ics'

/**
 * Calendar links: Windows and Linux have no system calendar Yogurt can read, so the person pastes their calendar's
 * private iCal address (Google's "Secret address in iCal format", Outlook's published calendar). It is kept only on
 * this computer, sealed with the system keychain where there is one, and read from here every few minutes. The events
 * come out in the Mac helper's shape, so the agenda, call detection and attendees work as on a Mac (calendar.ts).
 */

export type LinkError = 'bad-url' | 'unreachable' | 'not-calendar' | 'public-address' | 'too-big'
export type AddResult = { ok: true; id: string; name: string } | { ok: false; error: LinkError }
type Stored = { id: string; name: string; host: string; url: string }

/** how long a fetched feed is used before asking for it again */
export const REFRESH_MS = 5 * 60_000


export function createCalendarLinks(d: {
  file: string
  get: (url: string) => Promise<string>
  /** keep the address from being readable in settings.json: the system keychain (safeStorage), or as it is without one */
  seal: (plain: string) => string
  open: (sealed: string) => string
  now?: () => number
}) {
  const now = d.now ?? Date.now
  // Keep the parsed feed (#79: parsing it on every read, each minute, froze the app).
  type Entry = { at: number; feed: IcsFeed }
  const cache = new Map<string, Entry>()
  const pending = new Map<string, Promise<Entry | null>>()
  const retryOpenAt = new Map<string, number>()
  const stored = (): Stored[] => loadSettings(d.file).calendarLinks ?? []

  async function refresh(l: Stored): Promise<Entry | null> {
    let url: string
    try { url = d.open(l.url) } catch {
      // A locked keychain must not prompt on every agenda or call-detection read.
      retryOpenAt.set(l.id, now() + REFRESH_MS)
      return null
    }
    if (!url) return null
    retryOpenAt.delete(l.id)
    try {
      const text = await d.get(url)
      return { at: now(), feed: icsFeed(text, { id: l.id, name: l.name }) }
    } catch (e) {
      console.warn('calendar link: could not read', l.host, e instanceof Error ? e.message : e)
      return null
    }
  }

  /** Use the parsed feed for five minutes, keeping the last good copy when a refresh fails. */
  async function feed(l: Stored, unavailable?: string[]): Promise<IcsFeed | null> {
    const hit = cache.get(l.id)
    if (hit && now() - hit.at < REFRESH_MS) return hit.feed
    if (now() >= (retryOpenAt.get(l.id) ?? 0)) {
      // Share the refresh, never cache the decrypted address.
      const request = pending.get(l.id) ?? refresh(l)
      pending.set(l.id, request)
      const entry = await request
      if (pending.get(l.id) === request) {
        pending.delete(l.id)
        if (entry) cache.set(l.id, entry)
      }
      if (entry) return entry.feed
    }
    unavailable?.push(l.name)
    return hit?.feed ?? null
  }

  return {
    /** Recheck an accepted reminder against its source without losing the agenda's offline copy. */
    invalidate() {
      pending.clear()
      for (const hit of cache.values()) hit.at = -Infinity
    },
    /** the connected calendars, never their addresses */
    list: () => stored().map(({ id, name, host }) => ({ id, name, host })),
    status: (): 'granted' | 'notDetermined' => (stored().length ? 'granted' : 'notDetermined'),
    async add(raw: string): Promise<AddResult> {
      const url = normalize(raw)
      if (!url) return { ok: false, error: 'bad-url' }
      // Google's public address only answers for a public calendar; work accounts often have no secret one to use instead
      const publicGoogle = url.hostname === 'calendar.google.com' && /\/public\/[^/]*\.ics$/i.test(url.pathname)
      let t: string
      try { t = await d.get(url.toString()) } catch (e) {
        // reached, but more than Yogurt reads (#146): saying it couldn't be reached sent people checking their connection
        if (e instanceof CalendarTooBig) return { ok: false, error: 'too-big' }
        return { ok: false, error: publicGoogle ? 'public-address' : 'unreachable' }
      }
      const id = randomUUID()
      // parsed once here, and kept: a feed with years of history takes a moment to read
      const ref = { id, name: '' }
      let f: IcsFeed
      try { f = icsFeed(t, ref) } catch { return { ok: false, error: publicGoogle ? 'public-address' : 'not-calendar' } }
      const host = url.hostname
      const label = ref.name = f.name ?? host
      updateSettings(d.file, { calendarLinks: [...stored(), { id, name: label, host, url: d.seal(url.toString()) }] })
      cache.set(id, { at: now(), feed: f })
      return { ok: true, id, name: label }
    },
    remove(id: string) {
      pending.delete(id)
      retryOpenAt.delete(id)
      cache.delete(id)
      updateSettings(d.file, { calendarLinks: stored().filter((l) => l.id !== id) })
    },
    /** one per link, as calendar.ts's calendars() gives the Mac's */
    async calendars() { return stored().map((l) => ({ id: l.id, name: l.name, source: l.host })) },
    /** every link's events between two times; a link that can't be read gives none, never an error */
    async events(fromMs: number, toMs: number, unavailable?: string[], hidden: string[] = []): Promise<RawEvent[]> {
      const all = await Promise.all(stored().filter(l => !hidden.includes(l.id)).map(async (l) => {
        try {
          const f = await feed(l, unavailable)
          return f ? f.events(fromMs, toMs) : []
        } catch { unavailable?.push(l.name); return [] }
      }))
      return all.flat()
    },
  }
}
export type CalendarLinks = ReturnType<typeof createCalendarLinks>
