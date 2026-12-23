import { app, ipcMain } from 'electron'
import { SEARCH_FILTER_LIMIT, SEARCH_PAGE_SIZE } from '../shared/searchQuery'
import type { MeetingSearch } from '../shared/types'
import { language as uiLanguage } from '../shared/i18n'
import { isId } from './ipcArgs'
import { isFake } from './paths'
import type { Store } from './store'
import { searchPeopleIndex } from './people'
import { paletteSearch, resultCards, validPeople, type searchThread } from './searchThread'

const searchLocale = () => ({ locale: app.getLocale(), language: uiLanguage() })
function validRequest(store: Store, value: unknown): value is MeetingSearch {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const r = value as Record<string, unknown>
  const date = r.date as MeetingSearch['date']
  const choices = (value: unknown, valid: (v: unknown) => boolean) => value === undefined || Array.isArray(value) && value.length <= SEARCH_FILTER_LIMIT && value.every(valid)
  return typeof r.text === 'string' && r.text.length <= 200 && r.folder === undefined && r.company === undefined
    && choices(r.folders, isId)
    && choices(r.companies, c => typeof c === 'string' && c.length <= 253 && /^[^\s@]+\.[^\s@]+$/.test(c))
    && (r.field === undefined || ['title', 'mine', 'summary', 'transcript'].some(f => f === r.field))
    && (r.newest === undefined || typeof r.newest === 'boolean')
    && (r.offset === undefined || typeof r.offset === 'number' && Number.isSafeInteger(r.offset) && r.offset >= 0)
    && (date === undefined || !!date && Number.isSafeInteger(date.start) && Number.isSafeInteger(date.end) && date.start < date.end)
    && validPeople(store, r.people)
}

/** thread: where ⌘K's search runs (index.ts); without one (tests), here */
export function hookSearch(store: Store, thread?: ReturnType<typeof searchThread>) {
  ipcMain.handle('search:people', () => store.searchPeople())
  ipcMain.handle('search:companies', () => searchPeopleIndex(store.db).companies)
  ipcMain.handle('search:people-with-counts', () =>
    Array.from(searchPeopleIndex(store.db).meetingCounts, ([person, count]) => ({ ...person, count })))
  ipcMain.handle('search:query', async (_e, q: unknown, folder: unknown, people: unknown) => {
    if (typeof q !== 'string' || folder !== undefined && !isId(folder)) return []
    const query = q.slice(0, 200)
    if (isFake() && process.env.YOGURT_FAKE_SEARCH_SLOW === '1' && query.trim().length <= 4) await new Promise(r => setTimeout(r, 1000))
    return thread ? thread(query, folder, people, searchLocale()) : paletteSearch(store, query, folder, people, searchLocale())
  })
  ipcMain.handle('search:page', (_e, request: unknown) => {
    if (!validRequest(store, request)) return { results: [], total: 0 }
    const { text, folders, people, date, companies, field, newest, offset } = request
    const { hits, total } = store.searchPage(text, SEARCH_PAGE_SIZE, undefined, { ...searchLocale(), people, date, folders, companies, field, newest, offset }, true)
    return { results: resultCards(store, undefined, hits), total }
  })
}
