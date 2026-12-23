import ICAL from 'ical.js'
import { matchesEvent, parseEvents } from '../src/main/calendar'
import { describe, expect, it, vi } from 'vitest'
import { icsEvents, icsFeed, icsName } from '../src/main/calendarLink/ics'
import { bigCalendar } from './helpers/bigCalendar'

// A made-up feed in the shape Google's "Secret address in iCal format" gives: its own time zone, attendees, a Meet link
const feed = (events: string) => `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Google Inc//Google Calendar 70.9054//EN
X-WR-CALNAME:alex@example.com
BEGIN:VTIMEZONE
TZID:America/Los_Angeles
BEGIN:STANDARD
DTSTART:19701101T020000
RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU
TZOFFSETFROM:-0700
TZOFFSETTO:-0800
END:STANDARD
BEGIN:DAYLIGHT
DTSTART:19700308T020000
RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU
TZOFFSETFROM:-0800
TZOFFSETTO:-0700
END:DAYLIGHT
END:VTIMEZONE
${events}
END:VCALENDAR
`
const sync = `BEGIN:VEVENT
UID:sync-1@example.com
SUMMARY:Weekly sync
DTSTART;TZID=America/Los_Angeles:20261102T100000
DTEND;TZID=America/Los_Angeles:20261102T103000
RRULE:FREQ=WEEKLY;BYDAY=MO
EXDATE;TZID=America/Los_Angeles:20261109T100000
ORGANIZER;CN=Dana Smith:mailto:dana@example.com
ATTENDEE;CN=Dana Smith;PARTSTAT=ACCEPTED:mailto:dana@example.com
ATTENDEE;CN=Alex Morgan;PARTSTAT=ACCEPTED:mailto:alex@example.com
ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:bo@example.com
DESCRIPTION:Join: https://meet.google.com/abc-defg-hij
END:VEVENT
BEGIN:VEVENT
UID:sync-1@example.com
RECURRENCE-ID;TZID=America/Los_Angeles:20261116T100000
SUMMARY:Weekly sync (moved)
DTSTART;TZID=America/Los_Angeles:20261116T140000
DTEND;TZID=America/Los_Angeles:20261116T143000
ATTENDEE;CN=Dana Smith:mailto:dana@example.com
END:VEVENT
BEGIN:VEVENT
UID:lunch@example.com
SUMMARY:Lunch
DTSTART:20261117T200000Z
DTEND:20261117T210000Z
LOCATION:Cafe
END:VEVENT
BEGIN:VEVENT
UID:off@example.com
SUMMARY:Day off
DTSTART;VALUE=DATE:20261118
DTEND;VALUE=DATE:20261119
END:VEVENT
BEGIN:VEVENT
UID:gone@example.com
SUMMARY:Cancelled review
STATUS:CANCELLED
DTSTART:20261117T180000Z
DTEND:20261117T183000Z
END:VEVENT`

const at = (iso: string) => Date.parse(iso)
const link = { id: 'link-1', name: 'Work' }

it('identifies an organizer-only event even when a calendar link does not identify its owner', () => {
  const text = (guest: string) => `BEGIN:VCALENDAR
VERSION:2.0
X-WR-CALNAME:Work
BEGIN:VEVENT
UID:focus
DTSTART:20261118T100000Z
DTEND:20261118T103000Z
ORGANIZER:mailto:self@example.test
ATTENDEE:mailto:self@example.test
${guest}
END:VEVENT
END:VCALENDAR`
  const events = (guest: string) => parseEvents(icsEvents(text(guest), at('2026-11-18T00:00:00Z'), at('2026-11-19T00:00:00Z'), link))
  expect(events('')[0]).toMatchObject({ solo: true })
  expect(events('ATTENDEE:mailto:guest@example.test')[0].solo).toBeUndefined()
})

describe('a calendar link: events from an iCal feed, in the shape the Mac helper gives', () => {
  it('names the calendar after the feed, and knows the address it belongs to', () => {
    expect(icsName(feed(sync))).toEqual({ name: 'alex@example.com', me: 'alex@example.com' })
  })

  it('expands a weekly meeting in its own time zone, skips an excluded week, and uses a moved one', () => {
    const got = icsEvents(feed(sync), at('2026-11-02T00:00:00Z'), at('2026-11-24T00:00:00Z'), link)
    const syncs = got.filter((e) => e.externalId === 'sync-1@example.com')
    // Nov 2 and 23 at 10:00 PST (18:00Z); Nov 9 excluded; Nov 16 moved to 14:00 PST (22:00Z) with its own title
    expect(syncs.map((e) => [e.title, e.start])).toEqual([
      ['Weekly sync', '2026-11-02T18:00:00.000Z'],
      ['Weekly sync (moved)', '2026-11-16T22:00:00.000Z'],
      ['Weekly sync', '2026-11-23T18:00:00.000Z'],
    ])
    // every occurrence has its own id, so the agenda and meeting links can tell them apart
    expect(new Set(syncs.map((e) => e.id)).size).toBe(3)
  })

  // As the Mac helper, so a note keeps its event when it moves
  it('a moved occurrence keeps the id of its place in the series, and its old one; a one-off event names its uid', () => {
    const got = icsEvents(feed(sync), at('2026-11-02T00:00:00Z'), at('2026-11-24T00:00:00Z'), link)
    const moved = got.find((e) => e.title === 'Weekly sync (moved)')!
    expect(moved).toMatchObject({ id: 'sync-1@example.com|2026-11-16T18:00:00.000Z', aliases: ['sync-1@example.com|2026-11-16T22:00:00.000Z'], start: '2026-11-16T22:00:00.000Z' })
    expect(got.filter((e) => e.externalId === 'sync-1@example.com').some((e) => e.item)).toBe(false)
    expect(got.find((e) => e.title === 'Lunch')).toMatchObject({ id: 'lunch@example.com|2026-11-17T20:00:00.000Z', item: 'lunch@example.com' })
    const [event] = parseEvents([moved])
    expect(matchesEvent(event, 'sync-1@example.com|2026-11-16T22:00:00.000Z')).toBe(true)
    expect(matchesEvent(event, 'sync-1@example.com|2026-11-23T18:00:00.000Z')).toBe(false)
    // a moved occurrence whose series isn't in the feed is still an occurrence, never any time of its uid
    const lone = icsEvents(feed('BEGIN:VEVENT\nUID:lone@example.com\nRECURRENCE-ID:20261116T170000Z\nSUMMARY:Moved\nDTSTART:20261116T190000Z\nDTEND:20261116T193000Z\nEND:VEVENT'), at('2026-11-16T00:00:00Z'), at('2026-11-17T00:00:00Z'), link)
    expect(lone).toMatchObject([{ id: 'lone@example.com|2026-11-16T17:00:00.000Z' }])
    expect(lone[0].item).toBeUndefined()
  })

  it('gives attendees by name and email (an address alone stands for the name), the call link, and the calendar', () => {
    const [first] = icsEvents(feed(sync), at('2026-11-02T00:00:00Z'), at('2026-11-03T00:00:00Z'), link)
    expect(first).toMatchObject({
      title: 'Weekly sync', end: '2026-11-02T18:30:00.000Z', calendarId: 'link-1', calendar: 'Work', calendarSource: 'Calendar link',
      notes: 'Join: https://meet.google.com/abc-defg-hij', me: 'alex@example.com',
    })
    // the person the feed belongs to is left out, as the Mac helper does
    expect(first.attendees).toEqual([{ name: 'Dana Smith', email: 'dana@example.com' }, { name: 'bo@example.com', email: 'bo@example.com' }])
  })

  it('leaves out all-day events and cancelled ones, and keeps one-off events in range', () => {
    const got = icsEvents(feed(sync), at('2026-11-17T00:00:00Z'), at('2026-11-19T00:00:00Z'), link)
    expect(got.map((e) => e.title)).toEqual(['Lunch'])
    expect(got[0]).toMatchObject({ start: '2026-11-17T20:00:00.000Z', location: 'Cafe' })
  })

  it('a feed that is not a calendar is an error, not an empty week', () => {
    expect(() => icsEvents('<html>Sign in</html>', 0, 1, link)).toThrow()
  })

  // #79: a work calendar with years of recurring meetings froze the app, every read walking each series from its start
  const years = `BEGIN:VEVENT
UID:standup@example.com
SUMMARY:Standup
DTSTART:20190107T170000Z
DTEND:20190107T171500Z
RRULE:FREQ=DAILY
END:VEVENT
BEGIN:VEVENT
UID:standup@example.com
RECURRENCE-ID:20261116T170000Z
SUMMARY:Standup (moved)
DTSTART:20261117T190000Z
DTEND:20261117T191500Z
END:VEVENT`
  it('a series that has run for years: occurrences long before the window are not worked out one by one, and one moved into it still shows', () => {
    const details = vi.spyOn(ICAL.Event.prototype, 'getOccurrenceDetails')
    const got = icsEvents(feed(years), at('2026-11-17T00:00:00Z'), at('2026-11-18T00:00:00Z'), link)
    expect(got.map((e) => [e.title, e.start])).toEqual([['Standup', '2026-11-17T17:00:00.000Z'], ['Standup (moved)', '2026-11-17T19:00:00.000Z']])
    // the window and a week either side (kept for the next reads): about 15 of a daily series, not all ~2,900 since 2019
    expect(details.mock.calls.length).toBeLessThan(20)
    details.mockRestore()
  })
  it('an occurrence moved into the window from a date long after it still shows', () => {
    const weekly = `BEGIN:VEVENT
UID:sync@example.com
SUMMARY:Sync
DTSTART:20261102T150000Z
DTEND:20261102T153000Z
RRULE:FREQ=WEEKLY
END:VEVENT
BEGIN:VEVENT
UID:sync@example.com
RECURRENCE-ID:20261214T150000Z
SUMMARY:Moved up
DTSTART:20261120T180000Z
DTEND:20261120T183000Z
END:VEVENT`
    const got = icsEvents(feed(weekly), at('2026-11-20T00:00:00Z'), at('2026-11-21T00:00:00Z'), link)
    expect(got.map((e) => e.title)).toEqual(['Moved up'])
  })
  it('building a feed of many events does not look through the whole feed once per event (thousands of events took seconds)', () => {
    const many = Array.from({ length: 50 }, (_, i) => `BEGIN:VEVENT\nUID:one-${i}@example.com\nSUMMARY:One ${i}\nDTSTART:20190101T1000${String(i).padStart(2, '0')}Z\nDTEND:20190101T1100${String(i).padStart(2, '0')}Z\nEND:VEVENT`).join('\n')
    const scans = vi.spyOn(ICAL.Component.prototype, 'getAllSubcomponents')
    icsFeed(feed(`${years}\n${many}`), link)
    expect(scans.mock.calls.length).toBeLessThan(10)
    scans.mockRestore()
  })
  it('a feed is parsed once, however many windows are read from it', () => {
    const parse = vi.spyOn(ICAL, 'parse')
    const f = icsFeed(feed(years), link)
    for (let d = 15; d <= 19; d++) f.events(at(`2026-11-${d}T00:00:00Z`), at(`2026-11-${d + 1}T00:00:00Z`))
    expect(f.events(at('2026-11-17T00:00:00Z'), at('2026-11-18T00:00:00Z')).map((e) => e.title)).toEqual(['Standup', 'Standup (moved)'])
    expect(parse).toHaveBeenCalledTimes(1)
    parse.mockRestore()
  })

  // #146: a work calendar with years of history: thousands of meetings, hundreds of series, long invites
  describe('a feed with years of history', () => {
    const text = bigCalendar()
    const day = [at('2026-11-23T00:00:00Z'), at('2026-11-24T00:00:00Z')] as const
    /** every occurrence of every series walked from its start: slow, but plainly right */
    function reference(text: string, fromMs: number, toMs: number) {
      const root = new ICAL.Component(ICAL.parse(text))
      for (const tz of root.getAllSubcomponents('vtimezone')) ICAL.TimezoneService.register(tz)
      const vevents = root.getAllSubcomponents('vevent')
      const moved = new Map<unknown, ICAL.Component[]>()
      for (const v of vevents) if (v.hasProperty('recurrence-id')) moved.set(v.getFirstPropertyValue('uid'), [...moved.get(v.getFirstPropertyValue('uid')) ?? [], v])
      const out: string[] = []
      for (const v of vevents) {
        if (v.hasProperty('recurrence-id')) continue
        const ev = new ICAL.Event(v, { exceptions: moved.get(v.getFirstPropertyValue('uid')) ?? [] })
        const it = ev.iterator()
        for (let next = it.next(); next; next = it.next()) {
          const d = ev.getOccurrenceDetails(next)
          const s = d.startDate.toJSDate().getTime(), e = d.endDate.toJSDate().getTime()
          if (s >= toMs + 30 * 86_400_000) break
          // an occurrence is named by its place in the series, moved or not
          if (s < toMs && e > fromMs) out.push(`${ev.uid}|${d.recurrenceId.toJSDate().toISOString()}`)
        }
      }
      return out.sort()
    }

    it('is tens of megabytes, as the reporter\'s was', () => {
      expect(text.length).toBeGreaterThan(15 * 2 ** 20)
    })
    it('gives the same meetings as walking every series from its start, today and years back', () => {
      // fewer of them, so walking every series the slow way stays quick
      const small = bigCalendar({ oneOffs: 600, series: 200 })
      const f = icsFeed(small, link)
      for (const [from, to] of [[at('2026-11-16T00:00:00Z'), at('2026-11-30T00:00:00Z')], [at('2021-03-01T00:00:00Z'), at('2021-03-15T00:00:00Z')]] as const) {
        const got = f.events(from, to).map((e) => e.id).sort()
        expect(got.length).toBeGreaterThan(5)
        expect(got).toEqual(reference(small, from, to))
      }
    }, 30_000)
    it('series running for years are not walked occurrence by occurrence to reach today', () => {
      const steps = vi.spyOn(ICAL.RecurExpansion.prototype, 'next')
      icsFeed(text, link).events(...day)
      // ~600 series and a few weeks of each; walking each from its start is hundreds of thousands
      expect(steps.mock.calls.length).toBeLessThan(20_000)
      steps.mockRestore()
    })
  })

  it('a daily meeting that has run for more than ten years still shows today', () => {
    const old = `BEGIN:VEVENT
UID:daily@example.com
SUMMARY:Daily check-in
DTSTART:20120102T090000Z
DTEND:20120102T091500Z
RRULE:FREQ=DAILY
END:VEVENT`
    expect(icsEvents(feed(old), at('2026-11-23T00:00:00Z'), at('2026-11-24T00:00:00Z'), link).map((e) => [e.title, e.start]))
      .toEqual([['Daily check-in', '2026-11-23T09:00:00.000Z']])
  })
})

it('marks a decline only when the feed identifies the attendee as its owner', () => {
  const text = (owner: string, respondent: string) => `BEGIN:VCALENDAR
VERSION:2.0
X-WR-CALNAME:${owner}
BEGIN:VEVENT
UID:meeting
DTSTART:20261118T100000Z
DTEND:20261118T103000Z
SUMMARY:Weekly sync
ATTENDEE;PARTSTAT=DECLINED:mailto:${respondent}
END:VEVENT
END:VCALENDAR`
  for (const [owner, attendee, declined] of [
    ['owner@example.com', 'owner@example.com', true],
    ['owner@example.com', 'guest@example.com', false],
    ['Shared calendar', 'guest@example.com', false],
  ] as const) {
    const raw = icsEvents(text(owner, attendee), at('2026-11-18T00:00:00Z'), at('2026-11-19T00:00:00Z'), link)
    expect(parseEvents(raw)[0].declined === true).toBe(declined)
  }
})

it('keeps a free private conference-only invitation with an unanswered guest eligible', async () => {
  const { preCallEligible } = await import('../src/main/preCall')
  const text = `BEGIN:VCALENDAR
VERSION:2.0
X-WR-CALNAME:self@example.test
BEGIN:VEVENT
UID:conference-only
DTSTART:20261201T180000Z
DTEND:20261201T181000Z
ORGANIZER:mailto:self@example.test
ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:guest@example.test
CLASS:PRIVATE
TRANSP:TRANSPARENT
URL:https://docs.example.test/agenda
X-GOOGLE-CONFERENCE:https://meet.google.com/abc-defg-hij
DESCRIPTION:Safe fixture
END:VEVENT
END:VCALENDAR`
  const [event] = parseEvents(icsEvents(text, at('2026-12-01T00:00:00Z'), at('2026-12-02T00:00:00Z'), link))
  expect(event).toMatchObject({ url: 'https://meet.google.com/abc-defg-hij', ownEmail: 'self@example.test', attendees: [{ name: 'guest@example.test', email: 'guest@example.test' }] })
  expect(preCallEligible(event)).toBe(true)
})

it('opts into all-day events without leaking cached entries to call detection, using exclusive local-date ends', () => {
  const f = icsFeed(`BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:holiday
SUMMARY:Holiday
DTSTART;VALUE=DATE:20261211
DTEND;VALUE=DATE:20261213
END:VEVENT
BEGIN:VEVENT
UID:cancelled
STATUS:CANCELLED
DTSTART;VALUE=DATE:20261211
DTEND;VALUE=DATE:20261212
END:VEVENT
END:VCALENDAR`, link)
  const from = new Date(2026, 11, 11).getTime(), to = new Date(2026, 11, 12).getTime()
  expect(f.events(from, to)).toEqual([])
  const rows = f.events(from, to, true)
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ title: 'Holiday', allDay: true, start: new Date(from).toISOString(), end: new Date(2026, 11, 13).toISOString() })
  expect(f.events(from, to)).toEqual([])
  expect(f.events(new Date(2026, 11, 13).getTime(), new Date(2026, 11, 14).getTime(), true)).toEqual([])
})
