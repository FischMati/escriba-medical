import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { openStore } from '../src/main/store'
import { attendeeMembership, groupPeople } from '../src/shared/people'
import { peopleChipSummary } from '../src/renderer/src/components/People'

// The reported note, with made-up people: the invite gave one guest's address with no name, the call gave the name.
const invite = [
  { name: 'mcostadesouza@q-r.example', email: 'mcostadesouza@q-r.example' },
  { name: 'Owner Example', email: 'owner@studio.example' },
  { name: 'Pat Reyes', email: 'preyes@q-r.example' },
]
const heard = { name: 'Marina Costa de Souza', email: null }
const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })))
const file = () => { const dir = mkdtempSync(join(tmpdir(), 'yogurt-people-')); dirs.push(dir); return join(dir, 'yogurt.db') }
const linked = (s: ReturnType<typeof openStore>) => s.createMeeting({ title: 'Intro', startedAt: 1, endedAt: 2, eventId: 'fixture-event', ownEmail: 'owner@studio.example', app: null, attendees: invite, state: 'done' })

it('a name heard in the call becomes the invitee it matches: one row, the name, the address', () => {
  const s = openStore(file())
  try {
    const m = linked(s)
    s.updateMeeting(m.id, { attendees: [...s.meeting(m.id)!.attendees, heard] })
    const attendees = s.meeting(m.id)!.attendees
    expect(attendees).toEqual([{ name: 'Marina Costa de Souza', email: 'mcostadesouza@q-r.example' }, invite[1], invite[2]])
    expect(peopleChipSummary(attendees, 'Owner Example').label).toBe('Marina, Pat')
    expect(groupPeople(attendees.map(p => ({ p }))).map(g => g.label)).toEqual(['Q-R', 'Studio'])
    // the name is learned for that address, so other notes with the bare address show it too
    const other = s.createMeeting({ title: 'Later', startedAt: 3, endedAt: 4, eventId: null, app: null, attendees: [invite[0]], state: 'done' })
    expect(s.meeting(other.id)!.attendees).toEqual([{ name: 'Marina Costa de Souza', email: 'mcostadesouza@q-r.example' }])
  } finally { s.close() }
})

it('a note already saved with the person twice is one row on the next open, without a people-changed notice', () => {
  const path = file()
  let s = openStore(path)
  const m = linked(s)
  // saved before the fix: the merge did not happen, so the name sits beside the bare address
  s.db.prepare('UPDATE meetings SET attendees = ? WHERE id = ?').run(JSON.stringify([...invite, heard]), m.id)
  const twice = attendeeMembership([...invite, heard])
  s.setNotes(m.id, { enhanced: 'Summary' })
  s.setWrittenWith(m.id, twice)
  s.setDismissedAttendees(m.id, twice)
  s.close()
  s = openStore(path)
  try {
    const attendees = s.meeting(m.id)!.attendees
    expect(attendees).toEqual([{ name: 'Marina Costa de Souza', email: 'mcostadesouza@q-r.example' }, invite[1], invite[2]])
    expect(s.writtenWith(m.id)).toBe(attendeeMembership(attendees))
    expect(s.attendeeNoticeDismissed(m.id, attendeeMembership(attendees))).toBe(true)
  } finally { s.close() }
})

it('leaves both rows when the match is not sure, or the address is the owner\'s', () => {
  const s = openStore(file())
  try {
    const m = linked(s)
    s.updateMeeting(m.id, { attendees: [...invite, heard, { name: 'Mateo Costa de Souza', email: null }] })
    expect(s.meeting(m.id)!.attendees.map(p => p.email ?? p.name)).toEqual([...invite.map(p => p.email), 'Marina Costa de Souza', 'Mateo Costa de Souza'])
    // Olive Owner would be oowner@, but that address is the person's own
    const own = [{ name: 'oowner@studio.example', email: 'oowner@studio.example' }, { name: 'Olive Owner', email: null }]
    const mine = s.createMeeting({ title: 'Mine', startedAt: 1, endedAt: 2, eventId: 'own-event', ownEmail: own[0].email, app: null, attendees: [], state: 'done' })
    s.updateMeeting(mine.id, { attendees: own })
    expect(s.meeting(mine.id)!.attendees.map(p => p.email ?? p.name)).toEqual([own[0].email, 'Olive Owner'])
  } finally { s.close() }
})
