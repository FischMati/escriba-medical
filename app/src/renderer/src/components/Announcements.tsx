import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { t } from '../../../shared/i18n'
import { advanceAnnouncement } from '../announcementMotion'
import { Check, Play, X } from './Icons'
import { Logo } from './Logo'
import { toasts } from './TrashToast'

export type Announcement = { id: string; title: string; body: string; action: string; art?: ReactNode; layout?: 'illustration' | 'media' | 'plain' | 'compact'; open(): void; dismiss(): void | Promise<void> }

export function ImportAnnouncementArt() {
  return <div className="announcement-art-scene"><div className="announcement-note">
    <div className="announcement-art-heading"><Logo size={14} /><span>{t('Personal notes')}</span></div>
    <div className="announcement-note-title">{t('Design review')}</div>
    <div className="announcement-note-lines"><i /><i /><i /></div>
  </div><div className="announcement-receipt"><Check size={12} /><span>{t('Imported')}</span></div></div>
}

export function AnnouncementCard({ item, dismiss }: { item: Announcement; dismiss(): void }) {
  const layout = item.layout ?? 'illustration'
  return <article className="announcement-card" data-layout={layout} data-announcement={item.id} aria-label={item.title}>
    {layout === 'illustration' && <div className="announcement-art" aria-hidden="true">{item.art}</div>}
    {layout === 'media' && <button type="button" className="announcement-media" onClick={item.open} aria-label={item.action}><span aria-hidden="true">{item.art}<span className="announcement-play"><Play size={18} /></span></span></button>}
    {layout === 'compact' && <span className="announcement-compact-icon" aria-hidden="true">{item.art}</span>}
    <div className="announcement-copy"><h2 title={item.title}>{item.title}</h2>
      <button type="button" className="announcement-dismiss" aria-label={t('Dismiss {title}', { title: item.title })} onClick={dismiss}><X size={14} /></button>
      {layout !== 'compact' && <p>{item.body}</p>}<button type="button" className="announcement-action" onClick={item.open}>{item.action}</button>
    </div>
  </article>
}

/** Keep the first two eligible IDs for this session; dismissing one never admits overflow. */
export function admitAnnouncements(admitted: Set<string>, dropped: Set<string>, cards: Announcement[]) {
  for (const { id } of cards) {
    if (admitted.has(id) || dropped.has(id)) continue
    if (admitted.size < 2) admitted.add(id)
    else { dropped.add(id); console.info('Announcement queue limited to two per session; dropped:', id) }
  }
  return cards.filter(card => admitted.has(card.id))
}

export function AnnouncementDeck({ cards, covered }: { cards: Announcement[]; covered: boolean }) {
  const [dismissed, setDismissed] = useState<string[]>([])
  const [departing, setDeparting] = useState<Announcement[] | null>(null)
  const root = useRef<HTMLElement>(null)
  const busy = useRef(false)
  const alive = useRef(true)
  const transition = useRef<ReturnType<typeof advanceAnnouncement> | null>(null)
  const focusNext = useRef(false)
  const admitted = useRef(new Set<string>())
  const dropped = useRef(new Set<string>())
  const deck = departing ?? admitAnnouncements(admitted.current, dropped.current, cards).filter(card => !dismissed.includes(card.id))
  const reserveVisual = useRef(false)
  reserveVisual.current ||= deck.some(card => !card.layout || card.layout === 'illustration' || card.layout === 'media')
  useEffect(() => { alive.current = true; return () => { alive.current = false; transition.current?.cancel() } }, [])
  useLayoutEffect(() => {
    if (!focusNext.current || covered) { focusNext.current = false; return }
    focusNext.current = false
    const target = root.current?.querySelector<HTMLButtonElement>('.announcement-dismiss') ?? document.querySelector<HTMLButtonElement>('.setup-checklist-trigger,.corner-trigger')
    target?.focus({ preventScroll: true })
  }, [departing, covered])
  const dismiss = async () => {
    if (busy.current || covered || !deck.length) return
    busy.current = true
    const current = deck[0], restoreFocus = !!root.current?.contains(document.activeElement)
    // Hold the current queue while the persisted dismissal notifies its subscribers.
    flushSync(() => setDeparting(deck))
    try {
      await current.dismiss()
      if (!alive.current) return
      const host = root.current!
      const front = host.querySelector<HTMLElement>('.announcement-front')!
      transition.current = advanceAnnouncement(front, host.querySelector('.announcement-reveal'), host.querySelector('.announcement-incoming'), [...host.querySelectorAll<HTMLElement>('.announcement-edge')], window.matchMedia('(prefers-reduced-motion: reduce)').matches)
      await transition.current.finished
      if (!alive.current) return
      focusNext.current = restoreFocus && (document.activeElement === document.body || !!root.current?.contains(document.activeElement))
      flushSync(() => { setDismissed(ids => [...ids, current.id]); setDeparting(null) })
    } catch {
      if (alive.current) { setDeparting(null); toasts.add({ type: 'error', title: t("Couldn't save your changes") }) }
    } finally { transition.current?.cancel(); transition.current = null; busy.current = false }
  }
  if (!deck.length) return null
  const depth = Math.min(1, deck.length - 1)
  return <section ref={root} className="announcement-slot" aria-label={t('Announcements')} data-covered={covered} inert={covered} style={{ '--announcement-depth': depth, minHeight: reserveVisual.current ? 'calc(var(--announcement-height) + var(--announcement-step))' : undefined } as CSSProperties}>
    <div className="announcement-frame">
    {Array.from({ length: depth }, (_, i) => <div key={i} className="announcement-edge" data-layer={i + 1} aria-hidden="true" style={{ '--layer': i + 1, '--edge-opacity': .72 } as CSSProperties} />)}
    <div className="announcement-front" inert={!!departing}><AnnouncementCard item={deck[0]} dismiss={dismiss} /></div></div>
    {departing && deck[1] && <div className="announcement-advance" aria-hidden="true" inert><div className="announcement-reveal"><div className="announcement-incoming"><AnnouncementCard item={deck[1]} dismiss={() => {}} /></div></div></div>}
  </section>
}

export function Announcements({ covered = false }: { covered?: boolean }) {
  const [visible, setVisible] = useState<boolean | null>(null)
  const cleared = useRef(false)
  useEffect(() => {
    let sequence = 0
    const refresh = () => {
      const token = ++sequence
      void window.yogurt.granola.offer().then(show => { if (token === sequence && !cleared.current) setVisible(show) }, () => { if (token === sequence) setVisible(false) })
    }
    const off = window.yogurt.granola.onChange(refresh), meetings = window.yogurt.meetings.onChange(refresh)
    refresh()
    return () => { sequence++; off(); meetings() }
  }, [covered])
  const clear = async () => {
    await window.yogurt.granola.dismiss()
    cleared.current = true
    setVisible(false)
  }
  if (visible === null) return null
  const cards: Announcement[] = visible ? [{ id: 'granola', title: t('Use Granola?'), body: t('Connect Granola to bring your meetings into Yogurt.'), action: t('Import now'), art: <ImportAnnouncementArt />,
    open: async () => {
      try { await clear(); window.yogurt.nav.go('/settings/import') }
      catch { toasts.add({ type: 'error', title: t("Couldn't save your changes") }) }
    }, dismiss: clear,
  }] : []
  return <AnnouncementDeck cards={cards} covered={covered} />
}
