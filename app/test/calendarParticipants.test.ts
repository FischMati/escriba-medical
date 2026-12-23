import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { parseEvents } from '../src/main/calendar'
import { nextTrayEvent, trayItems, trayTitle } from '../src/main/trayMenu'

it.skipIf(process.platform !== 'darwin')('keeps an unanswered organizer-only invitation ahead of a future call, including a solo block', () => {
  // Execute the native extraction with synthetic participants; never create an EventKit store.
  const source = readFileSync(join(import.meta.dirname, '../native/yogurt-mac/main.swift'), 'utf8')
  const start = source.indexOf('    // the person using this Mac')
  const end = source.indexOf('    return o', start)
  const filter = source.slice(source.indexOf('case "events":')).match(/\.filter (\{[^\n]+\})/)![1]
  expect(start).toBeGreaterThan(0)
  expect(end).toBeGreaterThan(start)
  const dir = mkdtempSync(join(tmpdir(), 'calendar-participants-'))
  try {
    const fixture = join(dir, 'main.swift')
    writeFileSync(fixture, `import Foundation
enum Status { case pending, accepted, declined, canceled }
struct Participant { let name: String?; let url: URL; let isCurrentUser: Bool; let participantStatus: Status }
struct Event { let attendees: [Participant]?; let organizer: Participant?; var isAllDay = false; var status = Status.accepted }
let calendar = [Event(attendees: nil, organizer: nil), Event(attendees: nil, organizer: nil, isAllDay: true),
                Event(attendees: nil, organizer: nil, isAllDay: true, status: .canceled)]
for include in [false, true] {
  let args = ["events", "from", "to"] + (include ? ["--include-all-day"] : [])
  let visible = calendar.filter ${filter}
  assert(visible.count == (include ? 2 : 1))
}
let me = Participant(name: "Self", url: URL(string: "mailto:self@example.test")!, isCurrentUser: true, participantStatus: .pending)
let host = Participant(name: "Host", url: URL(string: "mailto:host@example.test")!, isCurrentUser: false, participantStatus: .accepted)
let declined = Participant(name: "Self", url: me.url, isCurrentUser: true, participantStatus: .declined)
let duplicate = Participant(name: "Host", url: URL(string: "mailto:HOST@example.test")!, isCurrentUser: false, participantStatus: .accepted)
let events = [Event(attendees: [me], organizer: me), Event(attendees: [me], organizer: host),
              Event(attendees: [me, duplicate], organizer: host), Event(attendees: [declined], organizer: host),
              Event(attendees: nil, organizer: me), Event(attendees: nil, organizer: nil)]
let rows = events.map { e -> [String: Any] in
    var o: [String: Any] = [:]
${source.slice(start, end)}
    return o
}
print(String(data: try! JSONSerialization.data(withJSONObject: rows), encoding: .utf8)!)
`)
    const rows = JSON.parse(execFileSync('swift', ['-module-cache-path', join(dir, 'cache'), fixture], { encoding: 'utf8', timeout: 60_000 }))
    expect(rows[0]).toMatchObject({ me: 'self@example.test', attendees: [] })
    expect(rows[1]).toEqual({ me: 'self@example.test', attendees: [{ name: 'Host', email: 'host@example.test' }] })
    expect(rows[2].attendees).toHaveLength(1)
    expect(rows[3].declined).toBe(true)
    expect(rows[4].attendees).toEqual([])
    expect(rows[5].attendees).toEqual([])
    const now = Date.parse('2026-12-11T20:52:00Z')
    const events = parseEvents(rows.slice(0, 2).map((row: object, i: number) => ({ ...row, id: String(i),
      title: i ? 'Weekly sync' : 'Lunch block', start: '2026-12-11T20:00:00Z', end: '2026-12-11T21:00:00Z' })))
    const future = { ...events[1], id: 'future', title: 'Planning', start: now + 3 * 86_400_000, end: now + 3 * 86_400_000 + 60_000 }
    expect(nextTrayEvent([...events, future], now)).toBe(events[1])
    expect(trayTitle(null, events[1], now)).toBe('Weekly sync · 8m left')
    expect(trayItems(null, events, [], now).find(i => i.id === 'next')?.label).toContain('Lunch block · 8m left')
    expect(nextTrayEvent([events[0]], now)).toBe(events[0])
  } finally { rmSync(dir, { recursive: true, force: true }) }
}, 65_000)
