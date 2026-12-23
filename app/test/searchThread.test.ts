import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Worker } from 'node:worker_threads'
import { afterEach, expect, it } from 'vitest'
import { matchSearchPeople } from '../src/shared/searchPeople'
import { Store, openStore } from '../src/main/store'
import { paletteSearch, searchThread } from '../src/main/searchThread'

const dirs: string[] = []
afterEach(() => { dirs.splice(0).forEach(d => rmSync(d, { recursive: true, force: true })) })

it('the thread reads the library through a second connection that cannot write', () => {
  const dir = mkdtempSync(join(tmpdir(), 'y591-')); dirs.push(dir)
  const app = openStore(join(dir, 'yogurt.db'))
  const m = app.createMeeting({ title: 'Settings review', startedAt: 1, endedAt: 2, eventId: null, app: null, state: 'done', attendees: [] })
  const reader = new Store(join(dir, 'yogurt.db'), { readOnly: true })
  expect(paletteSearch(reader, 'setting', undefined, [], {})).toMatchObject([{ meetingId: m.id, title: 'Settings review' }])
  expect(() => reader.createFolder('Nope')).toThrow()
  reader.close(); app.close()
})

it('answers each search by its own id, and a stopped thread fails what waited and is started again', async () => {
  const threads: Array<EventEmitter & { posted: Array<{ id: number; q: string }> }> = []
  const spawn = () => {
    const t = Object.assign(new EventEmitter(), { posted: [] as Array<{ id: number; q: string }>, unref() {}, postMessage(m: { id: number; q: string }) { t.posted.push(m) } })
    threads.push(t); return t as unknown as Worker
  }
  const search = searchThread('unused.db', spawn)
  const a = search('a', undefined, [], {}), b = search('b', undefined, [], {})
  const [first, second] = threads[0].posted
  threads[0].emit('message', { id: second.id, results: [{ meetingId: 'B' }] })
  threads[0].emit('message', { id: first.id, error: 'no such table' })
  await expect(b).resolves.toEqual([{ meetingId: 'B' }])
  await expect(a).rejects.toThrow('no such table')
  const c = search('c', undefined, [], {})
  threads[0].emit('exit', 1)
  await expect(c).rejects.toThrow()
  void search('d', undefined, [], {}).catch(() => {})
  expect(threads).toHaveLength(2)
})

it('builds a pattern only for people whose name or email can be in what was typed, and still finds them', () => {
  const people = Array.from({ length: 2000 }, (_, i) => ({ name: `Person${i} Surname${i}`, email: `person${i}@example${i}.test` }))
  const started = performance.now()
  for (const q of ['s', 'se', 'set', 'sett', 'setti', 'settin', 'setting']) expect(matchSearchPeople(q, people).matches).toEqual([])
  // building every pattern again takes about 6 s here (76 ms now); a busy CI runner took 203 ms, so the line sits far from both
  expect(performance.now() - started).toBeLessThan(2000)
  expect(matchSearchPeople('notes PERSON12 surname12', people).matches.map(m => m.person.email)).toEqual(['person12@example12.test'])
  // a query that is not all ASCII builds every pattern, as before: Unicode case folding still matches (ſ is s)
  expect(matchSearchPeople('with ſurname7 person7@EXAMPLE7.test', people.slice(0, 20)).matches.map(m => m.person.email)).toEqual(['person7@example7.test'])
})
