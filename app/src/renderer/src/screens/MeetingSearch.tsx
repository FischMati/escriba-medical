import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { Folder, MeetingSearch as SearchRequest, MeetingSearchPage, Person, SearchField } from '../../../shared/types'
import { language, t } from '../../../shared/i18n'
import { markWords } from '../../../shared/highlight'
import { matchSearchPeople, searchPersonKey, uniqueSearchPeople } from '../../../shared/searchPeople'
import { parseSearchQuery, SEARCH_PAGE_SIZE } from '../../../shared/searchQuery'
import { Search, X } from '../components/Icons'
import { FolderGlyph, FolderPill } from '../components/FolderAppearance'
import { peopleSummary, useMyName } from '../components/People'
import { LibraryEmpty } from './Home'
import { SearchFilter } from '../components/SearchFilter'
import { InlineError } from '../components/InlineError'
import { Marked } from '../components/Search'
import { dayLabel, timeOf } from '../dates'
import { searchDateLabel } from '../searchFilters'

export function MeetingSearch({ state, change, position, folders, open }: {
  state: SearchRequest; change: (s: SearchRequest) => void; position: RefObject<number>; folders?: Folder[]; open: (id: string) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [people, setPeople] = useState<Person[]>([])
  const [companies, setCompanies] = useState<{ domain: string; count: number }[]>([])
  const [directoryFailed, setDirectoryFailed] = useState(false)
  const [revision, setRevision] = useState(0)
  const [page, setPage] = useState<{ state: SearchRequest; data: MeetingSearchPage }>()
  const [failed, setFailed] = useState(false)
  const refresh = () => setRevision(v => v + 1)
  useEffect(() => {
    const offMeetings = window.yogurt.meetings.onChange(refresh)
    const offFolders = window.yogurt.folders.onChange(refresh)
    return () => { offMeetings(); offFolders() }
  }, [])
  useEffect(() => {
    let live = true
    void Promise.all([window.yogurt.search.peopleWithCounts(), window.yogurt.search.companies()]).then(([rows, domains]) => {
      if (live) { setPeople(rows.map(({ name, email }) => ({ name, email }))); setCompanies(domains); setDirectoryFailed(false) }
    }, () => { if (live) setDirectoryFailed(true) })
    return () => { live = false }
  }, [revision])
  useEffect(() => {
    let live = true
    setFailed(false)
    const timer = setTimeout(() => {
      void window.yogurt.search.page(state).then(data => {
        if (!live) return
        if (state.offset && state.offset >= data.total) change({ ...state, offset: Math.floor(Math.max(0, data.total - 1) / SEARCH_PAGE_SIZE) * SEARCH_PAGE_SIZE })
        else setPage({ state, data })
      }, () => { if (live) setFailed(true) })
    }, 120)
    return () => { live = false; clearTimeout(timer) }
  }, [state, revision, change])
  const data = page?.state === state ? page.data : undefined
  const scroll = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (data && scroll.current) scroll.current.scrollTop = position.current
  }, [data, position])
  const set = (values: Partial<SearchRequest>) => {
    position.current = 0
    if (scroll.current) scroll.current.scrollTop = 0
    change({ ...state, offset: undefined, ...values })
  }
  const selected = state.people ?? []
  const catalog = uniqueSearchPeople([...people, ...selected])
  const names = new Set<string>(), duplicates = new Set<string>()
  for (const p of catalog) { if (names.has(p.name)) duplicates.add(p.name); names.add(p.name) }
  const personLabel = (p: Person) => duplicates.has(p.name) && p.email && p.name !== p.email ? `${p.name} · ${p.email}` : p.name || p.email || ''
  const fieldLabels = { title: t('Title'), mine: t('My notes'), summary: t('Summary'), transcript: t('Transcript') }
  const today = new Date()
  const midnight = (delta: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + delta).getTime()
  const periods = [7, 30].map(days => {
    return { value: String(days), label: days === 7 ? t('Last 7 days') : t('Last 30 days'), start: midnight(1 - days), end: midnight(1) }
  })
  const period = periods.find(p => p.start === state.date?.start && p.end === state.date?.end)
  const customDate = state.date && !period ? [{ value: 'range', label: searchDateLabel(state.date) }] : []
  const commitWords = () => {
    if (state.field) return
    const locale = { locale: navigator.language, language: language() }
    const person = matchSearchPeople(state.text, catalog, selected, locale)
    const parsed = parseSearchQuery(person.text, locale)
    if (parsed.date || person.matches.length) set({ text: parsed.text.trim().replace(/\s+/g, ' '),
      people: uniqueSearchPeople([...selected, ...person.matches.map(m => m.person)]), date: parsed.date ?? state.date })
  }
  const me = useMyName()
  const offset = state.offset ?? 0
  const filtered = !!(selected.length || state.companies?.length || state.folders?.length || state.date || state.field)
  return <div className="meeting-search-screen"><div ref={scroll} className="native-library" onScroll={e => { if (data) position.current = e.currentTarget.scrollTop }}>
    <main data-testid="meeting-search" className="meeting-search-page">
      <div className="library-page-heading"><h1>{t('Search meetings')}</h1></div>
      <div className="results-field">
        <Search size={16} aria-hidden="true" />
        <input ref={input} autoFocus maxLength={200} aria-label={t('Search all meetings')} placeholder={t('Search meetings')} value={state.text}
          onChange={e => set({ text: e.target.value })} onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) commitWords() }} />
        {state.text && <button aria-label={t('Clear search')} onClick={() => { set({ text: '' }); input.current?.focus() }}><X size={16} /></button>}
      </div>
      <div className="result-filters">
        <SearchFilter label={t('People')} multiple values={selected.map(searchPersonKey)}
          choices={catalog.map(p => ({ value: searchPersonKey(p), label: personLabel(p) }))}
          change={keys => set({ people: catalog.filter(p => keys.includes(searchPersonKey(p))) })} />
        <SearchFilter label={t('Company')} multiple values={state.companies}
          choices={companies.map(c => ({ value: c.domain, label: c.domain }))} change={companies => set({ companies })} />
        <SearchFilter label={t('Folder')} multiple values={state.folders}
          choices={(folders ?? []).map(f => ({ value: f.id, label: f.name, icon: <FolderGlyph size={14} appearance={f} /> }))}
          change={folders => set({ folders })} />
        <SearchFilter label={t('Date')} values={period ? [period.value] : customDate.map(d => d.value)} choices={[...customDate, ...periods]}
          change={([value]) => { if (value !== 'range') { const d = periods.find(p => p.value === value); set({ date: d && { start: d.start, end: d.end } }) } }} />
        <SearchFilter label={t('In')} values={state.field ? [state.field] : []} choices={Object.entries(fieldLabels).map(([value, label]) => ({ value, label }))}
          change={([field]) => set({ field: field ? field as SearchField : undefined })} />
      </div>
      {directoryFailed && <InlineError testId="search-directory-error" retry={refresh} />}
      <div className="result-count">
        <span role="status">{data ? t('{count} meetings', { count: data.total }) : !failed && t('Loading…')}</span>
        <SearchFilter label={t('Best match')} ariaLabel={t('Sort')} values={state.newest ? ['newest'] : []} choices={[{ value: '', label: t('Best match') }, { value: 'newest', label: t('Newest') }]}
          change={([value]) => set({ newest: value === 'newest' })} />
      </div>
      {failed ? <InlineError testId="search-page-error" retry={refresh} /> : data && (data.results.length ? <>
        <ul className="full-list" aria-label={t('Results')}>{data.results.map(hit => <li key={hit.meetingId}>
          <button onClick={() => open(hit.meetingId)}>
            <span className="full-row-main"><span className="meeting-description"><strong><Marked parts={markWords(hit.title, state.text, true)} /></strong>
              <span title={hit.attendees.map(p => p.name || p.email).filter(Boolean).join(', ')}>{hit.attendees.length ? peopleSummary(hit.attendees, me) : t('Personal notes')}</span></span>
              {hit.folder && <FolderPill folder={{ ...hit.folder, icon: hit.folder.icon ?? 'folder' }} />}
              <time dateTime={new Date(hit.startedAt).toISOString()}>{dayLabel(hit.startedAt)} · {timeOf(hit.startedAt)}</time></span>
            {!!hit.parts.length && !hit.confident && <span className="full-snippet">
              {hit.snippetField && <span>{fieldLabels[hit.snippetField]} · </span>}<Marked parts={hit.parts} /></span>}
            {(!hit.parts.length || hit.confident) && state.text.includes('@') && <span className="full-snippet"><Marked parts={markWords(hit.attendees.map(p => p.email || p.name).filter(Boolean).join(', '), state.text)} /></span>}
            {hit.preview && <span className="full-preview"><Marked parts={markWords(hit.preview, state.text)} /></span>}
          </button>
        </li>)}</ul>
        {data.total > SEARCH_PAGE_SIZE && <div className="search-page-controls">
          <button className="workspace-button" disabled={!offset} onClick={() => set({ offset: Math.max(0, offset - SEARCH_PAGE_SIZE) })}>{t('Previous page')}</button>
          <button className="workspace-button" disabled={offset + data.results.length >= data.total} onClick={() => set({ offset: offset + SEARCH_PAGE_SIZE })}>{t('Next page')}</button>
        </div>}
      </> : <LibraryEmpty testId="search-empty" icon={<Search size={28} aria-hidden="true" />} title={t('No matching meetings')}
        description={state.text.trim() ? t('Nothing found for “{query}”.', { query: state.text.trim() }) : t('No meetings match these filters.')}>
        {filtered && <button className="workspace-button" onClick={() => { set({ people: undefined, companies: undefined, folders: undefined, date: undefined, field: undefined }); input.current?.focus() }}>{t('Clear filters')}</button>}
      </LibraryEmpty>)}
    </main>
  </div></div>
}
