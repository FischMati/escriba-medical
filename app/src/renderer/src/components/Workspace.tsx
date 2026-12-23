import { WorkspaceAgenda } from './WorkspaceAgenda'
import { WorkspaceFolders } from '../folders'
import { AudioUploadHost } from './AudioUpload'
import { toasts } from './TrashToast'
import { askDestination, askOverDialogs } from '../../../shared/askContext'
import { Tooltip } from '@base-ui/react/tooltip'
import { ActionTooltipPopup } from './ActionTooltipPopup'
import { useSidebarPeek } from '../useSidebarPeek'
import * as Sidebar from '@animate-ui/react/primitives/sidebar'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { SIDEBAR_WIDTH, useSidebarWidth } from '../sidebarWidth'
import { ChevronLeft, ChevronRight, MeetingFile, AskBubble, Search, SidebarToggle, Link, Trash2 } from './Icons'
import type { MeetingView, Folder } from '../../../shared/types'
import { t } from '../../../shared/i18n'
import { command, keys, onMac } from '../keys'
import { RecordingReturn } from './RecordingReturn'
import { RecordingProvider, StartRecording, WorkspaceRecorder } from './StartRecording'
import { RecorderContext, useRecorder } from '../recorder'
import { useSwapGuard } from '../useSwapGuard'
import { useRecorderSwap } from '../useRecorderSwap'
import { FoldersNav } from './FoldersNav'
import { Announcements } from './Announcements'
import { FinishSetup } from './FinishSetup'
import { NotesSetup } from './NotesSetup'
import { useRecordingFromMenu } from '../escriba/SessionStart'
import { useRecordingNotice } from '../escriba/useRecordingNotice'
import { IncomingNotice, IncomingShortcuts, useIncomingSessions } from '../escriba/SessionDialog'
import { ContactsLink, useMedical, VaultTools } from '../escriba/MedicalTools'
import { CornerMenu } from './CornerMenu'

export function Workspace({ agendaJump, makeRoomForAgenda, calendarRevision, route, meeting, folders, go, back, forward, search, shortcuts, dismissDialogs, collapsed, sidebarMotion, toggleSidebar, children }: {
  agendaJump?: { at: number }; makeRoomForAgenda?: () => () => void; calendarRevision?: number
  meeting?: Pick<MeetingView, 'id' | 'title'>
  folders?: Folder[]
  route: string; go: (route: string) => void; back?: () => void; forward?: () => void; search: () => void; shortcuts: () => void; children: ReactNode
  /** closes Search and Keyboard shortcuts */
  dismissDialogs: () => void
  collapsed: boolean; sidebarMotion: boolean; toggleSidebar: (animate?: boolean) => void
}) {
  const [setupOpen, setSetupOpen] = useState(false)
  const medical = useMedical()
  useRecordingFromMenu()
  const recorder = useRecorder()
  useRecordingNotice(recorder.view, route)
  const recording = recorder.recording ? recorder.view : null
  // Starting or restoring a recording must leave Pause, Mic and Stop immediately usable.
  const guard = useSwapGuard(!!recording, !recording, route)
  const actions = useRef<HTMLDivElement>(null)
  useRecorderSwap(actions)
  useLayoutEffect(() => {
    if (!recorder.stopped || recorder.stopped.pointer) return
    const frame = requestAnimationFrame(() => actions.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true }))
    return () => cancelAnimationFrame(frame)
  }, [recorder.stopped])
  const peek = useSidebarPeek(collapsed, route)
  const incoming = useIncomingSessions().filter(id => route !== '/note/' + id)
  const sidebarVisible = !collapsed || peek.open
  const sidebarLabel = collapsed ? t('Show sidebar') : t('Hide sidebar')
  const navigate = (next: string) => { if (peek.open) peek.dismiss(); go(next) }
  const sidebar = useSidebarWidth(collapsed)
  const sidebarTransition = { duration: sidebarMotion ? 0.2 : 0, ease: [0.22, 1, 0.36, 1] as [number, number, number, number] }
  const note = route.startsWith('/note/')
  // a saved chat (/chat/<id>) is still under Chat
  const section = route.startsWith('/chat/') ? '/chat' : route
  useEffect(() => {
    const dialogs = () => askOverDialogs([...document.querySelectorAll<HTMLElement>('[aria-modal="true"], [role="alertdialog"]')].map(d => d.dataset.testid))
    let waiting = 0
    const ask = (tries = 0) => {
      const over = dialogs()
      if (over === 'blocked') return
      // Keyboard shortcuts closes first; Ask opens once it's gone, so its focus return can't undo it.
      if (over === 'dismiss') {
        if (!tries) dismissDialogs()
        if (tries < 30) waiting = requestAnimationFrame(() => ask(tries + 1))
        return
      }
      const target = askDestination(route)
      if (target.kind === 'focus') document.getElementById('library-question')?.focus({ preventScroll: true })
      else if (target.kind === 'panel') document.getElementById('meeting-ask')?.click()
      else void window.yogurt.conversations.current(target.chips).then(id => go(`/chat/${id}`)).catch(error => {
        console.error('Opening Ask failed', error)
        toasts.add({ type: 'error', title: t("Yogurt couldn't make that change. Try again.") })
      })
    }
    const key = (e: KeyboardEvent) => {
      if (!command(e) || (onMac() && e.ctrlKey) || e.altKey || e.shiftKey || e.code !== 'KeyJ' || e.defaultPrevented) return
      e.preventDefault()
      if (!e.repeat && !e.isComposing) ask()
    }
    const fromMenu = () => { void window.yogurt.nav.takeAsk().then(pending => { if (pending) ask() }) }
    const off = window.yogurt.nav.onAsk(fromMenu)
    fromMenu()
    window.addEventListener('keydown', key)
    return () => { off(); cancelAnimationFrame(waiting); window.removeEventListener('keydown', key) }
  }, [route, go, dismissDialogs])
  const links = [
    { route: '', label: t('Meetings'), Icon: MeetingFile },
    { route: '/chat', label: t('Ask'), Icon: AskBubble },
  ]
  const folder = route.startsWith('/folder/') ? folders?.find((s) => route === `/folder/${s.id}`) : undefined
  const current = links.find((link) => link.route === section) ?? (route.startsWith('/folder/') ? { label: folder?.name ?? t('Folder') } : undefined)
  const label = note ? (meeting && route === `/note/${meeting.id}` ? meeting.title : t('Meeting')) : route === '/contacts' ? 'Contactos' : route === '/shared-links' ? t('Shared links') : route === '/trash' ? t('Trash') : route === '/search' ? t('Search meetings') : current?.label ?? t('Meetings')
  const nav = (link: typeof links[number]) => <button key={link.route} data-testid={link.route === '' ? 'nav-home' : 'nav-chat'}
    data-sidebar="menu-button" aria-label={link.label} className="workspace-nav" aria-current={section === link.route || link.route === '' && route === '/meetings' ? 'page' : undefined} onClick={() => navigate(link.route)}>
    <link.Icon size={16} aria-hidden="true" /><span>{link.label}</span>
  </button>

  return <RecordingProvider><RecorderContext value={recorder}><div className={`workspace ${collapsed ? 'sidebar-collapsed' : ''}`} data-testid="workspace" {...peek.buttonPathHandlers} data-sidebar-motion={sidebarMotion} data-peeking={peek.open} data-peek-motion={peek.pointerMotion}
    onClickCapture={e => { if (actions.current?.contains(e.target as Node)) guard.onClickCapture(e) }}
    onKeyDownCapture={e => { if (actions.current?.contains(e.target as Node)) guard.onKeyDownCapture(e) }}>
    <Sidebar.Gap className="workspace-sidebar-gap" transition={sidebarTransition} ref={sidebar.gap} style={{ '--sidebar-width': `${sidebar.width}px` } as CSSProperties}>
      <div className="workspace-window-bar" onPointerEnter={peek.cancel} onPointerLeave={peek.leave}>
        <div className="workspace-drag-region drag" data-testid="titlebar" aria-hidden="true" />
        <Tooltip.Root>
          <Tooltip.Trigger ref={peek.toggle} {...peek.buttonHandlers} className="ghost-btn workspace-icon workspace-sidebar-toggle no-drag" data-testid={collapsed ? 'sidebar-expand' : 'sidebar-collapse'}
            onClick={e => { peek.cancel(); toggleSidebar(e.detail > 0) }}
            onKeyDown={e => { if (collapsed && e.key === 'ArrowDown') { e.preventDefault(); peek.keyboard() } }}
            aria-expanded={sidebarVisible} aria-controls="workspace-sidebar" aria-keyshortcuts={onMac() ? 'Control+Meta+S' : 'Control+Shift+S'}
            aria-label={sidebarLabel} delay={1000}>
            <SidebarToggle className="flex-none sidebar-toggle-glyph rtl:-scale-x-100" size={16} aria-hidden="true" />
          </Tooltip.Trigger>
          <ActionTooltipPopup label={`${sidebarLabel} (${keys('⌃⌘S')})`} />
        </Tooltip.Root>
      </div>
      <div ref={peek.panel} id="workspace-sidebar" className="workspace-sidebar" role="complementary" aria-label={t('Main navigation')}
        inert={!sidebarVisible} aria-hidden={!sidebarVisible} onPointerEnter={peek.cancel} onPointerLeave={peek.leave}>
        <div className="workspace-sidebar-inner">
          <div className="workspace-sidebar-body">
            <button className="workspace-search no-drag" data-testid="search-open" aria-label={t('Search')} title={`${t('Search')} (${keys('⌘K')})`} onClick={search}><Search className="flex-none" size={16} aria-hidden="true" /><span>{t('Search')}</span><kbd>{keys('⌘K')}</kbd></button>
            <nav aria-label={t('Workspace')}>{links.map(nav)}
              <IncomingShortcuts ids={incoming} navigate={navigate} />
              <ContactsLink active={route === '/contacts'} navigate={navigate} />
            </nav>
            <FoldersNav folders={folders} route={route} go={navigate} />
          </div>
          <div className="workspace-sidebar-footer">
            <nav className="links-nav" aria-label={t('Main navigation')}>
              {!medical && <button className="workspace-nav no-drag" data-testid="nav-shared-links" aria-current={route === '/shared-links' ? 'page' : undefined} onClick={() => navigate('/shared-links')}><Link size={16} aria-hidden="true" /><span>{t('Shared links')}</span></button>}
              <button className="workspace-nav no-drag" data-testid="sidebar-trash" aria-current={route === '/trash' ? 'page' : undefined} onClick={() => navigate('/trash')}><Trash2 size={16} aria-hidden="true" /><span>{t('Trash')}</span></button>
            </nav>
            <Announcements covered={setupOpen || recording?.kind === 'recording'} />
            <FinishSetup onOpenChange={setSetupOpen} />
            <VaultTools />
            <CornerMenu visible={sidebarVisible} section={section} recording={recording?.kind === 'recording'} go={navigate} shortcuts={shortcuts} />
          </div>
        </div>
        {!collapsed && <div className="workspace-sidebar-resize no-drag" data-testid="sidebar-resize" role="separator" aria-orientation="vertical" tabIndex={0}
          aria-label={t('Resize sidebar')} aria-controls="workspace-sidebar" aria-valuemin={SIDEBAR_WIDTH.min} aria-valuemax={sidebar.max} aria-valuenow={sidebar.width}
          {...sidebar.separator} />}
      </div>
    </Sidebar.Gap>
    <div className="workspace-content" role="region" aria-label={label} {...peek.edgeHandlers}>
      <header className="workspace-toolbar" data-note={note}>
        <div className="workspace-breadcrumb drag">
          <span className="workspace-history">
            <button data-testid="nav-back" className="ghost-btn workspace-icon no-drag" disabled={!back && !note} onClick={back ?? (() => go(''))} aria-label={t('Back')} title={`${t('Back')} (${keys('⌘[')})`}><ChevronLeft size={14} className="rtl:-scale-x-100" aria-hidden="true" /></button>
            <button data-testid="nav-forward" className="ghost-btn workspace-icon no-drag" disabled={!forward} onClick={forward} aria-label={t('Forward')} title={`${t('Forward')} (${keys('⌘]')})`}><ChevronRight size={14} className="rtl:-scale-x-100" aria-hidden="true" /></button>
          </span>
        </div>
      <NotesSetup go={go} />
      <div id="workspace-note-actions" className="workspace-toolbar-actions" />
      <div ref={actions} id="workspace-actions" className="workspace-toolbar-actions">
        <WorkspaceRecorder />
        {recording && <RecordingReturn view={recording} go={go} here={route === `/note/${recording.meetingId}`} stop={recorder.stop} />}
      </div>
      </header>
      <div id="workspace-agenda-actions" className="workspace-toolbar-actions" />
      <IncomingNotice ids={incoming} navigate={navigate} />
      <WorkspaceAgenda offered open={id => go(`/note/${id}`)} agendaJump={agendaJump} makeRoomForAgenda={makeRoomForAgenda} revision={calendarRevision}>
        <WorkspaceFolders value={folders}>{children}</WorkspaceFolders>
      </WorkspaceAgenda>
      {!note && route !== '' && route !== '/meetings' && section !== '/chat' && !route.startsWith('/folder/') && <StartRecording />}
      <AudioUploadHost />

    </div>
  </div></RecorderContext></RecordingProvider>
}
