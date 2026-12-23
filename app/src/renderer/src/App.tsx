import { ReadError } from './components/InlineError'
import { LoadingContent } from './components/LoadingContent'
import { MeetingListLoading } from './screens/Home'
import { StartRecording } from './components/StartRecording'
import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { rememberScrollPositions } from './useScrollMemory'
import { Onboarding } from './screens/Onboarding'
import { Note } from './screens/Note'
import { ContactsPage } from './escriba/ContactsPage'
import { Home } from './screens/Home'
import { SettingsModal } from './components/SettingsModal'
import { Shortcuts } from './components/Shortcuts'
import { Search } from './components/Search'
import { MeetingSearch } from './screens/MeetingSearch'
import { Workspace } from './components/Workspace'
import { command, onMac, pressed } from './keys'
import { TrashLinkConfirm, TrashToast } from './components/TrashToast'
import { Trash } from './screens/Trash'
import { SharedLinks } from './screens/SharedLinks'
import { ChatPage } from './screens/ChatPage'
import { BootScreen, MacLaunch } from './components/BootScreen'
import { bootHoldMs } from '../../shared/onboarding'
import { Folder } from './screens/Folder'
import { AskRecordingWait, watchRecordingWait } from './askAvailability'
import { useFolderRead } from './folders'
import { useSearchRecents } from './useSearchRecents'
import { isSettingsRoute } from '../../shared/routes'
import type { LibrarySource, MeetingSearch as SearchRequest, MeetingView, OnboardingPlan, SetupState } from '../../shared/types'

export function App() {
  const [setupFailed, setSetupFailed] = useState(false)
  const [setupAttempt, setSetupAttempt] = useState(0)
  const [recordingWait, setRecordingWait] = useState<boolean>()
  useEffect(() => watchRecordingWait(window.yogurt.conversations, setRecordingWait), [])
  const [setup, setSetup] = useState<SetupState>()
  // where the app was told to go, e.g. /note/<id>
  const [route, setRouteNow] = useState('')
  const [settingsFocus, setSettingsFocus] = useState<string>()
  const settings = settingsFocus !== undefined
  const [calendarRevision, setCalendarRevision] = useState(0)
  const [agendaJump, setAgendaJump] = useState<{ at: number }>()
  const [resumeRequested, setResumeRequested] = useState(false)
  const [meeting, setMeeting] = useState<Pick<MeetingView, 'id' | 'title'>>()
  /** Back and forward keep the same note routes; a new destination starts a new branch. */
  const history = useRef<string[]>([])
  const future = useRef<string[]>([])
  const echoes = useRef<string[]>([])
  const routeRef = useRef('')
  const setRoute = (r: string, agendaDate?: number) => {
    if (isSettingsRoute(r)) { setSettingsFocus(r.slice('/settings/'.length)); return }
    setSettingsFocus(undefined)
    // A fresh request lets the same date reset a day changed with the arrows.
    setAgendaJump(agendaDate === undefined ? undefined : { at: agendaDate })
    setResumeRequested(false)
    rememberScrollPositions()
    if (r !== routeRef.current) {
      history.current = [...history.current, routeRef.current].slice(-50)
      future.current = []
    }
    routeRef.current = r
    setRouteNow(r)
  }
  const rememberRoute = (r: string) => { echoes.current.push(r); window.yogurt.nav.go(r) }
  const go = (r: string, agendaDate?: number) => {
    setRoute(r, agendaDate)
    if (!isSettingsRoute(r)) rememberRoute(r)
  }
  const back = () => {
    const prev = history.current.pop()
    if (prev === undefined) return
    setAgendaJump(undefined)
    setResumeRequested(false)
    rememberScrollPositions()
    future.current.push(routeRef.current)
    routeRef.current = prev; setRouteNow(prev); rememberRoute(prev)
  }
  const forward = () => {
    const next = future.current.pop()
    if (next === undefined) return
    setAgendaJump(undefined)
    setResumeRequested(false)
    rememberScrollPositions()
    history.current.push(routeRef.current)
    routeRef.current = next; setRouteNow(next); rememberRoute(next)
  }
  useEffect(() => {
    // a go-to that arrives while the first ask is on its way wins over the older answer
    let told = false
    const off = window.yogurt.nav.onGo((r, resume) => {
      told = true
      // Main echoes our moves for persistence; delayed echoes must not create new history entries.
      if (echoes.current[0] === r) { echoes.current.shift(); return }
      setRoute(r)
      if (isSettingsRoute(r)) rememberRoute(routeRef.current)
      else setResumeRequested(!!resume)
    })
    void window.yogurt.nav.current().then((r) => {
      if (told) return
      if (isSettingsRoute(r)) { setRoute(r); rememberRoute(routeRef.current) }
      else { routeRef.current = r; setRouteNow(r) }
    })
    return off
  }, [])
  useEffect(() => {
    let active = true
    const stop = window.yogurt.setup.onState(s => { setSetupFailed(false); setSetup(s) })
    void window.yogurt.setup.state().then(s => { if (active) { setSetupFailed(false); setSetup(cur => cur ?? s) } }, () => { if (active) setSetupFailed(true) })
    return () => { active = false; stop() }
  }, [setupAttempt])

  // first run: the intro and the questions still to ask; nothing on later launches
  const [plan, setPlan] = useState<OnboardingPlan>()
  useEffect(() => { void window.yogurt.onboarding.plan().then(setPlan, () => setPlan({ intro: false, steps: [] })) }, [])
  const firstRunDone = !!plan && !plan.intro && !plan.granola && plan.steps.length === 0
  const ready = setup?.phase === 'ready' && firstRunDone
  // the launch screen: up while Yogurt starts, and once it has shown, long enough to be seen
  // a later launch also waits for the models on disk to be checked
  const booted = !!setup && !!plan && !(setup.phase === 'checking' && firstRunDone)
  const [holding, setHolding] = useState(true)
  useEffect(() => {
    if (!booted) return
    const ms = bootHoldMs(performance.now())
    if (!ms) { setHolding(false); return }
    const timer = setTimeout(() => setHolding(false), ms)
    return () => clearTimeout(timer)
  }, [booted])
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => window.innerWidth < 900)
  const [sidebarMotion, setSidebarMotion] = useState(false)
  const makeRoomForAgenda = useCallback(() => {
    setSidebarMotion(false); setSidebarCollapsed(true)
    return () => { setSidebarMotion(false); setSidebarCollapsed(false) }
  }, [])
  const toggleSidebar = (animate = false) => {
    setSidebarMotion(animate); setSidebarCollapsed(value => !value)
  }
  useEffect(() => {
    // Close it only when the window narrows past 900px, so later resizes keep a sidebar the person opened.
    let wide = window.innerWidth >= 900
    const resize = () => {
      setSidebarMotion(false)
      // Fold it before this frame's layout: Agenda measures its room then, and would close beside a sidebar that is about to go.
      if (wide && window.innerWidth < 900) flushSync(() => setSidebarCollapsed(true))
      wide = window.innerWidth >= 900
    }
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  useEffect(() => { window.yogurt.sidebar.setOpen(ready && !holding && !settings ? !sidebarCollapsed : null) }, [ready, holding, settings, sidebarCollapsed])
  useEffect(() => {
    if (!ready || holding) return
    return window.yogurt.sidebar.onToggle(() => {
      if (!document.querySelector('dialog:modal, [aria-modal="true"]')) toggleSidebar()
    })
  }, [ready, holding])
  const [shortcuts, setShortcuts] = useState(false)
  const openShortcuts = () => { setSearching(undefined); setShortcuts(true) }
  const [meetingSearch, setMeetingSearch] = useState<SearchRequest>({ text: '' })
  const searchScroll = useRef(0)
  const [searching, setSearching] = useState<{ from: string }>()
  const openSearch = () => setSearching({ from: routeRef.current })
  const dismissDialogs = useCallback(() => { setSearching(undefined); setShortcuts(false) }, [])
  const [settingsRevision, setSettingsRevision] = useState(0)
  const { folders, failed: foldersFailed, retry: retryFolders } = useFolderRead()
  const [suggestedFolders, setSuggestedFolders] = useState<Record<string, string>>({})
  const dismissFolderSuggestion = (id: string) => setSuggestedFolders((current) => {
    const next = { ...current }; delete next[id]; return next
  })
  // ⌘K from any screen, also while typing in a note; by the key's place, so it works with any keyboard layout
  useEffect(() => {
    if (!ready || holding) return
    const onKey = (e: KeyboardEvent) => {
      // a Mac's ⌃⌘S is Ctrl+Shift+S on Windows and Linux
      const mac = onMac()
      const key = pressed(e)
      if (e.isComposing || !command(e) || e.altKey || (mac && e.shiftKey) || document.querySelector('[data-shortcut-recorder], dialog:modal, .app-modal[aria-modal="true"]:not(.settings-modal)')) return
      if (mac ? e.ctrlKey : e.shiftKey) {
        if (document.querySelector('[aria-modal="true"]')) return
        const agenda = key === 'KeyA' && document.getElementById('home-agenda-toggle')
        if (agenda) {
          e.preventDefault(); e.stopPropagation(); if (!e.repeat) agenda.click()
          return
        }
        if (key === 'KeyS') {
          e.preventDefault(); e.stopPropagation(); if (!e.repeat) toggleSidebar()
        }
        return
      }
      if (key === 'KeyK') { e.preventDefault(); e.stopPropagation(); if (!e.repeat) setSearching((s) => s ? undefined : { from: routeRef.current }); return }
      if (key === 'Slash') { e.preventDefault(); e.stopPropagation(); if (!e.repeat) openShortcuts(); return }
      const destinations: Record<string, string> = { Digit1: '', Digit2: '/chat', Digit3: '/trash', Comma: '/settings' }
      if (key in destinations && !document.querySelector('[aria-modal="true"]:not([data-testid="search"])')) {
        e.preventDefault(); e.stopPropagation()
        if (!e.repeat) { setSearching(undefined); go(destinations[key]) }
        return
      }
      if (document.querySelector('[aria-modal="true"]')) return
      if (key === 'KeyN') {
        const button = document.getElementById('folder-new-note')
        if (button) { e.preventDefault(); if (!e.repeat) button.click() }
        return
      }
      if (key === 'BracketLeft') { e.preventDefault(); back() }
      if (key === 'BracketRight') { e.preventDefault(); forward() }
    }
    // a mouse's side buttons (a Logitech's back and forward) are buttons 3 and 4, and do what ⌘[ and ⌘] do
    const onMouse = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return
      e.preventDefault()
      if (document.querySelector('dialog:modal, [aria-modal="true"]')) return
      if (e.button === 3) back(); else forward()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('mouseup', onMouse, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('mouseup', onMouse, true)
    }
  }, [ready, holding])
  const open = (id: string) => { setSearching(undefined); go(`/note/${id}`) }
  /** A citation opens its matching notes paragraph or transcript segment. */
  const [jump, setJump] = useState<{ id: string; ms: number | null; match?: string; seq: number }>()
  const openSource = (s: LibrarySource, match?: string) => {
    setJump((cur) => ({ id: s.meetingId, ms: s.atMs, match, seq: (cur?.seq ?? 0) + 1 }))
    open(s.meetingId)
  }

  const noteId = route.startsWith('/note/') ? route.slice(6) : null
  const trash = route === '/trash'
  const chatId = route === '/chat' ? null : route.startsWith('/chat/') ? route.slice(6) : undefined
  const folderId = route.startsWith('/folder/') ? route.slice('/folder/'.length) : null
  const folder = folderId ? folders?.find((s) => s.id === folderId) : undefined
  const searchRecents = useSearchRecents(folder?.id)
  const searchAll = (state: SearchRequest) => {
    searchScroll.current = 0
    setMeetingSearch(state); setSearching(undefined); go('/search')
  }
  const suggestedFolder = noteId ? folders?.find((s) => s.id === suggestedFolders[noteId]) : undefined
  // a folder's page waits for the list; a folder that is gone shows Meetings
  const folderScreen = folderId && (folder ? <Folder key={folder.id} folder={folder} open={open} onUploaded={(id) => setSuggestedFolders((current) => ({ ...current, [id]: folder.id }))} /> : foldersFailed ? <div className="native-library"><ReadError className="library-empty" testId="folder-list-error" retry={retryFolders} /></div> : !folders ? <div className="native-folder"><StartRecording folderId={folderId} /><div className="native-library"><LoadingContent pending testId="meetings-loading" skeleton={<><div className="library-page-heading"><h1><span className="loading-bar" style={{ width: 140 }} /></h1></div><MeetingListLoading showFolders={false} /></>} /></div></div> : null)
  const screen = noteId ? <div className="home-note"><Note key={noteId} id={noteId} onSource={openSource} onTitleChange={setMeeting} at={jump?.id === noteId ? jump : undefined}
    onResumeRequested={resumeRequested ? () => { setResumeRequested(false); rememberRoute(route) } : undefined}
    folderSuggestion={suggestedFolder ? { folder: suggestedFolder, dismiss: () => dismissFolderSuggestion(noteId) } : undefined} /></div>
    : chatId !== undefined ? <ChatPage id={chatId} go={go} openSource={openSource} />
    : route === '/search' ? <MeetingSearch state={meetingSearch} change={setMeetingSearch} position={searchScroll} folders={folders} open={open} />
    : route === '/contacts' ? <ContactsPage />
    : route === '/shared-links' ? <SharedLinks /> : trash ? <Trash open={open} /> : folderScreen || <Home open={open} openSearch={openSearch} onCalendarGone={() => setCalendarRevision(n => n + 1)} openFolder={(id) => go(`/folder/${id}`)} agendaJump={agendaJump} searching={!!searching} />
  const mac = window.yogurt.platform === 'darwin'
  const startupError = !setup && setupFailed
  const launching = mac && !startupError && (!booted || holding)
  const boot = mac ? null : <BootScreen />
  const starting = !setup || !plan || holding
  const inWorkspace = !starting && ready
  const page = starting
    ? <><TitleBar />{startupError ? <ReadError testId="setup-read-error" retry={() => setSetupAttempt(n => n + 1)} /> : boot}</>
    : ready ? <Workspace agendaJump={agendaJump} makeRoomForAgenda={makeRoomForAgenda} calendarRevision={calendarRevision} route={route} meeting={meeting} folders={folders} go={go} back={history.current.length ? back : undefined} forward={future.current.length ? forward : undefined} search={openSearch} shortcuts={openShortcuts} dismissDialogs={dismissDialogs}
        collapsed={sidebarCollapsed} sidebarMotion={sidebarMotion} toggleSidebar={toggleSidebar}>{screen}</Workspace>
    : <><TitleBar />{setup.phase === 'checking' && firstRunDone ? boot : <Onboarding state={setup} plan={plan} onDone={() => setPlan({ intro: false, steps: [] })} />}</>
  return <AskRecordingWait value={recordingWait}>
    {mac && <MacLaunch active={launching} />}
    <div data-testid="app-shell" inert={launching || undefined} className={starting ? 'app-shell flex h-full flex-col bg-bg' : `app-shell h-full text-ink ${ready ? 'bg-transparent' : 'bg-bg'}`}>
      {page}
      {inWorkspace && settingsFocus !== undefined && <SettingsModal focus={settingsFocus} revision={settingsRevision} go={go} shortcuts={openShortcuts} onClose={() => setSettingsFocus(undefined)} />}
      {inWorkspace && searching && <Search onSearchAll={searchAll} recent={searchRecents} inSettings={settings} folder={folder} folders={folders} onOpen={open} onNavigate={go} onShortcuts={openShortcuts} onSettingsChange={() => setSettingsRevision((v) => v + 1)} onClose={() => setSearching(undefined)} sidebarCollapsed={sidebarCollapsed} onToggleSidebar={settings ? undefined : toggleSidebar} />}
      {inWorkspace && shortcuts && <Shortcuts onClose={() => setShortcuts(false)} />}
      {inWorkspace && <TrashToast go={go} route={route} />}
      {inWorkspace && <TrashLinkConfirm />}
    </div>
  </AskRecordingWait>
}

/** Keep the native traffic-light strip clear during setup; draggable, and the page's own colour so first run reads as one surface. */
function TitleBar() {
  return <div data-testid="titlebar" className="drag fixed inset-x-0 top-0 z-50 h-12" />
}
