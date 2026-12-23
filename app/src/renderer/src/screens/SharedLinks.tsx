import { useEffect, useRef, useState, type RefObject } from 'react'
import { Link, Search, X } from '../components/Icons'
import { ShareDialog, shareDate } from '../components/ShareDialog'
import { openWithLinkDialog } from '../components/ShareMenu'
import { InlineError } from '../components/InlineError'
import { LoadingContent } from '../components/LoadingContent'
import { LibraryEmpty, MeetingListLoading } from './Home'
import { useScrollMemory } from '../useScrollMemory'
import { installSharedLinkHover } from '../sharedLinkHover'
import { osWords } from '../keys'
import { t } from '../../../shared/i18n'
import type { SharedLink } from '../../../shared/sharing'

const BATCH_SIZE = 40

export function SharedLinks({ headingRef }: { headingRef?: RefObject<HTMLHeadingElement | null> } = {}) {
  const [records, setRecords] = useState<SharedLink[]>(), [failed, setFailed] = useState(false)
  const [scope, setScope] = useState<'open' | 'ended'>('open'), [query, setQuery] = useState(''), [shown, setShown] = useState(BATCH_SIZE)
  const [sentinel, setSentinel] = useState<HTMLDivElement | null>(null)
  const [manage, setManage] = useState<string>(), sequence = useRef(0)
  const scroll = useScrollMemory<HTMLDivElement>('shared-links', !!records), search = useRef<HTMLInputElement>(null)
  const returnFocus = useRef<HTMLElement | null>(null), rowIndex = useRef(0)
  const reload = () => {
    const version = ++sequence.current
    void window.yogurt.share.list().then(rows => { if (sequence.current === version) { setRecords(rows); setFailed(false) } }, () => { if (sequence.current === version) setFailed(true) })
  }
  useEffect(() => {
    reload()
    const off = window.yogurt.share.onChange(reload), meetings = window.yogurt.meetings.onChange(reload), timer = setInterval(reload, 30_000)
    return () => { sequence.current++; off(); meetings(); clearInterval(timer) }
  }, [])
  const empty = records?.length === 0 && !failed
  const open = records?.filter(row => row.status === 'live') ?? [], ended = records?.filter(row => row.status !== 'live') ?? []
  const scoped = scope === 'open' ? open : ended, searchable = scoped.length >= 10, term = searchable ? query.trim() : ''
  useEffect(() => { if (!searchable) setQuery('') }, [searchable])
  const matching = scoped.filter(row => row.title.toLocaleLowerCase().includes(term.toLocaleLowerCase()))
    .sort((a, b) => (b.endedAt ?? b.createdAt) - (a.endedAt ?? a.createdAt))
  const rows = matching.slice(0, shown), more = matching.length > shown
  // Like Meetings, append rows when the end comes near; sharing already supplies the full local metadata list.
  useEffect(() => {
    if (!sentinel || !scroll.current || !more) return
    const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) setShown(shown + BATCH_SIZE) }, { root: scroll.current, rootMargin: '800px 0px' })
    io.observe(sentinel)
    return () => io.disconnect()
  }, [sentinel, more, shown, scope, query])
  const reset = () => { setShown(BATCH_SIZE); scroll.current?.scrollTo({ top: 0 }) }
  const changeScope = (next: 'open' | 'ended') => { setScope(next); setQuery(''); reset() }
  const content = (row: SharedLink) => <><span className="meeting-content"><span className="meeting-description">
    <strong>{row.title}</strong><span>{row.transcript ? t('Summary and transcript, shared {date}', { date: shareDate(row.createdAt) }) : t('Summary, shared {date}', { date: shareDate(row.createdAt) })}</span>
    {(row.meetingDeleted || row.status === 'live' && row.meetingTrashed) && <span className={row.status === 'live' ? 'link-attention' : ''}>{row.status === 'live' ? t('Meeting deleted · Still shared') : t('Meeting deleted')}</span>}
    {row.problem && row.status === 'live' && <span className="link-attention">{t('Changes not shared. Open the link to retry.')}</span>}
  </span></span><span className="link-end">{row.status === 'live' ? t('Ends {date}', { date: shareDate(row.expiresAt) }) : row.status === 'expired' ? t('Expired {date}', { date: shareDate(row.endedAt ?? row.expiresAt) }) : t('Stopped {date}', { date: shareDate(row.endedAt ?? row.expiresAt) })}</span></>
  return <div className="native-folder" data-testid="shared-links-page"><div className="native-library links-library" ref={scroll}>
    <h1 ref={headingRef} tabIndex={headingRef ? -1 : undefined}>{t('Shared links')}</h1>{!!records?.length && <p className="trash-note">{scope === 'open' ? t('Open links can still be read. Stop sharing to remove access.') : osWords({ mac: t('Kept on this Mac, even after the meeting is deleted.'), other: t('Kept on this computer, even after the meeting is deleted.') })}</p>}
    {failed && <InlineError testId="shared-links-error" retry={reload} />}
    <LoadingContent pending={!records && !failed} testId="shared-links-loading" skeleton={<MeetingListLoading grouped={false} />} className={empty ? 'library-load' : undefined}>
      {empty ? <LibraryEmpty testId="shared-links-none" icon={<Link size={28} aria-hidden="true" />} title={t('Share a meeting with a link')}
        description={<>{t('Click Share on a meeting. Notes are encrypted before they leave your computer.')} <a className="text-action" href="https://yogurt.so/sharing" target="_blank" rel="noopener noreferrer">{t('Learn more')}</a></>} /> : !!records?.length && <>
      <div className="links-tools"><div className="links-controls"><div className="citation-tabs links-tabs" role="tablist" aria-label={t('Sharing status')} onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
        event.preventDefault(); const next = event.key === 'Home' ? 'open' : event.key === 'End' ? 'ended' : scope === 'open' ? 'ended' : 'open'
        changeScope(next); document.getElementById(`links-${next}-tab`)?.focus()
      }}>{(['open', 'ended'] as const).map(tab => <button key={tab} id={`links-${tab}-tab`} role="tab" aria-selected={scope === tab} tabIndex={scope === tab ? 0 : -1} aria-controls="links-panel" onClick={() => changeScope(tab)}>
        {tab === 'open' ? t('Open') : t('No longer shared')} <span>{tab === 'open' ? open.length : ended.length}</span>
      </button>)}</div>{searchable && <div className="ghost-btn links-search"><Search size={16} aria-hidden="true" /><input ref={search} maxLength={200} aria-label={t('Search shared links')} placeholder={t('Search shared links')} value={query} onChange={e => { setQuery(e.target.value); reset() }} />
        {query && <button aria-label={t('Clear search')} onClick={() => { setQuery(''); reset(); search.current?.focus() }}><X size={14} aria-hidden="true" /></button>}
      </div>}</div><span className="sr-only" role="status" data-testid="links-results">{term ? matching.length ? t('{count} links', { count: matching.length }) : t('No matches') : ''}</span></div>
      <section id="links-panel" role="tabpanel" aria-labelledby={`links-${scope}-tab`} className={`links-group ${scope === 'ended' ? 'ended' : ''}`}>
        {scope === 'open' && rows.length > 0 && <div ref={installSharedLinkHover} className="links-hover" aria-hidden="true" data-paused={!!manage} />}
        {rows.length ? <ul>{rows.map((row, index) => <li key={row.id} data-testid="shared-row" data-deleted={row.meetingDeleted} className="native-meeting-row">
          {scope === 'ended' ? row.meetingDeleted ? <div className="native-meeting-link">{content(row)}</div> : <button className="native-meeting-link" aria-label={`${t('Open note')}: ${row.title}`} onClick={() => window.yogurt.nav.go(`/note/${row.meetingId}`)}>{content(row)}</button> : <button className="native-meeting-link" data-testid="manage-link" aria-label={t('Manage link for {title}', { title: row.title })} onClick={event => {
            // the meeting opens with this dialog over it; a deleted meeting's link is managed here
            if (!row.meetingDeleted) { openWithLinkDialog(row.meetingId); return }
            returnFocus.current = event.currentTarget; rowIndex.current = index; setManage(row.meetingId)
          }}>{content(row)}</button>}
        </li>)}</ul> : <p className="links-empty">{term ? t('No links match “{query}”.', { query: term }) : scope === 'ended' ? t('No past links yet.') : t('No open links. None of your shared links can be read.')}</p>}
        {more && <div data-testid="links-more" ref={setSentinel} className="h-8" aria-hidden="true" />}
      </section>
      </>}
    </LoadingContent>
  </div>{manage && <ShareDialog id={manage} onClose={() => {
    setManage(undefined)
    requestAnimationFrame(() => {
      const remaining = [...document.querySelectorAll<HTMLElement>('[data-testid=manage-link]')]
      const target = returnFocus.current?.isConnected ? returnFocus.current : remaining[Math.min(rowIndex.current, remaining.length - 1)]
      ;(target ?? document.getElementById(`links-${scope}-tab`))?.focus()
    })
  }} />}</div>
}
