import { join } from 'node:path'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import { searchPersonKey } from '../shared/searchPeople'
import { PALETTE_MEETINGS, SEARCH_FILTER_LIMIT, shortTitleQuery, type SearchOptions } from '../shared/searchQuery'
import type { Person, SearchResult } from '../shared/types'
import { Store, type SearchHit } from './store'
import { searchPeopleIndex } from './people'

export function validPeople(store: Store, people: unknown): people is Person[] | undefined {
  if (people === undefined) return true
  if (!Array.isArray(people) || people.length > SEARCH_FILTER_LIMIT || people.some(p =>
    !p || typeof p.name !== 'string' || !(p.email === null || typeof p.email === 'string'))) return false
  if (!people.length) return true
  const known = new Set([...searchPeopleIndex(store.db).meetingCounts.keys()].map(searchPersonKey))
  return people.every(p => known.has(searchPersonKey(p)))
}

export function resultCards(store: Store, folder?: string, hits?: SearchHit[]): SearchResult[] {
  if (hits && !hits.length) return []
  const cards = store.meetingCards({ limit: hits?.length ?? 3, folder, ids: hits?.map(h => h.meetingId) })
  const byId = new Map(cards.map(c => [c.id, c]))
  return (hits ?? cards.map(c => ({ meetingId: c.id, parts: [], confident: false, snippetField: undefined }))).flatMap(hit => {
    const card = byId.get(hit.meetingId)
    if (!card) return []
    return [{ meetingId: card.id, title: card.title, startedAt: card.startedAt, attendees: card.attendees,
      folder: card.folders?.find(f => f.id === folder) ?? card.folders?.[0],
      preview: card.preview, parts: hit.parts, confident: hit.confident, snippetField: hit.snippetField }]
  })
}

/** ⌘K's meetings: what was typed, in this folder, with these people (unchecked, from the window) */
export function paletteSearch(store: Store, q: string, folder: string | undefined, people: unknown, locale: SearchOptions): SearchResult[] {
  if (!validPeople(store, people)) return []
  const hits = shortTitleQuery(q) ? store.searchPage(q, PALETTE_MEETINGS, folder, { ...locale, people, field: 'title' }).hits
    : q.trim() || people?.length ? store.search(q, PALETTE_MEETINGS, folder, { ...locale, people }) : undefined
  return resultCards(store, folder, hits)
}

type Ask = { id: number; q: string; folder?: string; people: unknown; locale: SearchOptions }
type Answer = { id: number; results?: SearchResult[]; error?: string }

/**
 * ⌘K's search on a thread of its own, through a second connection that only reads. The app's main thread is the one
 * that hands every key press to the window, so a search there (tens to hundreds of ms in a large library) held typing up.
 */
export function searchThread(file: string, spawn = () => new Worker(join(__dirname, 'search.js'), { workerData: { search: file } })) {
  let worker: Worker | undefined, last = 0
  const waiting = new Map<number, { resolve(results: SearchResult[]): void; reject(e: Error): void }>()
  return (q: string, folder: string | undefined, people: unknown, locale: SearchOptions) => new Promise<SearchResult[]>((resolve, reject) => {
    if (!worker) {
      const w = worker = spawn()
      w.on('message', ({ id, results, error }: Answer) => {
        const asked = waiting.get(id)
        waiting.delete(id)
        if (results) asked?.resolve(results); else asked?.reject(new Error(error))
      })
      w.on('error', e => console.error('search thread failed', e))
      // what waited on a stopped thread fails (the window offers Try again); the next search starts another
      w.on('exit', () => { if (worker === w) worker = undefined; for (const asked of waiting.values()) asked.reject(new Error('search thread stopped')); waiting.clear() })
      w.unref()
    }
    waiting.set(++last, { resolve, reject })
    worker.postMessage({ id: last, q, folder, people, locale } satisfies Ask)
  })
}

if (!isMainThread && workerData?.search) {
  const store = new Store(workerData.search, { readOnly: true })
  parentPort!.on('message', ({ id, q, folder, people, locale }: Ask) => {
    try { parentPort!.postMessage({ id, results: paletteSearch(store, q, folder, people, locale) } satisfies Answer) }
    catch (e) { parentPort!.postMessage({ id, error: String(e) } satisfies Answer) }
  })
}
