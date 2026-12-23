import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { MeetingView } from '../../../shared/types'
import { t } from '../../../shared/i18n'
import { readAgendaOpen, saveAgendaOpen } from '../agenda'
import { RecorderContext } from '../recorder'
import { useRecordingStart } from '../recordingStart'
import { burst } from '../burst'
import { keys, onMac } from '../keys'
import { Agenda } from './Agenda'
import { SidebarToggle } from './Icons'
import { toasts } from './TrashToast'

/** One calendar and one saved open state for the lifetime of the workspace. */
export function WorkspaceAgenda({ open, agendaJump, makeRoomForAgenda, revision = 0, offered = true, children }: {
  open: (id: string) => void; agendaJump?: { at: number }; makeRoomForAgenda?: () => () => void; revision?: number; offered?: boolean; children: ReactNode
}) {
  const recorder = useContext(RecorderContext)
  const view = recorder?.recording && recorder.view?.kind === 'recording' ? recorder.view : undefined
  const recordingId = view?.meetingId
  const [activeNote, setActiveNote] = useState<MeetingView>()
  useEffect(() => {
    if (!recordingId) { setActiveNote(undefined); return }
    let active = true
    const load = () => { void window.yogurt.meetings.get(recordingId).then(note => { if (active) setActiveNote(note) }).catch(() => { if (active) setActiveNote(undefined) }) }
    load()
    const changes = burst(load, 150, 600), off = window.yogurt.meetings.onChange(changes.changed)
    return () => { active = false; off(); changes.stop() }
  }, [recordingId])
  const recording = activeNote && activeNote.id === recordingId ? { ...activeNote, paused: view?.paused } : undefined
  const [calendarRevision, setCalendarRevision] = useState(0)
  const begin = useRecordingStart()
  const start = async (eventId: string | null) => {
    toasts.close('home-message')
    const r = await begin(eventId, undefined, []).catch(() => ({ error: 'failed' as const }))
    if (!r || !('error' in r)) return
    if (r.error === 'gone') setCalendarRevision((revision) => revision + 1)
    toasts.add({ type: r.error === 'gone' ? 'warning' : 'error', id: 'home-message', data: { testId: 'home-message' }, title: r.error === 'gone' ? t('That meeting is no longer on your calendar.') : t("Yogurt couldn't start the notes. Try again in a moment.") })
  }
  const calendar = offered && window.yogurt.capabilities.calendar
  const [agendaOpen, setAgendaOpen] = useState(readAgendaOpen)
  const [agendaMotion, setAgendaMotion] = useState(false)
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const restoreSidebar = useRef<(() => void) | undefined>(undefined)
  const releaseSidebar = () => { restoreSidebar.current?.(); restoreSidebar.current = undefined }
  const hasAgendaRoom = () => {
    const workspace = panel.current?.closest<HTMLElement>('.workspace-content')
    const toolbar = workspace?.querySelector<HTMLElement>('.workspace-toolbar')
    if (!workspace || !toolbar) return true
    const style = getComputedStyle(toolbar)
    const start = parseFloat(style.paddingInlineStart)
    const end = style.direction === 'rtl' ? parseFloat(style.paddingInlineEnd) : 16
    const caption = parseFloat(style.right) || 0
    const download = toolbar.querySelector('.notes-download-status')
    const status = download ? parseFloat(getComputedStyle(download).minWidth) + parseFloat(style.columnGap) : 0
    // Reserve the compact recorder even while idle, plus the native chrome and RTL clearance.
    return workspace.clientWidth >= 270 + 240 + start + end + caption + status
  }
  const revealAgenda = () => {
    if (!hasAgendaRoom() && !restoreSidebar.current && panel.current?.closest('.workspace:not(.sidebar-collapsed)')) {
      restoreSidebar.current = makeRoomForAgenda?.()
    }
    setAgendaOpen(true)
  }
  useLayoutEffect(() => () => releaseSidebar(), [])
  useLayoutEffect(() => { setToolbar(document.getElementById('workspace-agenda-actions')) }, [])
  useLayoutEffect(() => {
    // Settings borrows the full width without closing Agenda or replaying its toggle motion.
    if (!calendar) { setAgendaMotion(false); return }
    const workspace = panel.current?.closest<HTMLElement>('.workspace-content')
    if (!workspace || !agendaOpen) return
    const resize = () => {
      if (hasAgendaRoom()) return
      if (panel.current?.contains(document.activeElement)) toggle.current?.focus({ preventScroll: true })
      setAgendaMotion(false); setAgendaOpen(false); releaseSidebar()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(workspace)
    const toolbar = workspace.querySelector('.workspace-toolbar')
    if (toolbar) observer.observe(toolbar)
    const children = new MutationObserver(resize)
    if (toolbar) children.observe(toolbar, { childList: true })
    resize()
    return () => { observer.disconnect(); children.disconnect() }
  }, [calendar, agendaOpen])
  useLayoutEffect(() => {
    // An explicit Go to date opens this visit without changing the saved preference.
    if (agendaJump) { setAgendaMotion(false); revealAgenda() }
  }, [agendaJump])
  useEffect(() => {
    if (!agendaMotion) return
    const timer = setTimeout(() => setAgendaMotion(false), 200)
    return () => clearTimeout(timer)
  }, [agendaOpen, agendaMotion])
  const toggleAgenda = (pointer: boolean) => {
    if (panel.current?.contains(document.activeElement)) toggle.current?.focus({ preventScroll: true })
    setAgendaMotion(pointer && !restoreSidebar.current && hasAgendaRoom() && !window.matchMedia('(prefers-reduced-motion: reduce)').matches)
    if (agendaOpen) { setAgendaOpen(false); releaseSidebar() }
    else revealAgenda()
    saveAgendaOpen(!agendaOpen)
  }
  const label = agendaOpen ? t('Hide Agenda') : t('Show Agenda')
  return <div className="workspace-agenda" data-agenda-open={calendar && agendaOpen} data-agenda-motion={calendar && agendaMotion}>
    {calendar && toolbar && createPortal(<button ref={toggle} id="home-agenda-toggle" className="ghost-btn workspace-icon agenda-toggle no-drag"
      aria-label={label} aria-expanded={agendaOpen} aria-controls="home-agenda" aria-keyshortcuts={onMac() ? 'Control+Meta+A' : 'Control+Shift+A'}
      title={`${label} (${keys('⌃⌘A')})`} data-agenda-motion={agendaMotion} onClick={e => toggleAgenda(e.detail > 0)}>
      <SidebarToggle className="flex-none -scale-x-100 rtl:scale-x-100" size={16} aria-hidden="true" />
    </button>, toolbar)}
    <div className="workspace-page">{children}</div>
    {calendar && <div ref={panel} id="home-agenda" className="home-agenda-panel" inert={!agendaOpen}>
      {(agendaOpen || agendaMotion) && <Agenda revision={calendarRevision + revision} recording={recording} onStart={start} onOpen={open} jumpTo={agendaJump} />}
    </div>}
  </div>
}

