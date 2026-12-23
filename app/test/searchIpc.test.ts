import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { openStore, type Store } from '../src/main/store'
import { hookSearch } from '../src/main/searchIpc'
import * as peopleStore from '../src/main/people'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
vi.mock('electron', () => ({ default: {}, app: { getLocale: () => 'en-US' },
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler) },
}))
const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args)
let store: Store
const person = { name: 'Sample Participant', email: 'participant@example.test' }
const make = (startedAt: number) => store.createMeeting({ title: `Sample meeting ${startedAt}`, startedAt, endedAt: startedAt + 1,
  eventId: null, app: null, state: 'done', attendees: [person] })
beforeEach(() => { store = openStore(':memory:'); hookSearch(store) })
afterEach(() => { store.close(); vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.useRealTimers() })

it('returns three recent cards without scanning attendees, with folder scope and trash respected', async () => {
  const folder = store.createFolder('Sample folder', { color: 'teal', icon: 'folder' })
  const meetings = Array.from({ length: 6 }, (_, i) => make(i))
  store.trashMeeting(meetings[5].id)
  store.addToFolder(folder.id, meetings[0].id)
  store.setNotes(meetings[0].id, { mine: 'Sample preview' })
  const people = vi.spyOn(peopleStore, 'searchPeopleIndex')
  const search = vi.spyOn(store, 'search')
  for (const q of ['', '   ']) {
    expect(await call('search:query', q, undefined, [])).toMatchObject([4, 3, 2].map(i => ({ meetingId: meetings[i].id, parts: [] })))
  }
  expect(await call('search:query', '', folder.id)).toEqual([expect.objectContaining({ meetingId: meetings[0].id,
    attendees: [person], preview: 'Sample preview', folder: expect.objectContaining({ id: folder.id, color: 'teal' }), parts: [] })])
  expect(await call('search:query', '', 'missing')).toEqual([])
  expect(people).not.toHaveBeenCalled()
  expect(search).not.toHaveBeenCalled()
})

it('keeps typed and explicit person searches and validates untrusted filters', async () => {
  const meeting = make(1)
  expect(await call('search:people')).toEqual([person])
  for (const [q, filters] of [['Sample Participant', undefined], ['', [person]], ['Sample', []]] as const) {
    expect(await call('search:query', q, undefined, filters)).toMatchObject([{ meetingId: meeting.id }])
  }
  const people = vi.spyOn(peopleStore, 'searchPeopleIndex')
  for (const filters of [null, {}, [null], [{ name: 12, email: null }], [{ name: 'Sample', email: 12 }], Array(21).fill(person)]) {
    expect(await call('search:query', '', undefined, filters)).toEqual([])
  }
  expect(await call('search:query', null)).toEqual([])
  expect(people).not.toHaveBeenCalled()
  expect(await call('search:query', '', undefined, [{ name: 'Unknown Participant', email: null }])).toEqual([])
})

it('keeps search counts and merged identities separate from recent attendee records', async () => {
  const bare = { ...person, email: null }
  const peer = { name: 'River Finch', email: null }
  const add = (startedAt: number, attendees: { name: string; email: string | null }[]) =>
    store.createMeeting({ title: 'Paper review', startedAt, endedAt: startedAt + 1, eventId: null, app: null, state: 'done', attendees })
  add(1, [person, bare])
  add(2, [bare, peer])
  const archived = add(3, [person])
  store.trashMeeting(archived.id)
  expect(call('search:people-with-counts')).toEqual([{ ...person, count: 2 }, { ...peer, count: 1 }])
  expect(await call('search:query', '', undefined, [person])).toHaveLength(2)
  expect(call('search:people')).toEqual([bare, peer, person])
  store.restoreMeeting(archived.id)
  expect(call('search:people-with-counts')).toEqual([{ ...person, count: 3 }, { ...peer, count: 1 }])
})

it('preserves the fake slow-query switch for CI races and propagates read failures', async () => {
  vi.useFakeTimers()
  vi.stubEnv('YOGURT_FAKE', '1'); vi.stubEnv('YOGURT_FAKE_SEARCH_SLOW', '1')
  const settled = vi.fn()
  const request = (call('search:query', '') as Promise<unknown>).then(settled)
  await vi.advanceTimersByTimeAsync(999)
  expect(settled).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  await request
  expect(settled).toHaveBeenCalledWith([])
  vi.unstubAllEnvs()
  vi.spyOn(store, 'meetingCards').mockImplementation(() => { throw new Error('read failed') })
  await expect(call('search:query', '')).rejects.toThrow('read failed')
})

it('caps the palette at five while the full search counts every match and hydrates one page at a time', async () => {
  const ids = Array.from({ length: 57 }, (_, i) => make(i).id).reverse()
  const cards = vi.spyOn(store, 'meetingCards')
  for (const q of ['sample', 'with Sample Participant']) {
    expect(await call('search:query', q)).toMatchObject(ids.slice(0, 5).map(meetingId => ({ meetingId })))
    expect(cards.mock.lastCall?.[0].ids).toEqual(ids.slice(0, 5))
  }
  for (const text of ['sample', '']) {
    for (const offset of [0, 50, 100]) {
      const slice = ids.slice(offset, offset + 50)
      expect(call('search:page', { text, people: [person], offset })).toMatchObject({ total: ids.length, results: slice.map(meetingId => ({ meetingId })) })
      if (slice.length) expect(cards.mock.lastCall?.[0].ids).toEqual(slice)
    }
  }
})

it('uses title-word prefixes for short palette queries before the limit, then admits content at three characters', async () => {
  const title = make(1)
  store.updateMeeting(title.id, { title: 'Quarterly assessment' })
  const bodies = Array.from({ length: 7 }, (_, i) => make(i + 2))
  for (const meeting of bodies) store.setNotes(meeting.id, { mine: 'Assess the launch' })
  const transcript = make(10)
  store.addSegments([{ meetingId: transcript.id, track: 'them', startMs: 0, endMs: 1, text: 'Assess the launch', speaker: null }])
  const joining = make(11)
  store.updateMeeting(joining.id, { title: 'A review as planned' })
  for (const query of ['a', 'as', ' AS ']) {
    expect(await call('search:query', query)).toMatchObject([{ meetingId: title.id, confident: true, parts: [] }])
  }
  expect((await call('search:query', 'ass') as { meetingId: string }[]).map(hit => hit.meetingId))
    .toEqual([title.id, transcript.id, bodies[6].id, bodies[5].id, bodies[4].id])
  const folder = store.createFolder('Scoped')
  store.addToFolder(folder.id, transcript.id)
  expect(await call('search:query', 'as', folder.id)).toEqual([])
  expect(await call('search:query', 'ass', folder.id)).toMatchObject([{ meetingId: transcript.id }])
  expect(call('search:page', { text: 'as' })).toMatchObject({ total: 10 })
})

it('combines people, company, folder, date and field before ranking and names the matching passage', () => {
  const folder = store.createFolder('Fictional studio')
  const notes = make(20), summary = make(30), transcript = make(40), outside = make(50), hidden = make(45), trashed = make(42)
  const title = make(10)
  store.updateMeeting(title.id, { title: 'Cobalt handoff' })
  for (const m of [notes, summary, transcript, hidden, trashed, title]) store.addToFolder(folder.id, m.id)
  store.setNotes(notes.id, { mine: 'Inspect the **cobalt** sample' })
  store.setNotes(summary.id, { enhanced: 'Agreed on cobalt and 预算计划' })
  store.setNotes(trashed.id, { mine: 'Cobalt' })
  store.trashMeeting(trashed.id)
  for (const m of [transcript, outside, hidden]) store.addSegments([{ meetingId: m.id, text: 'Cobalt was discussed', hidden: m === hidden,
    track: 'them', startMs: 0, endMs: 100, speaker: null }])
  const request = { text: 'cobalt', people: [person], companies: ['example.test'], folders: [folder.id], date: { start: 10, end: 50 } }
  const page = (extra: Record<string, unknown>) => call('search:page', { ...request, ...extra })
  expect(page({})).toMatchObject({ total: 4, results: [title, transcript, summary, notes].map(m => ({ meetingId: m.id })) })
  expect(page({ newest: true })).toMatchObject({ results: [transcript, summary, notes, title].map(m => ({ meetingId: m.id })) })
  for (const [field, m] of [['title', title], ['mine', notes], ['summary', summary], ['transcript', transcript]] as const) {
    expect(page({ field })).toMatchObject({ total: 1, results: [{ meetingId: m.id, ...(field === 'title' ? {} : {
      snippetField: field, parts: expect.arrayContaining([{ text: expect.stringMatching(/cobalt/i), hit: true }]),
    }) }] })
  }
  expect(page({ text: '算计', field: 'summary' })).toMatchObject({ total: 1, results: [{ meetingId: summary.id, snippetField: 'summary' }] })
  expect(page({ text: '算计', field: 'mine' })).toEqual({ results: [], total: 0 })
  expect(page({ companies: ['other.test'] })).toEqual({ results: [], total: 0 })
  expect(page({ folders: undefined, date: { start: 50, end: 51 } })).toMatchObject({ total: 1, results: [{ meetingId: outside.id }] })
})

it('rejects malformed full-search input without widening a restricted search', () => {
  make(1)
  const read = vi.spyOn(store, 'searchPage')
  for (const value of [null, [], { text: 4 }, { text: 'x'.repeat(201) },
    ...[{ field: 'raw' }, { newest: 1 }, { companies: {} }, { folders: ['../other'] }, { companies: [null] }, { folders: 'folder' },
      { companies: ['bad@domain.test'] }, { folders: Array(21).fill('folder') }, { companies: Array(21).fill('example.test') },
      { company: 'example.test' }, { folder: 'legacy' }, { people: [false] },
      { people: [{ name: 'Absent', email: null }] }, { date: { start: 20, end: 20 } }, { date: null },
      { date: { start: NaN, end: 10 } }, { offset: -1 }, { offset: 2.5 }].map(filter => ({ text: '', ...filter }))]) {
    expect(call('search:page', value)).toEqual({ results: [], total: 0 })
  }
  expect(read).not.toHaveBeenCalled()
})


it.each(['', 'cobalt'])('requires all picked people, agrees with the palette and keeps company/folder unions for query "%s"', async text => {
  const a = { name: 'Avery Sample', email: 'avery@alpha.example' }
  const b = { name: 'Blair Sample', email: 'blair@beta.example' }
  const c = { name: 'Casey Sample', email: 'casey@gamma.example' }
  const first = store.createFolder('One'), second = store.createFolder('Two')
  const add = (at: number, attendees: typeof a[], folders: string[]) => {
    const m = make(at)
    store.updateMeeting(m.id, { title: 'Cobalt review', attendees })
    for (const folder of folders) store.addToFolder(folder, m.id)
    return m
  }
  const one = add(1, [a], [first.id]), two = add(2, [b], [second.id]), both = add(3, [a, b], [first.id, second.id])
  add(4, [c], [first.id]); add(5, [a], [])
  const trashed = add(6, [a, b], [second.id]); store.trashMeeting(trashed.id)
  const request = { text, people: [a, b], companies: ['alpha.example', 'beta.example'], folders: [first.id, second.id] }
  expect(call('search:page', request)).toMatchObject({ total: 1, results: [{ meetingId: both.id }] })
  expect(call('search:page', { ...request, companies: ['alpha.example'] })).toMatchObject({ total: 1, results: [{ meetingId: both.id }] })
  expect(call('search:page', { ...request, companies: ['gamma.example'] })).toEqual({ total: 0, results: [] })
  expect(call('search:page', { ...request, folders: ['missing'] })).toEqual({ total: 0, results: [] })
  expect(call('search:page', { text, people: [a, b] })).toEqual({ total: 1, results: await call('search:query', text, undefined, [a, b]) })
  expect(call('search:page', { ...request, people: [] })).toMatchObject({ total: 3, results: [both, two, one].map(m => ({ meetingId: m.id })) })
  expect(call('search:page', { ...request, people: [], companies: ['alpha.example'] })).toMatchObject({ total: 2, results: [both, one].map(m => ({ meetingId: m.id })) })
  // The empty-query fast path also unions folders without counting a meeting twice.
  expect(call('search:page', { text: '', folders: [first.id, second.id] })).toMatchObject({ total: 4 })
})

it('orders company domains by distinct live meetings, then alphabetically', () => {
  const a = { name: 'Avery', email: 'avery@alpha.example' }, b = { name: 'Blair', email: 'blair@beta.example' }
  const add = (at: number, attendees: { name: string; email: string | null }[]) => { const m = make(at); store.updateMeeting(m.id, { attendees }); return m }
  add(1, [a, { name: 'Alex', email: 'alex@alpha.example' }, b])
  add(2, [b]); add(3, [{ name: 'Avery', email: null }])
  add(4, [{ name: 'Cory', email: 'cory@gamma.example' }])
  const trashed = add(5, [{ name: 'Dee', email: 'dee@deleted.example' }]); store.trashMeeting(trashed.id)
  expect(call('search:companies')).toEqual([{ domain: 'alpha.example', count: 2 }, { domain: 'beta.example', count: 2 }, { domain: 'gamma.example', count: 1 }])
  store.restoreMeeting(trashed.id)
  expect(call('search:companies')).toEqual([{ domain: 'alpha.example', count: 2 }, { domain: 'beta.example', count: 2 }, { domain: 'deleted.example', count: 1 }, { domain: 'gamma.example', count: 1 }])
})
