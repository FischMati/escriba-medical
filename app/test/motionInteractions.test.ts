import { SettingsSelect } from '../src/renderer/src/components/SettingsKit'
import { Menu } from '@base-ui/react/menu'
import { Check, ICON_STROKE_WIDTH } from '../src/renderer/src/components/Icons'
import { renderToStaticMarkup } from 'react-dom/server'
import { App } from '../src/renderer/src/App'
import { afterEach, expect, it, vi } from 'vitest'
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { useDialogFocus } from '../src/renderer/src/useDialogFocus'
import { useMeetingDateJump } from '../src/renderer/src/meetingDateJump'
import { useSearchRecents } from '../src/renderer/src/useSearchRecents'
import { Search } from '../src/renderer/src/components/Search'
import { SearchFilter } from '../src/renderer/src/components/SearchFilter'
import { ChatPage } from '../src/renderer/src/screens/ChatPage'
import { MeetingSearch } from '../src/renderer/src/screens/MeetingSearch'
import { Ask } from '../src/renderer/src/components/Chat'
import { AskContext, scopeLabel } from '../src/renderer/src/components/AskContext'
import { AskConversation } from '../src/renderer/src/components/AskConversation'
import type { ConversationView, Folder, MeetingSearch as SearchRequest, MeetingSearchPage, SearchResult, WidgetView } from '../src/shared/types'
import { Workspace } from '../src/renderer/src/components/Workspace'
import { FoldersNav } from '../src/renderer/src/components/FoldersNav'
import { SettingsToggle } from '../src/renderer/src/components/SettingsToggle'
import { toasts, TrashToast, setToastDialog } from '../src/renderer/src/components/TrashToast'
import { NoteDate } from '../src/renderer/src/components/NoteDate'
import { InlineError } from '../src/renderer/src/components/InlineError'
import { Agenda } from '../src/renderer/src/components/Agenda'

vi.mock('react', async original => ({
  ...await original<typeof import('react')>(), useState: vi.fn(), useRef: vi.fn(), useEffect: vi.fn(), useLayoutEffect: vi.fn(),
  useCallback: (callback: unknown) => callback, useContext: vi.fn(), useId: () => 'fixture-menu',
}))
vi.mock('motion/react', async original => ({ ...await original<typeof import('motion/react')>(), useDragControls: () => ({ start: vi.fn() }) }))
vi.mock('react-dom', async original => ({ ...await original<typeof import('react-dom')>(), createPortal: (children: ReactNode) => children }))
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); vi.useRealTimers() })

// Exercise the component's handlers and state without starting Electron or a browser.
function renderer(component: () => ReactNode) {
  const states: unknown[] = [], refs: { current: unknown }[] = []
  return () => {
    // Handler fixtures skip animation unless a test supplies its own media query.
    if (!globalThis.window?.matchMedia) vi.stubGlobal('window', Object.assign(globalThis.window ?? {}, {
      matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    }))
    let state = 0, ref = 0
    vi.mocked(useState).mockImplementation((initial?: unknown): [unknown, (next: unknown) => void] => {
      const i = state++
      if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial
      return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next }]
    })
    vi.mocked(useRef).mockImplementation(initial => refs[ref++] ??= { current: initial })
    vi.mocked(useEffect).mockClear()
    vi.mocked(useLayoutEffect).mockClear()
    return component()
  }
}

it.each(['/chat', '/chat/saved'])('leaves Record on %s to the Chat page', route => {
  vi.stubGlobal('window', { yogurt: {} })
  const tree = renderer(() => Workspace({ route, go() {}, search() {}, shortcuts() {}, dismissDialogs() {}, collapsed: false, sidebarMotion: false, toggleSidebar() {}, children: null }))()
  expect(() => find(tree, 'StartRecording')).toThrow('Missing StartRecording')
})

it.each(['nav-home', 'nav-chat'])('allows Record immediately after Stop then %s, while guarding the replacement on the same page', nav => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(1_000)
  let route = '/note/first', changed!: (view: WidgetView | null) => void
  const stop = vi.fn()
  vi.stubGlobal('window', { yogurt: {
    meetings: { stop },
    widget: { state: () => new Promise(() => {}), onState: (cb: typeof changed) => { changed = cb; return () => {} } },
  } })
  const draw = renderer(() => Workspace({ route, go: next => { route = next }, search() {}, shortcuts() {}, dismissDialogs() {}, collapsed: false, sidebarMotion: false, toggleSidebar() {}, children: null }))
  draw()
  const cleanup = vi.mocked(useEffect).mock.calls[0][0]()
  try {
    changed({ kind: 'recording', meetingId: 'first', title: 'Planning', elapsedMs: 0, at: 0, note: null, crashed: false })
    let tree = draw()
    const click = { target: {}, preventDefault: vi.fn(), stopPropagation: vi.fn() }
    find(tree, 'workspace-actions').props.ref.current = { contains: (target: unknown) => target === click.target }
    find(tree, 'RecordingReturn').props.stop('first', true)
    tree = draw()
    clock.mockReturnValue(1_090)
    find(tree, 'workspace').props.onClickCapture(click)
    expect(click.preventDefault).toHaveBeenCalledOnce()
    find(tree, nav).props.onClick()
    tree = draw()
    click.preventDefault.mockClear(); click.stopPropagation.mockClear()
    find(tree, 'workspace').props.onClickCapture(click)
    expect(click.preventDefault).not.toHaveBeenCalled()
    expect(click.stopPropagation).not.toHaveBeenCalled()
    expect(stop).toHaveBeenCalledExactlyOnceWith('first')
  } finally { cleanup?.(); clock.mockRestore() }
})

it.each([false, true])('returns through a replaced dialog to the original opener (visible %s)', async keyboard => {
  class Target {
    isConnected = true
    focus = vi.fn()
    constructor(readonly dialog: Target | null = null) {}
    matches() { return keyboard }
    closest() { return this.dialog }
  }
  vi.stubGlobal('HTMLElement', Target)
  const opener = new Target(), palette = new Target(), field = new Target(palette), help = new Target()
  const doc = { activeElement: opener, body: new Target(), documentElement: new Target() }
  vi.stubGlobal('document', doc)
  function mount(popup: Target) {
    renderer(() => { useDialogFocus().popupRef(popup as unknown as HTMLDivElement); return null })()
    return vi.mocked(useEffect).mock.calls.at(-1)![0]() as () => void
  }
  const closePalette = mount(palette)
  doc.activeElement = field
  const closeHelp = mount(help)
  field.isConnected = false
  doc.activeElement = new Target(help)
  closePalette()
  await Promise.resolve()
  expect(opener.focus).not.toHaveBeenCalled()
  doc.activeElement = doc.body
  closeHelp()
  await Promise.resolve()
  expect(opener.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true, focusVisible: keyboard })
})

it.each([false, true])('springs folder positions within the list and respects reduced motion (%s)', reduced => {
  vi.stubGlobal('window', { matchMedia: () => ({ matches: reduced }) })
  const folders = [{ id: 'f1', name: 'Planning', icon: 'calendar' as const, color: 'violet' as const, count: 2, createdAt: 1 }]
  const nav = renderer(() => FoldersNav({ folders, route: '', go() {} }))()
  const group = find(nav, 'folder-reorder-list')
  expect(group.props).toMatchObject({ axis: 'y', layout: 'position', layoutRoot: true })
  const item = group.props.children[0]
  const row = find(renderer(() => item.type(item.props))(), 'sidebar-folder')
  expect(row.props.layout).toBe('position')
  expect(row.props.dragControls).toBeDefined()
  expect(row.props.onDragStart).toBeTypeOf('function')
  expect(row.props.transition).toEqual(reduced ? { duration: 0 } : { type: 'spring', stiffness: 520, damping: 42 })
})

const folder: Folder = { id: 'f', name: 'Planning', icon: 'folder', color: 'default', count: 0, createdAt: 1 }

it('moves New folder to the heading on creation and back to the row after the last deletion', () => {
  let folders: Folder[] = []
  const render = renderer(() => FoldersNav({ folders, route: '', go() {} }))
  const emptyRow = () => {
    const tree = render()
    expect(() => find(find(tree, 'workspace-folder-header'), 'folder-create')).toThrow('Missing folder-create')
    const row = find(find(tree, 'folder-reorder-list'), 'folder-create')
    expect(row.type).toBe('button')
    expect(row.props.children[1].props.children).toBe('New folder')
    return row
  }
  emptyRow().props.onClick()
  find(render(), 'FolderName').props.onDone(folder)
  folders = [folder]
  const tree = render()
  const nav = find(tree, 'sidebar-folders')
  const [heading, tooltip] = find(nav, 'workspace-folder-header').props.children
  expect(heading.type).toBe('h2')
  const toggle = find(heading, 'workspace-folders-toggle').props
  expect(toggle['aria-label']).toBe('Folders')
  expect(toggle.children[0].props.children).toBe('Folders')
  expect(toggle.title).toBeUndefined()
  const plus = find(tooltip, 'folder-create').props
  expect(plus['aria-label']).toBe('New folder')
  expect(plus.title).toBeUndefined()
  expect(find(tooltip, 'ActionTooltipPopup').props.label).toBe(plus['aria-label'])
  const list = find(nav, 'folder-reorder-list')
  expect(() => find(list, 'folder-create')).toThrow('Missing folder-create')
  list.props.children[0].props.onDelete()
  find(render(), 'DeleteFolder').props.onDone(true)
  folders = []
  emptyRow()
})

it.each([
  { input: 'mouse', refreshFirst: true }, { input: 'mouse', refreshFirst: false },
  { input: 'keyboard', refreshFirst: true }, { input: 'keyboard', refreshFirst: false },
])('focuses the created folder and the restored empty row after $input activation (list refresh first $refreshFirst)', ({ input, refreshFirst }) => {
  let folders: Folder[] = [], route = ''
  const created = { focus: vi.fn() }, empty = { focus: vi.fn() }
  const render = renderer(() => FoldersNav({ folders, route, go: next => { route = next } }))
  const commit = () => {
    const tree = render()
    const list = find(tree, 'folder-reorder-list')
    list.props.ref.current = { querySelector: (selector: string) => {
      if (selector === '[aria-current="page"]' && folders.some(f => route === `/folder/${f.id}`)) return created
      if (selector === ':scope > .workspace-nav' && !folders.length) return empty
      return null
    } }
    for (const [effect] of vi.mocked(useEffect).mock.calls) effect()
    return tree
  }
  find(commit(), 'folder-create').props.onClick({ detail: input === 'keyboard' ? 0 : 1 })
  const save = find(commit(), 'FolderName').props.onDone
  if (refreshFirst) { folders = [folder]; commit() }
  expect(created.focus).not.toHaveBeenCalled()
  save(folder)
  commit()
  folders = [folder]
  const list = find(commit(), 'folder-reorder-list')
  expect(created.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true })
  list.props.children[0].props.onDelete()
  const remove = find(commit(), 'DeleteFolder').props.onDone
  if (refreshFirst) { folders = []; commit() }
  expect(empty.focus).not.toHaveBeenCalled()
  remove(true)
  commit()
  folders = []
  commit()
  expect(empty.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true })
})

it.each(['ltr', 'rtl'])('tracks only the captured pointer and saves the last width on release or interruption (%s)', dir => {
  const save = vi.fn()
  const win = Object.assign(new EventTarget(), { localStorage: { getItem: () => '300', setItem: save } })
  vi.stubGlobal('window', win)
  const render = renderer(() => Workspace({ route: '', go() {}, search() {}, shortcuts() {}, dismissDialogs() {}, collapsed: false, sidebarMotion: true, toggleSidebar() {}, children: null }))
  const tree = render()
  const gap = { dataset: {}, style: { setProperty: vi.fn() } }
  find(tree, 'workspace-sidebar-gap').props.ref.current = gap
  const cleanup = vi.mocked(useLayoutEffect).mock.calls.at(-1)![0]() as () => void
  const edge = Object.assign(new EventTarget(), {
    ariaValueNow: '300', matches: () => dir === 'rtl', focus: vi.fn(),
    setPointerCapture: vi.fn(), hasPointerCapture: () => true, releasePointerCapture: vi.fn(),
  })
  const down = () => find(render(), 'sidebar-resize').props.onPointerDown({ currentTarget: edge, isPrimary: true, button: 0, pointerId: 1, clientX: 500, preventDefault() {} })
  const send = (type: string, by: number, pointerId = 1) => edge.dispatchEvent(Object.assign(new Event(type), { pointerId, clientX: 500 + by * (dir === 'rtl' ? -1 : 1) }))
  down()
  send('pointermove', 100, 2)
  send('lostpointercapture', 0, 2)
  expect(gap.style.setProperty).not.toHaveBeenCalled()
  send('pointermove', 400)
  expect(edge.ariaValueNow).toBe('320')
  send('pointermove', 10)
  expect(gap.style.setProperty).toHaveBeenLastCalledWith('--sidebar-width', '310px')
  expect(save).not.toHaveBeenCalled()
  send('pointerup', 5)
  expect(save).toHaveBeenCalledExactlyOnceWith('workspace.sidebarWidth', '305')
  expect(find(render(), 'sidebar-resize').props['aria-valuenow']).toBe(305)
  expect(gap.dataset).not.toHaveProperty('resizing')
  for (const stop of [() => send('lostpointercapture', 0), () => win.dispatchEvent(new Event('blur')), cleanup]) {
    down()
    send('pointermove', -20)
    const last = edge.ariaValueNow
    stop()
    send('pointermove', -250)
    expect(edge.ariaValueNow).toBe(last)
    expect(save).toHaveBeenLastCalledWith('workspace.sidebarWidth', last)
    expect(gap.dataset).not.toHaveProperty('resizing')
  }
})

it.each(['ltr', 'rtl'])('peeks after a 100ms dwell within the leading 16px below the titlebar (%s)', dir => {
  vi.useFakeTimers()
  vi.stubGlobal('document', { documentElement: { dir }, activeElement: {}, querySelector: () => null })
  vi.stubGlobal('window', { innerWidth: 720 })
  const go = vi.fn()
  const render = renderer(() => Workspace({ route: '', go, search() {}, shortcuts() {}, dismissDialogs() {}, collapsed: true, sidebarMotion: false, toggleSidebar() {}, children: null }))
  const content = () => find(render(), 'workspace-content').props
  const panel = () => find(render(), 'workspace-sidebar').props
  const pointer = { target: { closest: () => null }, clientX: dir === 'rtl' ? 708 : 12, clientY: 52, pointerType: 'mouse', buttons: 0 }
  for (const event of [
    { ...pointer, clientX: dir === 'rtl' ? 703 : 16 }, { ...pointer, clientY: 51 },
    { ...pointer, pointerType: 'touch' }, { ...pointer, pointerType: 'pen' }, { ...pointer, buttons: 1 },
    { ...pointer, target: { closest: () => ({ tagName: 'BUTTON' }) } },
  ]) {
    content().onPointerMoveCapture(pointer)
    content().onPointerMoveCapture(event)
    vi.runAllTimers()
    expect(panel().inert).toBe(true)
  }
  for (const cancel of ['onPointerLeave', 'onPointerDownCapture', 'onPointerCancel', 'onWheelCapture']) {
    content().onPointerMoveCapture(pointer)
    vi.advanceTimersByTime(40)
    content()[cancel]()
    vi.runAllTimers()
    expect(panel().inert).toBe(true)
  }
  const bar = () => find(render(), 'workspace-window-bar').props
  bar().onPointerEnter()
  vi.runAllTimers()
  expect(panel().inert).toBe(true)
  content().onPointerMoveCapture(pointer)
  vi.advanceTimersByTime(75)
  content().onPointerMoveCapture({ ...pointer, clientX: dir === 'rtl' ? 704 : 15 })
  vi.advanceTimersByTime(24)
  expect(panel().inert).toBe(true)
  vi.advanceTimersByTime(1)
  expect(panel().inert).toBe(false)
  panel().onPointerLeave()
  panel().onPointerEnter()
  vi.runAllTimers()
  expect(panel().inert).toBe(false)
  expect(find(render(), 'workspace').props.onPointerMoveCapture).toBeUndefined()
  panel().onPointerLeave()
  vi.advanceTimersByTime(79)
  expect(panel().inert).toBe(false)
  vi.advanceTimersByTime(1)
  expect(panel().inert).toBe(true)
  content().onPointerMoveCapture(pointer)
  vi.runAllTimers()
  find(render(), 'nav-chat').props.onClick()
  expect(go).toHaveBeenCalledWith('/chat')
  expect(panel().inert).toBe(true)
})

it('peeks on a deliberate Show sidebar hover', () => {
  vi.useFakeTimers()
  const querySelector = vi.fn()
  vi.stubGlobal('document', { activeElement: {}, querySelector })
  const render = renderer(() => Workspace({ route: '', go() {}, search() {}, shortcuts() {}, dismissDialogs() {}, collapsed: true, sidebarMotion: true, toggleSidebar() {}, children: null }))
  const button = () => find(render(), 'sidebar-expand').props
  const panel = () => find(render(), 'workspace-sidebar').props
  const mouse = { pointerType: 'mouse', buttons: 0 }
  for (const event of [{ ...mouse, pointerType: 'touch' }, { ...mouse, pointerType: 'pen' }, { ...mouse, buttons: 1 }]) {
    button().onPointerEnter(event)
    vi.runAllTimers()
    expect(panel().inert).toBe(true)
  }
  for (const stop of ['onPointerLeave', 'onPointerDown', 'onPointerCancel']) {
    button().onPointerEnter(mouse)
    vi.advanceTimersByTime(100)
    button()[stop]()
    vi.runAllTimers()
    expect(panel().inert).toBe(true)
  }
  querySelector.mockReturnValueOnce({})
  button().onPointerEnter(mouse)
  vi.runAllTimers()
  expect(panel().inert).toBe(true)
  button().onPointerEnter(mouse)
  vi.advanceTimersByTime(179)
  expect(panel().inert).toBe(true)
  vi.advanceTimersByTime(1)
  expect(panel().inert).toBe(false)
})

it.each([
  { dir: 'ltr', crossing: 25 }, { dir: 'ltr', crossing: 450 }, { dir: 'rtl', crossing: 450 },
])('keeps a button peek through a $crossing ms crossing in $dir and closes on the page', ({ dir, crossing }) => {
  vi.useFakeTimers()
  vi.stubGlobal('document', { documentElement: { dir }, activeElement: {}, querySelector: () => null })
  vi.stubGlobal('window', { innerWidth: 720 })
  const render = renderer(() => Workspace({ route: '', go() {}, search() {}, shortcuts() {}, dismissDialogs() {}, collapsed: true, sidebarMotion: true, toggleSidebar() {}, children: null }))
  const props = (name: string) => find(render(), name).props
  const move = (clientX: number, clientY: number) => props('workspace').onPointerMoveCapture({ clientX, clientY })
  props('workspace-sidebar').ref.current = { offsetLeft: dir === 'rtl' ? 512 : 0, offsetWidth: 208, offsetTop: 0, contains: () => false }
  props('sidebar-expand').ref.current = { getBoundingClientRect: () => ({ left: 88, right: 116 }) }
  props('sidebar-expand').onPointerEnter({ pointerType: 'mouse', buttons: 0 })
  vi.advanceTimersByTime(180)
  expect(props('workspace-sidebar').inert).toBe(false)

  // Cross the native title bar beyond the 124px window bar before entering the moving panel.
  props('workspace-window-bar').onPointerLeave()
  move(150, 47)
  vi.advanceTimersByTime(crossing)
  expect(props('workspace-sidebar').inert).toBe(false)
  move(dir === 'rtl' ? 550 : 170, 64)
  vi.advanceTimersByTime(100)
  expect(props('workspace-sidebar').inert).toBe(false)
  props('workspace-sidebar').onPointerEnter()

  // Native window chrome can interrupt renderer events on the way back to the button.
  props('workspace').onPointerLeave()
  vi.advanceTimersByTime(300)
  expect(props('workspace-sidebar').inert).toBe(false)
  props('workspace').onPointerEnter()
  move(101, 27)
  vi.advanceTimersByTime(100)
  expect(props('workspace-sidebar').inert).toBe(false)

  // Re-entering cancels dismissal. Further moves on the page don't extend its 80ms delay.
  move(350, 110)
  vi.advanceTimersByTime(50)
  move(dir === 'rtl' ? 550 : 170, 110)
  vi.advanceTimersByTime(100)
  expect(props('workspace-sidebar').inert).toBe(false)
  move(350, 110)
  vi.advanceTimersByTime(79)
  move(365, 110)
  expect(props('workspace-sidebar').inert).toBe(false)
  vi.advanceTimersByTime(1)
  expect(props('workspace-sidebar').inert).toBe(true)
})

it.each(['edge', 'button'])('keeps a %s peek open across the titlebar and docks directly from it', trigger => {
  vi.useFakeTimers()
  vi.stubGlobal('document', { documentElement: { dir: 'ltr' }, activeElement: {}, querySelector: () => null })
  let collapsed = true
  const toggleSidebar = vi.fn()
  const render = renderer(() => Workspace({ route: '', go() {}, search() {}, shortcuts() {}, dismissDialogs() {}, collapsed, sidebarMotion: true, toggleSidebar, children: null }))
  const panel = () => find(render(), 'workspace-sidebar')
  const mouse = { pointerType: 'mouse', buttons: 0 }
  if (trigger === 'button') find(render(), 'sidebar-expand').props.onPointerEnter(mouse)
  else find(render(), 'workspace-content').props.onPointerMoveCapture({ ...mouse, target: { closest: () => null }, clientX: 12, clientY: 200 })
  vi.runAllTimers()
  panel().props.onPointerLeave()
  find(render(), 'workspace-window-bar').props.onPointerEnter()
  vi.runAllTimers()
  expect(panel().props.inert).toBe(false)
  const footer = find(panel(), 'workspace-sidebar-footer')
  expect(find(footer, 'CornerMenu').props.visible).toBe(true)
  find(render(), 'sidebar-expand').props.onClick({ detail: 1 })
  expect(toggleSidebar).toHaveBeenCalledExactlyOnceWith(true)
  // The panel stays exposed even before the parent commits its docked width.
  expect(panel().props.inert).toBe(false)
  collapsed = false
  expect(panel().props.inert).toBe(false)
  expect(find(render(), 'workspace').props['data-peeking']).toBe(false)
  expect(find(render(), 'sidebar-collapse').props.onPointerEnter).toBeUndefined()
})

it('opens a keyboard peek, respects a child menu and returns Escape focus to its opener', () => {
  const opener = { isConnected: true, focus: vi.fn() }
  const search = { focus: vi.fn() }, listeners = new Map<string, Function>()
  const querySelector = vi.fn()
  vi.stubGlobal('document', { activeElement: opener, querySelector, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('window', { addEventListener: (name: string, fn: Function) => listeners.set(name, fn), removeEventListener() {} })
  const render = renderer(() => Workspace({ route: '', go() {}, search() {}, shortcuts() {}, dismissDialogs() {}, collapsed: true, sidebarMotion: false, toggleSidebar() {}, children: null }))
  find(render(), 'sidebar-expand').props.onKeyDown({ key: 'ArrowDown', preventDefault() {} })
  const tree = render(), panel = find(tree, 'workspace-sidebar').props
  expect(panel.inert).toBe(false)
  expect(find(tree, 'sidebar-expand').props['aria-expanded']).toBe(true)
  panel.ref.current = { querySelector: () => search, contains: () => false }
  const cleanup = vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.includes('keyboard'))![0]() as () => void
  expect(search.focus).toHaveBeenCalledWith({ preventScroll: true })
  querySelector.mockReturnValueOnce({})
  const escape = { key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() }
  listeners.get('keydown')!(escape)
  expect(escape.preventDefault).not.toHaveBeenCalled()
  listeners.get('keydown')!(escape)
  expect(find(render(), 'workspace-sidebar').props.inert).toBe(true)
  expect(opener.focus).toHaveBeenCalledWith({ preventScroll: true })
  cleanup()
})

it('remembers the folders disclosure and opens a newly created folder even from a closed section', () => {
  const stored = new Map<string, string>()
  vi.stubGlobal('window', { localStorage: { getItem: (key: string) => stored.get(key), setItem: (key: string, value: string) => stored.set(key, value) } })
  const go = vi.fn()
  const mount = () => renderer(() => FoldersNav({ folders: [folder], route: '', go }))
  let render = mount()
  const toggle = () => find(render(), 'workspace-folders-toggle').props
  const panel = () => find(render(), toggle()['aria-controls']).props
  const caret = () => find(render(), 'workspace-folder-caret')
  const openCaret = caret()
  expect(openCaret.type).toBe('svg')
  expect(toggle()['aria-expanded']).toBe(true)
  toggle().onClick()
  expect(caret().type).toBe(openCaret.type)
  expect(caret().props.children.props.d).toBe(openCaret.props.children.props.d)
  render = mount()
  expect(toggle()['aria-expanded']).toBe(false)
  expect(panel().inert).toBe(true)
  const create = () => find(find(render(), 'workspace-folder-header'), 'folder-create').props.onClick()
  create()
  find(render(), 'FolderName').props.onDone()
  expect(toggle()['aria-expanded']).toBe(false)
  expect(go).not.toHaveBeenCalled()
  create()
  find(render(), 'FolderName').props.onDone({ id: 'new' })
  expect(go).toHaveBeenCalledExactlyOnceWith('/folder/new')
  render = mount()
  expect(toggle()['aria-expanded']).toBe(true)
  expect(panel().inert).toBe(false)
})

it.each([0, 1, 99, 100, 1234])('labels a sidebar folder by name alone with %i meetings', count => {
  vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
  const folders = [{ id: 'f', name: 'Planning', count, icon: 'folder' as const, color: 'default' as const, createdAt: 1 }]
  const nav = renderer(() => FoldersNav({ folders, route: '/folder/f', go() {} }))()
  const item = find(nav, 'folder-reorder-list').props.children[0]
  const row = renderer(() => item.type(item.props))()
  const opener = find(row, 'sidebar-folder-open').props
  expect(opener).toMatchObject({ 'aria-current': 'page', 'aria-label': 'Planning', title: 'Planning' })
  expect(opener.children[1].props.children).toBe('Planning')
  expect(opener['aria-description']).toBeUndefined()
  expect(() => find(row, 'sidebar-folder-count')).toThrow('Missing sidebar-folder-count')
  expect(find(row, 'sidebar-folder-more').props['aria-haspopup']).toBe('menu')
})

it.each(['button', 'right-click', 'keyboard'])('opens the same folder actions via %s', method => {
  vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
  const folders = [{ id: 'f', name: 'Planning', count: 1, icon: 'folder' as const, color: 'default' as const, createdAt: 1 }]
  const nav = renderer(() => FoldersNav({ folders, route: '', go() {} }))()
  const item = find(nav, 'folder-reorder-list').props.children[0]
  const render = renderer(() => item.type(item.props))
  const row = find(render(), 'sidebar-folder')
  const opener = find(row, 'sidebar-folder-open').props
  if (method === 'button') {
    const more = find(row, 'sidebar-folder-more')
    expect(more.type).toBe('button')
    expect(more.props.tabIndex).not.toBe(-1)
    more.props.onClick({ detail: 1 })
  } else if (method === 'right-click') opener.onContextMenu({ preventDefault() {} })
  else opener.onKeyDown({ key: 'F10', shiftKey: true, preventDefault() {} })
  const result = render()
  expect(find(result, 'sidebar-folder-more').props['aria-expanded']).toBe(true)
  const menu = find(result, 'sidebar-folder-menu')
  for (const action of ['appearance', 'rename', 'up', 'down', 'delete']) {
    expect(find(menu, 'sidebar-folder-' + action).props.role).toBe('menuitem')
  }
})

function find(node: ReactNode, testId: string): ReactElement<any> {
  const visit = (value: ReactNode): ReactElement<any> | undefined => {
    if (Array.isArray(value)) return value.map(visit).find(Boolean)
    if (!value || typeof value !== 'object' || !('props' in value)) return
    const element = value as ReactElement<any>
    if ((typeof element.type === 'function' && element.type.name === testId) || element.props['data-testid'] === testId || element.props.id === testId || element.props['aria-label'] === testId || element.props.className === testId) return element
    return visit([element.props.children, element.props.content])
  }
  const result = visit(node)
  if (!result) throw new Error(`Missing ${testId}`)
  return result
}


afterEach(() => { vi.mocked(toasts.add).mockRestore?.() })

function watchRetryToast() {
  return vi.spyOn(toasts, 'add').mockReturnValue('test-toast')
}

it.each([
  ['darwin', true, true, 'pill', 'both'], ['darwin', false, true, 'notch', 'dock'], ['darwin', true, false, 'notch', 'both'],
  ['darwin', true, false, 'pill', 'both'], ['darwin', false, false, 'pill', 'dock'],
  ['darwin', false, false, 'off', 'dock'], ['darwin', true, false, 'off', 'both'], ['darwin', true, false, 'off', 'menu-bar'],
  ['darwin', false, false, 'off', 'none'], ['darwin', false, true, 'notch', 'none'],
  ['win32', true, false, 'pill', 'both'], ['win32', false, false, 'off', 'dock'],
  ['linux', true, false, 'off', 'both'], ['linux', false, false, 'pill', 'dock'],
] as const)('offers the supported recording indicators on %s (menu bar %s, notch %s, setting %s, visibility %s)', async (os, showInMenuBar, notchAvailable, recordingIndicator, appVisibility) => {
  const { Settings } = await import('../src/renderer/src/screens/Settings')
  const settings = { get: async () => ({ showInMenuBar, notchAvailable, recordingIndicator, appVisibility }) }
  vi.stubGlobal('window', { yogurt: { os, settings, capabilities: {} } })
  const draw = renderer(() => Settings({ revision: 17 }))
  draw()
  vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.includes(17))![0]()
  await Promise.resolve()
  const tree = draw(), select = find(tree, 'recording-indicator')
  const options = select.props.items
  expect(options.map((o: any) => o.value)).toEqual(notchAvailable ? ['pill', 'notch', 'off'] : ['pill', 'off'])
  expect(select.props.value).toBe(recordingIndicator === 'notch' && !notchAvailable ? 'pill' : recordingIndicator)
  expect(options.at(-1).disabled).not.toBe(true)
  const hint = renderToStaticMarkup(find(tree, select.props['aria-describedby']))
  expect(hint).toContain(os === 'darwin' && (appVisibility === 'both' || appVisibility === 'dock') ? 'When off, the Dock icon shows you’re recording.'
    : os === 'win32' ? 'When off, the taskbar icon shows you’re recording.' : 'Appears while you record with Yogurt in the background.')
  expect(hint.includes('The Notch option uses your MacBook’s built-in screen.')).toBe(os === 'darwin' && (notchAvailable || recordingIndicator === 'notch'))
})

it('gives a library read failure a quiet message and keeps its working retry', async () => {
  const { LibraryEmpty } = await import('../src/renderer/src/screens/Home')
  const props = { testId: 'past-empty', title: 'Your notes will show up here', description: 'Record a meeting.', icon: null }
  const retry = vi.fn()
  const normal = LibraryEmpty(props)
  const error = LibraryEmpty({ ...props, retry })
  const { ReadError } = await import('../src/renderer/src/components/InlineError')
  expect(error.type).toBe(ReadError)
  const failed = ReadError(error.props)
  expect(find(normal, 'empty-tile')).toBeTruthy()
  expect(failed.props.role).toBe('alert')
  expect(() => find(failed, 'empty-tile')).toThrow()
  find(failed, 'workspace-button').props.onClick()
  expect(retry).toHaveBeenCalledOnce()
})

it('uses the standard secondary button for inline recovery', () => {
  const retry = vi.fn()
  const row = InlineError({ testId: 'read-error', retry })
  const button = find(row, 'workspace-button')
  expect(button.type).toBe('button')
  button.props.onClick()
  expect(retry).toHaveBeenCalledOnce()
})

it('keeps a failed preference actionable when another preference saves', async () => {
  const { Settings } = await import('../src/renderer/src/screens/Settings')
  const toast = watchRetryToast()
  const close = vi.spyOn(toasts, 'close').mockImplementation(() => {})
  const reminder = vi.fn().mockRejectedValueOnce(new Error('read only')).mockResolvedValue(undefined)
  const settings = { get: async () => ({ myName: 'Meeting host', recordingReminder: true, theme: 'system' }), setRecordingReminder: reminder, setTheme: vi.fn().mockResolvedValue(undefined) }
  vi.stubGlobal('window', { yogurt: { settings, capabilities: {} } })
  try {
    let focus = 'notifications'
    const draw = renderer(() => Settings({ revision: 17, focus }))
    draw()
    vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.includes(17))![0]()
    await Promise.resolve()
    find(draw(), 'recording-reminder-toggle').props.onClick()
    await vi.waitFor(() => expect(toast).toHaveBeenCalled())
    const failed = toast.mock.lastCall![0]
    close.mockClear()
    focus = 'general'
    find(draw(), 'settings-theme').props.onValueChange('light')
    await vi.waitFor(() => expect(settings.setTheme).toHaveBeenCalledWith('light'))
    expect(close).not.toHaveBeenCalledWith(failed.id)
    await (failed.actionProps!.onClick as Function)()
    expect(reminder.mock.calls).toEqual([[false], [false]])
  } finally { close.mockRestore() }
})

it.each([false, true])('retries the last requested AI access setting (reopen Settings: %s)', async reopen => {
  const { Settings } = await import('../src/renderer/src/screens/Settings')
  const toast = watchRetryToast()
  let saved = { enabled: true, command: 'test', clients: [] }
  let reject!: (reason: Error) => void
  const set = vi.fn(async (enabled: boolean) => (saved = { ...saved, enabled }))
    .mockImplementationOnce(() => new Promise((_, no) => { reject = no }))
  vi.stubGlobal('window', { yogurt: { capabilities: {}, mcp: { status: async () => saved, onClients: () => () => {}, set } } })
  const panel = find(renderer(() => Settings({ focus: 'connections' }))(), 'AiApps')
  const mount = async () => {
    const render = renderer(() => (panel.type as Function)(panel.props))
    render()
    const cleanups = vi.mocked(useEffect).mock.calls.map(([effect]) => effect())
    await Promise.resolve()
    return { render, unmount: () => cleanups.forEach(cleanup => cleanup?.()) }
  }
  let view = await mount()
  let toggleProps: any
  const drawToggle = renderer(() => SettingsToggle(toggleProps))
  const toggle = () => {
    toggleProps = find(view.render(), 'ai-apps-toggle').props
    return (drawToggle() as ReactElement<any>).props
  }
  const pending = toggle().onClick()
  expect(toggle()['aria-checked']).toBe(false)
  expect(toggle().disabled).toBe(true)
  reject(new Error('write failed'))
  await pending
  expect(toggle()['aria-checked']).toBe(true)
  expect(() => find(view.render(), 'ai-apps-retry')).toThrow('Missing')
  const notice = toast.mock.lastCall?.[0]
  expect(notice).toMatchObject({ title: "Couldn't save your changes", timeout: 0, actionProps: { children: 'Try again' } })
  if (reopen) {
    view.unmount()
    view = await mount()
    expect(toggle()['aria-checked']).toBe(true)
  }
  try {
    await (notice!.actionProps!.onClick as Function)()
    expect(toggle()['aria-checked']).toBe(false)
    expect(set.mock.calls).toEqual([[false], [false]])
  } finally { view.unmount() }
})

it('offers letting AI apps make changes only once they can read, off until turned on', async () => {
  const { Settings } = await import('../src/renderer/src/screens/Settings')
  let saved = { enabled: false, changes: false, command: 'test', clients: [] as string[] }
  const setChanges = vi.fn(async (changes: boolean) => (saved = { ...saved, changes }))
  vi.stubGlobal('window', { yogurt: { capabilities: {}, mcp: { status: async () => saved, onClients: () => () => {}, set: vi.fn(), setChanges } } })
  const panel = find(renderer(() => Settings({ focus: 'connections' }))(), 'AiApps')
  const mount = async () => {
    const render = renderer(() => (panel.type as Function)(panel.props))
    render()
    vi.mocked(useEffect).mock.calls.map(([effect]) => effect())
    await Promise.resolve()
    return render
  }
  let render = await mount()
  expect(() => find(render(), 'ai-apps-changes-toggle')).toThrow('Missing')
  saved = { ...saved, enabled: true }
  render = await mount()
  const toggle = () => find(render(), 'ai-apps-changes-toggle').props
  expect(toggle()['aria-checked']).toBe(false)
  await toggle().onClick()
  expect(setChanges).toHaveBeenCalledWith(true)
  expect(toggle()['aria-checked']).toBe(true)
})

it.each([false, true])('opens a pending command-search question as a draft when recording prevents an answer (Meta: %s)', async metaKey => {
  vi.stubGlobal('document', { activeElement: null })
  vi.stubGlobal('HTMLButtonElement', class {})
  const draft = vi.fn().mockResolvedValue(undefined), onNavigate = vi.fn()
  const conversations = { current: async () => 'draft-id', ask: async () => ({ waitsForMeeting: true }), draft }
  vi.stubGlobal('window', { yogurt: { capabilities: { calendar: false }, conversations } })
  const render = renderer(() => Search({ onSearchAll() {}, onOpen() {}, onNavigate, onSettingsChange() {}, onShortcuts() {}, onClose() {}, sidebarCollapsed: false, onToggleSidebar() {} }))
  find(render(), 'search-input').props.onChange({ target: { value: 'What did we decide?' } })
  find(render(), 'search').props.onKeyDown({ key: 'Enter', metaKey, nativeEvent: {}, preventDefault() {} })
  await vi.waitFor(() => expect(onNavigate).toHaveBeenCalledExactlyOnceWith('/chat/draft-id'))
  expect(draft).toHaveBeenCalledExactlyOnceWith('draft-id', 'What did we decide?')
})

it.each([
  ['General', '/settings'], ['Notifications', '/settings/notifications'], ['Recording & notes', '/settings/recording'],
  ['Connections', '/settings/connections'], ['Shared links', '/settings/shared-links'], ['Storage & backup', '/settings/storage'],
])('opens Settings: %s from the palette inside Settings with Enter', async (name, route) => {
  vi.useFakeTimers()
  vi.stubGlobal('document', { activeElement: null })
  vi.stubGlobal('HTMLButtonElement', class {})
  vi.stubGlobal('window', { yogurt: { capabilities: {}, search: { query: async () => [] } } })
  const onNavigate = vi.fn()
  const draw = renderer(() => Search({ onSearchAll() {}, inSettings: true, onOpen() {}, onNavigate, onSettingsChange() {}, onShortcuts() {}, onClose() {}, sidebarCollapsed: false }))
  find(draw(), 'search-input').props.onChange({ target: { value: name } })
  draw()
  vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.length === 7)![0]()
  await vi.runAllTimersAsync()
  const tree = draw()
  const id = route === '/settings' ? 'general' : route.split('/').pop()
  expect(find(find(tree, 'command-settings-' + id), 'command-label').props.children[0]).toBe(name)
  find(tree, 'search').props.onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() {} })
  expect(onNavigate).toHaveBeenCalledExactlyOnceWith(route)
})

it.each(['', 'settings'])('keeps Settings sections out of workspace search for %j', async q => {
  vi.useFakeTimers()
  vi.stubGlobal('document', { activeElement: null })
  vi.stubGlobal('window', { yogurt: { capabilities: {}, search: { query: async () => [] } } })
  const draw = renderer(() => Search({ onSearchAll() {}, onOpen() {}, onNavigate() {}, onSettingsChange() {}, onShortcuts() {}, onClose() {}, sidebarCollapsed: false }))
  find(draw(), 'search-input').props.onChange({ target: { value: q } })
  draw()
  vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.length === 7)![0]()
  await vi.runAllTimersAsync()
  const tree = draw()
  for (const section of ['general', 'notifications', 'recording', 'connections', 'storage', 'beta']) {
    expect(() => find(tree, 'command-settings-' + section)).toThrow()
  }
  expect(find(tree, 'command-settings')).toBeDefined()
})

it.each([false, true])('keeps the empty Beta section out of search (inside Settings: %s)', async inSettings => {
  vi.useFakeTimers()
  vi.stubGlobal('document', { activeElement: null })
  vi.stubGlobal('window', { yogurt: { capabilities: {}, search: { query: async () => [] } } })
  const draw = renderer(() => Search({ onSearchAll() {}, inSettings, onOpen() {}, onNavigate() {}, onSettingsChange() {}, onShortcuts() {}, onClose() {}, sidebarCollapsed: false }))
  find(draw(), 'search-input').props.onChange({ target: { value: 'Beta' } })
  draw()
  vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.length === 7)![0]()
  await vi.runAllTimersAsync()
  expect(() => find(draw(), 'command-settings-beta')).toThrow()
})

it.each([
  { q: 'Tell speakers apart', inSettings: false, id: 'recording', group: 'Settings' },
  { q: 'dictation', inSettings: false, id: 'dictation', group: 'Settings' },
  { q: 'Notifications', inSettings: false, id: 'notifications', group: 'Settings' },
  { q: 'granola', inSettings: false, id: 'import', group: 'Settings' },
  { q: 'import', inSettings: false, id: 'import', group: 'Settings' },
  { q: 'calendar', inSettings: false, id: 'connections', group: 'Settings' },
  { q: 'ai apps', inSettings: false, id: 'connections', group: 'Settings' },
  { q: 'dictation', inSettings: true, id: 'dictation', group: 'Go to' },
])('ranks Settings › $id for "$q" against meeting titles (inside Settings $inSettings)', async ({ q, inSettings, id, group }) => {
  vi.useFakeTimers()
  vi.stubGlobal('document', { activeElement: null })
  vi.stubGlobal('HTMLButtonElement', class {})
  const meetings = [{ meetingId: 'm1', title: 'Dictation and calendar import review', startedAt: 1000, parts: [], attendees: [], preview: '' }]
  vi.stubGlobal('window', { yogurt: { capabilities: {}, search: { query: async () => meetings } } })
  const onOpen = vi.fn(), onNavigate = vi.fn()
  const draw = renderer(() => Search({ onSearchAll() {}, inSettings, onOpen, onNavigate, onSettingsChange() {}, onShortcuts() {}, onClose() {}, sidebarCollapsed: false }))
  find(draw(), 'search-input').props.onChange({ target: { value: q } })
  draw()
  vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.length === 7)![0]()
  await vi.runAllTimersAsync()
  const tree = draw()
  const markup = renderToStaticMarkup(find(tree, 'search-results'))
  const leading = q === 'calendar' ? ['search-m1', 'command-settings-' + id] : ['command-settings-' + id, 'search-m1']
  expect([...markup.matchAll(/\bid="([^"]+)"[^>]*\brole="option"/g)].map(match => match[1])).toEqual([...leading, 'command-all-meetings'])
  expect([...markup.matchAll(/class="command-section">([^<]+)</g)].map(match => match[1])).toEqual(q === 'calendar' ? ['Meetings', group] : [group, 'Meetings'])
  expect(find(tree, 'search-input').props['aria-activedescendant']).toBe(leading[0])
  find(tree, 'search').props.onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() {} })
  if (q === 'calendar') {
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('m1')
    expect(onNavigate).not.toHaveBeenCalled()
  } else {
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith(id === 'general' ? '/settings' : '/settings/' + id)
    expect(onOpen).not.toHaveBeenCalled()
  }
})

it.each([
  [true, 'December 12', new Date(2026, 11, 12), 2025],
  [false, 'December 12', new Date(2026, 11, 12), 2025],
  [false, 'November 11, 2025', new Date(2025, 10, 11), 2025],
] as const)('opens the requested day with or without Agenda (calendar %s, query %s)', async (calendar, query, target, filterYear) => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 10, 14, 12))
  vi.stubGlobal('document', { activeElement: null })
  vi.stubGlobal('HTMLButtonElement', class {})
  vi.stubGlobal('window', { yogurt: { capabilities: { calendar }, search: { query: vi.fn().mockResolvedValue([]) } } })
  const onNavigate = vi.fn()
  const render = renderer(() => Search({ onSearchAll() {}, onOpen() {}, onNavigate, onSettingsChange() {}, onShortcuts() {}, onClose() {}, sidebarCollapsed: false, onToggleSidebar() {} }))
  find(render(), 'search-input').props.onChange({ target: { value: query } })
  render()
  vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.length === 7)![0]()
  await vi.runAllTimersAsync()
  const tree = render()
  expect(find(tree, 'search-date').props.children[1].props.title).toContain(String(filterYear))
  const row = find(tree, 'command-agenda-date')
  expect(row.props['aria-selected']).toBe(true)
  expect(renderToStaticMarkup(row)).not.toContain('<svg')
  expect(find(row, 'command-label').props.children[0]).toBe('Go to ' + target.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }))
  find(tree, 'search').props.onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() {} })
  expect(onNavigate).toHaveBeenCalledExactlyOnceWith('', target.getTime())
})

it.each([0, 3200])('returns a scrolled list to zero and leaves focus alone if already there (scrollTop %s)', scrollTop => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 10, 24, 12))
  vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
  const heading = { focus: vi.fn() }
  const root = Object.assign(new EventTarget(), { scrollTop, clientHeight: 500, scrollHeight: 3700, querySelector: vi.fn(() => heading) })
  const next = vi.fn()
  renderer(() => {
    useMeetingDateJump({ at: new Date(2026, 11, 12).getTime() }, {
      cards: [{ startedAt: new Date(2026, 10, 20).getTime() }], root: root as unknown as HTMLElement, more: true, failed: 'page', next,
    }, true)
    return null
  })()
  for (const [effect] of vi.mocked(useLayoutEffect).mock.calls) effect()
  expect(root.scrollTop).toBe(0)
  expect(next).not.toHaveBeenCalled()
  if (scrollTop) expect(root.querySelector).toHaveBeenCalledWith('h1')
  expect(heading.focus).toHaveBeenCalledTimes(scrollTop ? 1 : 0)
})

it('jumps a mounted agenda to the day and week, closes details, and keeps arrows and repeated jumps working', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 10, 14, 12))
  const day = vi.fn(async (at: number) => ({ status: 'granted', events: [{ id: 'example', title: 'Example event', start: at, end: at + 60_000, attendees: [], url: null }] }))
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {}, yogurt: {
    calendar: { day, onChange: () => () => {}, onEventsChange: () => () => {} }, meetings: { onChange: () => () => {} },
  } })
  let jumpTo: { at: number } | undefined
  const render = renderer(() => Agenda({ revision: 0, onStart: async () => {}, onOpen() {}, jumpTo })) as () => ReturnType<typeof Agenda>
  const applyJump = () => vi.mocked(useLayoutEffect).mock.calls.find(([, deps]) => deps?.length === 1 && deps[0] === jumpTo)![0]()
  render()
  jumpTo = { at: new Date(2028, 10, 11).getTime() }
  render(); applyJump()
  let tree = render()
  expect(find(tree, 'agenda-month').props.children).toBe('November 2028')
  expect(find(tree, 'Saturday, November 11').props['aria-pressed']).toBe(true)
  expect(find(tree, 'Choose agenda date').props.children.map((button: ReactElement<any>) => button.props['aria-label'])).toEqual([
    'Sunday, November 5', 'Monday, November 6', 'Tuesday, November 7', 'Wednesday, November 8',
    'Thursday, November 9', 'Friday, November 10', 'Saturday, November 11',
  ])
  const cleanup = vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.length === 3 && typeof deps[0] === 'function')![0]()
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
  tree = render()
  expect(day).toHaveBeenLastCalledWith(new Date(2028, 10, 11, 12).getTime())
  find(tree, 'coming-up').props.children[0].props.onInspect({ focus() {} }, false)
  expect(render().props.children.at(-1)).toBeTruthy()
  // A fresh request for the same day must close its event card too.
  jumpTo = { ...jumpTo }; render(); applyJump()
  tree = render()
  expect(tree.props.children.at(-1)).toBeFalsy()
  find(tree, 'Next day').props.onClick()
  tree = render()
  expect(find(tree, 'Sunday, November 12').props['aria-pressed']).toBe(true)
  expect(find(tree, 'Choose agenda date').props.children[0].props['aria-label']).toBe('Sunday, November 12')
  jumpTo = { ...jumpTo }; render(); applyJump()
  tree = render()
  expect(find(tree, 'Saturday, November 11').props['aria-pressed']).toBe(true)
  find(tree, 'Previous day').props.onClick()
  expect(find(render(), 'Friday, November 10').props['aria-pressed']).toBe(true)
  vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.length === 2 && deps.every(value => typeof value === 'number'))![0]()
  const remount = renderer(() => Agenda({ revision: 0, onStart: async () => {}, onOpen() {} }))
  expect(find(remount(), 'Friday, November 10').props['aria-pressed']).toBe(true)
  const arrival = renderer(() => Agenda({ revision: 0, onStart: async () => {}, onOpen() {}, jumpTo: { at: new Date(2030, 0, 1).getTime() } }))
  expect(find(arrival(), 'Tuesday, January 1').props['aria-pressed']).toBe(true)
  cleanup?.()
})

it.each(['dark', 'mode'])('executes the ranked result when Enter beats a slow search for %s', async term => {
  vi.useFakeTimers()
  vi.stubGlobal('document', { activeElement: null })
  vi.stubGlobal('HTMLButtonElement', class {})
  const meeting = { meetingId: 'm1', title: 'Dark mode planning', startedAt: 1, parts: [], attendees: [], preview: '', confident: true }
  const query = vi.fn(async () => { await new Promise(resolve => setTimeout(resolve, 300)); return [meeting] })
  const setTheme = vi.fn().mockResolvedValue(undefined), onOpen = vi.fn()
  vi.stubGlobal('window', { yogurt: { capabilities: {}, settings: { get: async () => ({ theme: 'light' }), setTheme }, search: { query } } })
  const render = renderer(() => Search({ onSearchAll() {}, onOpen, onNavigate() {}, onSettingsChange() {}, onShortcuts() {}, onClose() {}, sidebarCollapsed: false, onToggleSidebar() {} }))
  render()
  vi.mocked(useEffect).mock.calls[1][0]()
  await Promise.resolve()
  const question = 'What happened?'
  find(render(), 'search-input').props.onChange({ target: { value: question } })
  render()
  vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.[0] === question && deps.length > 1)![0]()
  await vi.runAllTimersAsync()
  find(render(), 'search-input').props.onChange({ target: { value: term } })
  const tree = render()
  expect(find(tree, 'search-ask').props['aria-selected']).toBe(true)
  vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.[0] === term && deps.length > 1)![0]()
  find(tree, 'search').props.onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() {} })
  await vi.runAllTimersAsync()
  if (term === 'dark') {
    expect(setTheme).toHaveBeenCalledExactlyOnceWith('dark')
    expect(onOpen).not.toHaveBeenCalled()
  } else {
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('m1')
    expect(setTheme).not.toHaveBeenCalled()
  }
})

it('offers another read when a palette query fails', async () => {
  vi.stubGlobal('document', { activeElement: null })
  const query = vi.fn().mockRejectedValueOnce(new Error('read failed')).mockResolvedValue([])
  vi.stubGlobal('window', { yogurt: { capabilities: { calendar: true }, search: { query } } })
  const render = renderer(() => Search({ onSearchAll() {}, onOpen() {}, onNavigate() {}, onSettingsChange() {}, onShortcuts() {}, onClose() {}, sidebarCollapsed: false, onToggleSidebar() {} }))
  render()
  vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.length === 7)![0]()
  await new Promise(resolve => setTimeout(resolve, 0))
  expect((render() as ReactElement<any>).props.open).toBe(true)
  expect(find(render(), 'command-settings')).toBeDefined()
  await find(render(), 'search-retry').props.onClick()
  expect(query).toHaveBeenCalledTimes(2)
})

it('prepares recents during App startup and supplies them on every palette open', async () => {
  vi.useFakeTimers()
  const recent = [{ meetingId: 'm1', title: 'Sample meeting', startedAt: 1, attendees: [], parts: [], preview: 'Sample preview' }]
  const query = vi.fn().mockResolvedValue(recent)
  vi.stubGlobal('window', { innerWidth: 1100, yogurt: {
    setup: { state: async () => ({ phase: 'ready' }), onState: () => () => {} },
    onboarding: { plan: async () => ({ steps: [], intro: false }) },
    search: { query }, meetings: { onChange: () => () => {} }, folders: { onChange: () => () => {} },
  } })
  const draw = renderer(App)
  draw()
  const [setup, plan] = vi.mocked(useEffect).mock.calls.slice(2, 4)
  const cleanup = vi.mocked(useEffect).mock.calls.at(-1)![0]()
  expect(query).toHaveBeenCalledExactlyOnceWith('', undefined)
  setup[0](); plan[0](); await Promise.resolve()
  draw(); vi.mocked(useEffect).mock.calls[4][0](); vi.runAllTimers()
  for (let opened = 0; opened < 2; opened++) {
    find(draw(), 'Workspace').props.search()
    const palette = find(draw(), 'Search')
    expect(palette.props.recent).toBe(recent)
    palette.props.onClose()
    expect(() => find(draw(), 'Search')).toThrow('Missing')
  }
  expect(query).toHaveBeenCalledTimes(1)
  cleanup?.()
})


it.each([
  { query: '', inSettings: false, first: 'search-m1', last: 'command-settings' },
  { query: '   ', inSettings: false, first: 'search-m1', last: 'command-settings' },
  { query: '', inSettings: true, first: 'command-settings-general', last: 'search-m2' },
  { query: 'settings', inSettings: false, first: 'command-settings', last: 'command-all-meetings' },
])('orders the palette and Return for query "$query" inside Settings $inSettings', async ({ query, inSettings, first, last }) => {
  vi.useFakeTimers()
  vi.stubGlobal('document', { activeElement: null })
  vi.stubGlobal('HTMLButtonElement', class {})
  const recent = ['m1', 'm2', 'm3'].map(meetingId => ({ meetingId, title: 'Settings review', startedAt: 1000, parts: [], attendees: [], preview: 'Sample notes' }))
  vi.stubGlobal('window', { yogurt: { capabilities: {}, search: { query: async () => recent } } })
  const onOpen = vi.fn(), onNavigate = vi.fn()
  const draw = renderer(() => Search({ initial: { query }, recent, inSettings, onSearchAll() {}, onOpen, onNavigate,
    onSettingsChange() {}, onShortcuts() {}, onClose() {}, sidebarCollapsed: false }))
  let tree = draw()
  if (query.trim()) {
    vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.length === 7)![0]()
    await vi.runAllTimersAsync()
    tree = draw()
  }
  const markup = renderToStaticMarkup(find(tree, 'search-results'))
  const ids = [...markup.matchAll(/\bid="([^"]+)"[^>]*\brole="option"/g)].map(match => match[1])
  expect(ids[0]).toBe(first)
  expect(ids.at(-1)).toBe(last)
  if (!query.trim() && !inSettings) expect(ids).toEqual(['search-m1', 'search-m2', 'command-settings'])
  if (inSettings) expect(ids.slice(0, 3)).toEqual(['command-settings-general', 'command-settings-notifications', 'command-settings-recording'])
  expect(find(tree, first).props['aria-selected']).toBe(true)
  expect(find(tree, 'search-input').props['aria-activedescendant']).toBe(first)
  find(tree, 'search').props.onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() {} })
  if (first === 'search-m1') {
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('m1')
    expect(onNavigate).not.toHaveBeenCalled()
  } else {
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith('/settings')
    expect(onOpen).not.toHaveBeenCalled()
  }
})

it.each([false, true])('draws recent meetings and commands without a summary on the first and later opens (settings %s)', async inSettings => {
  const recent = ['m1', 'm2', 'm3'].map(meetingId => ({ meetingId, title: 'Sample meeting', startedAt: 1000, parts: [], attendees: [], preview: 'Sample notes' }))
  const query = vi.fn()
  vi.stubGlobal('document', { activeElement: null })
  vi.stubGlobal('window', { yogurt: { capabilities: {}, search: { query, peopleWithCounts: async () => [{ name: 'Sample Participant', email: null, count: 1 }] },
    settings: { get: async () => ({ theme: 'light' }) }, meetings: { onChange: () => () => {} },
  } })
  for (let opened = 0; opened < 2; opened++) {
    const draw = renderer(() => Search({ onSearchAll() {}, recent, inSettings, onOpen() {}, onNavigate() {}, onSettingsChange() {}, onShortcuts() {}, onClose() {}, sidebarCollapsed: false }))
    const tree = draw()
    expect((tree as ReactElement<any>).props.open).toBe(true)
    const ids = ['search-m1', 'search-m2', inSettings ? 'command-settings-general' : 'command-settings']
    for (const id of ids) expect(find(tree, id)).toBeDefined()
    expect(find(tree, 'search-results').props['aria-busy']).toBe(false)
    expect(() => find(tree, 'search-preview')).toThrow('Missing search-preview')
    const queryEffect = vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.length === 7)!
    queryEffect[0]()
    vi.mocked(useEffect).mock.calls[1][0]()
    vi.mocked(useEffect).mock.calls[2][0]()
    await Promise.resolve()
    const after = draw()
    expect(vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.length === 7)![1]).toEqual(queryEffect[1])
    for (const id of ids) expect(find(after, id)).toBeDefined()
    expect(query).not.toHaveBeenCalled()
  }
})

it('warms the palette before it opens and refreshes scoped recents without accepting stale reads', async () => {
  let folder: string | undefined
  let recent: SearchResult[] | undefined
  let changed!: () => void, foldersChanged!: () => void
  const pending: ((list: SearchResult[]) => void)[] = []
  const query = vi.fn(() => new Promise<SearchResult[]>(resolve => pending.push(resolve)))
  const offMeetings = vi.fn(), offFolders = vi.fn()
  vi.stubGlobal('window', { yogurt: { search: { query },
    meetings: { onChange: (cb: () => void) => { changed = cb; return offMeetings } },
    folders: { onChange: (cb: () => void) => { foldersChanged = cb; return offFolders } },
  } })
  const draw = renderer(() => { recent = useSearchRecents(folder); return null })
  const cards = (meetingId: string): SearchResult[] => [{ meetingId, title: 'Sample meeting', startedAt: 1, attendees: [], parts: [], preview: '' }]
  draw()
  let cleanup = vi.mocked(useEffect).mock.calls[0][0]() as () => void
  expect(query).toHaveBeenCalledExactlyOnceWith('', undefined)
  expect(recent).toBeUndefined()
  pending.shift()!(cards('global')); await Promise.resolve(); draw()
  expect(recent).toEqual(cards('global'))
  changed(); foldersChanged()
  const oldRead = pending.shift()!, latestRead = pending.shift()!
  latestRead(cards('updated')); await Promise.resolve()
  oldRead(cards('stale')); await Promise.resolve(); draw()
  expect(recent).toEqual(cards('updated'))
  changed()
  cleanup()
  folder = 'sample-folder'; draw()
  expect(recent).toBeUndefined()
  cleanup = vi.mocked(useEffect).mock.calls[0][0]() as () => void
  expect(query).toHaveBeenLastCalledWith('', folder)
  pending.shift()!(cards('old-folder')); await Promise.resolve(); draw()
  expect(recent).toBeUndefined()
  pending.shift()!([]); await Promise.resolve(); draw()
  expect(recent).toEqual([])
  changed(); cleanup()
  pending.shift()!(cards('after-unmount')); await Promise.resolve(); draw()
  expect(recent).toEqual([])
  expect(offMeetings).toHaveBeenCalledTimes(2)
  expect(offFolders).toHaveBeenCalledTimes(2)
})

it('opens complete after a cold read, and Escape cancels even before that read finishes', async () => {
  vi.stubGlobal('document', { activeElement: null })
  for (const cancelled of [false, true]) {
    let finish!: (rows: SearchResult[]) => void
    let key!: (event: { key: string; preventDefault(): void }) => void
    vi.stubGlobal('window', { addEventListener: (_name: string, cb: typeof key) => { key = cb }, removeEventListener() {},
      yogurt: { capabilities: {}, search: { query: () => new Promise<SearchResult[]>(resolve => { finish = resolve }) } },
    })
    const draw = renderer(() => Search({ onSearchAll() {}, onOpen() {}, onNavigate() {}, onSettingsChange() {}, onShortcuts() {}, onClose() {}, sidebarCollapsed: false }))
    expect((draw() as ReactElement<any>).props.open).toBe(false)
    vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.length === 7)![0]()
    const cleanup = vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.length === 2 && deps[0] === undefined && deps[1] === false)![0]()
    if (cancelled) key({ key: 'Escape', preventDefault() {} })
    finish([{ meetingId: 'm1', title: 'Sample meeting', startedAt: 1, attendees: [], parts: [], preview: 'Sample preview' }])
    await Promise.resolve()
    const tree = draw() as ReactElement<any>
    expect(tree.props.open).toBe(!cancelled)
    for (const id of ['search-m1', 'command-settings']) expect(find(tree, id)).toBeDefined()
    cleanup?.()
  }
})

it('warms empty libraries too and clears a failed warm read so opening can retry', async () => {
  let recent: SearchResult[] | undefined, changed!: () => void
  const query = vi.fn().mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('read failed')).mockResolvedValue([])
  vi.stubGlobal('window', { yogurt: { search: { query },
    meetings: { onChange: (cb: () => void) => { changed = cb; return () => {} } }, folders: { onChange: () => () => {} },
  } })
  const draw = renderer(() => { recent = useSearchRecents(); return null })
  draw(); const cleanup = vi.mocked(useEffect).mock.calls[0][0]()
  await Promise.resolve(); draw()
  expect(recent).toEqual([])
  changed(); await Promise.resolve(); draw()
  expect(recent).toBeUndefined()
  changed(); await Promise.resolve(); draw()
  expect(recent).toEqual([])
  cleanup?.()
})

it('keeps initial search results still, ignores stationary hover, and scrolls only for keyboard selection', async () => {
  const meetings = ['m1', 'm2', 'm3'].map(meetingId => ({ meetingId, title: 'Recent meeting', startedAt: 1000, parts: [], attendees: [], preview: meetingId + ' notes' }))
  vi.stubGlobal('document', { activeElement: null })
  vi.stubGlobal('HTMLButtonElement', class {})
  vi.stubGlobal('window', { yogurt: { capabilities: { calendar: true }, search: { query: vi.fn().mockResolvedValue(meetings) } } })
  const render = renderer(() => Search({ onSearchAll() {}, onOpen() {}, onNavigate() {}, onSettingsChange() {}, onShortcuts() {}, onClose() {}, sidebarCollapsed: false, onToggleSidebar() {} }))
  const scrollIntoView = vi.fn()
  const scroll = () => { vi.mocked(useEffect).mock.lastCall![0]() }
  let tree = render()
  find(tree, 'search-results').props.ref.current = { querySelector: () => ({ scrollIntoView }) }
  expect(find(tree, 'search-scroll').props.className).toBe('search-scroll')
  scroll()
  expect(scrollIntoView).not.toHaveBeenCalled()
  // Receiving the recent meetings does not move the list.
  vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.length === 7)![0]()
  await Promise.resolve()
  tree = render(); scroll()
  expect(find(tree, 'search-m1').props['aria-selected']).toBe(true)
  expect(scrollIntoView).not.toHaveBeenCalled()
  find(tree, 'search-m2').props.onMouseMove({ movementX: 0, movementY: 0 })
  tree = render(); scroll()
  expect(find(tree, 'search-m1').props['aria-selected']).toBe(true)
  find(tree, 'search-m2').props.onMouseMove({ movementX: 1, movementY: 0 })
  tree = render(); scroll()
  expect(find(tree, 'search-m2').props['aria-selected']).toBe(true)
  expect(() => find(tree, 'search-preview')).toThrow('Missing search-preview')
  expect(find(tree, 'search-m2').props['aria-describedby']).toBeUndefined()
  expect(scrollIntoView).not.toHaveBeenCalled()
  find(tree, 'search').props.onKeyDown({ key: 'ArrowDown', nativeEvent: {}, preventDefault() {} })
  tree = render(); scroll()
  expect(find(tree, 'command-settings').props['aria-selected']).toBe(true)
  expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
  scrollIntoView.mockClear()
  find(tree, 'search-m2').props.onMouseMove({ movementX: 0, movementY: 0 })
  tree = render()
  expect(find(tree, 'command-settings').props['aria-selected']).toBe(true)
  find(tree, 'search-result').props.onMouseMove({ movementX: 0, movementY: 1 })
  tree = render(); scroll()
  expect(find(tree, 'search-result').props['aria-selected']).toBe(true)
  expect(scrollIntoView).not.toHaveBeenCalled()
})

it('keeps the count last on people and folders when the keyboard hint changes', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('document', { activeElement: null })
  const person = { name: 'Mara Vale', email: 'mara@vale.example', count: 136 }
  const folder = { id: 'f1', name: 'Marble proofs', icon: 'folder' as const, color: 'teal' as const, count: 1, createdAt: 1 }
  vi.stubGlobal('window', { yogurt: { capabilities: {}, meetings: { onChange: () => () => {} }, search: {
    peopleWithCounts: async () => [person],
    query: async () => [{ meetingId: 'm1', title: 'Paper review', startedAt: 1, parts: [], attendees: [], preview: '' }],
  } } })
  const render = renderer(() => Search({ onSearchAll() {}, folders: [folder], onOpen() {}, onNavigate() {}, onSettingsChange() {}, onShortcuts() {}, onClose() {}, sidebarCollapsed: false }))
  render()
  vi.mocked(useEffect).mock.calls[2][0]()
  await Promise.resolve()
  find(render(), 'search-input').props.onChange({ target: { value: 'mar' } })
  render()
  vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.length === 7)![0]()
  await vi.runAllTimersAsync()
  let tree = render()
  const markup = (id: string) => renderToStaticMarkup(find(tree, id))
  expect(markup('search-person')).toMatch(/Mara Vale<\/bdi><bdi[^>]*>mara@vale\.example<\/bdi>/)
  expect(markup('search-person')).toContain('title="136 meetings"')
  find(tree, 'command-folder-f1').props.onMouseMove({ movementX: 1, movementY: 0 })
  tree = render()
  expect(markup('command-folder-f1')).toMatch(/↵<\/kbd><span>Open folder<\/span>.*title="1 meeting"/)
  expect(markup('search-result')).not.toContain('search-group-count')
  find(tree, 'search-person').props.onMouseMove({ movementX: 1, movementY: 0 })
  tree = render()
  expect(markup('search-person')).toMatch(/⇥<\/kbd><span>Show meetings<\/span>.*title="136 meetings"/)
  expect(markup('command-folder-f1')).toContain('title="1 meeting"')
  expect(markup('command-folder-f1')).not.toContain('<kbd')
})

it('carries a resolved person, folder, date and the remaining words from the last keyboard option', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 10, 14, 12))
  vi.stubGlobal('document', { activeElement: null })
  vi.stubGlobal('HTMLButtonElement', class {})
  const person = { name: 'Mara Vale', email: 'mara@vale.example' }
  const folder: Folder = { id: 'f1', name: 'Paper', icon: 'folder', color: 'teal', count: 7, createdAt: 1 }
  const onSearchAll = vi.fn()
  vi.stubGlobal('window', { yogurt: { capabilities: {}, meetings: { onChange: () => () => {} }, search: {
    peopleWithCounts: async () => [{ ...person, count: 7 }],
    query: async () => Array.from({ length: 8 }, (_, i) => ({ meetingId: 'm' + i, title: 'Paper', startedAt: i, parts: [], attendees: [], preview: '' })),
  } } })
  const draw = renderer(() => Search({ onSearchAll, folder, onOpen() {}, onNavigate() {}, onSettingsChange() {}, onShortcuts() {}, onClose() {}, sidebarCollapsed: false }))
  draw(); vi.mocked(useEffect).mock.calls[2][0](); await Promise.resolve()
  const query = 'with Mara Vale paper last 7 days'
  find(draw(), 'search-input').props.onChange({ target: { value: query } })
  draw(); vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.length === 7)![0]()
  await vi.runAllTimersAsync()
  const markup = renderToStaticMarkup(find(draw(), 'search-results'))
  expect(markup.match(/data-testid="search-result"/g)).toHaveLength(5)
  expect(renderToStaticMarkup(find(draw(), 'command-all-meetings'))).toContain('data-icon="Search"')
  expect(find(find(draw(), 'command-all-meetings'), 'command-label').props.children[0]).toBe("Search all meetings for '" + query + "'")
  const press = (key: string) => find(draw(), 'search').props.onKeyDown({ key, nativeEvent: {}, preventDefault() {} })
  for (let n = 0; n < 5; n++) press('ArrowDown')
  expect(find(draw(), 'search-input').props['aria-activedescendant']).toBe('command-all-meetings')
  press('Enter')
  expect(onSearchAll).toHaveBeenCalledExactlyOnceWith({ text: 'paper', folders: ['f1'], people: [person],
    date: { start: new Date(2026, 10, 8).getTime(), end: new Date(2026, 10, 15).getTime() } })
})

it('edits and clears each full-search filter with multi-selection and resets pagination', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 10, 14, 12))
  const mara = { name: 'Mara Vale', email: 'mara@vale.example' }, rowan = { name: 'Rowan Ellis', email: 'rowan@vale.example' }
  const folder: Folder = { id: 'f1', name: 'Paper', icon: 'folder', color: 'teal', count: 2, createdAt: 1 }
  vi.stubGlobal('window', { yogurt: { search: { peopleWithCounts: async () => [{ ...mara, count: 7 }, { ...rowan, count: 2 }], companies: async () => [{ domain: 'vale.example', count: 7 }] } } })
  let state: SearchRequest = { text: 'paper', offset: 50, people: [mara, rowan] }
  const draw = renderer(() => MeetingSearch({ state, change: next => { state = next }, position: { current: 0 }, folders: [folder], open() {} }))
  draw(); vi.mocked(useEffect).mock.calls[1][0](); await vi.runAllTimersAsync()
  const filter = (name: string) => {
    const tree = draw()
    return [...find(tree, 'result-filters').props.children, find(tree, 'result-count').props.children[1]]
      .find(f => (f.props.ariaLabel ?? f.props.label) === name).props
  }
  const pick = (name: string, values: string[]) => filter(name).change(values)
  expect(filter('People').values).toEqual(['email:' + mara.email, 'email:' + rowan.email])
  expect(filter('Company').choices).toEqual([{ value: 'vale.example', label: 'vale.example' }])
  for (const name of ['People', 'Company', 'Folder']) expect(filter(name).multiple).toBe(true)
  pick('People', ['email:' + rowan.email]); pick('Company', ['vale.example']); pick('Folder', ['f1'])
  expect(filter('People').choices.map((c: { label: string }) => c.label)).toEqual([mara.name, rowan.name])
  pick('Date', ['7']); pick('In', ['summary']); pick('Sort', ['newest'])
  expect(state).toEqual({ text: 'paper', offset: undefined, people: [rowan], companies: ['vale.example'], folders: ['f1'],
    date: { start: new Date(2026, 10, 8).getTime(), end: new Date(2026, 10, 15).getTime() }, field: 'summary', newest: true })
  for (const label of ['People', 'Company', 'Folder', 'Date', 'In', 'Sort']) pick(label, [])
  expect(state).toEqual({ text: 'paper', offset: undefined, people: [], companies: [], folders: [], date: undefined, field: undefined, newest: false })
})

it.each(['', '/note/original', '/folder/f1', '/search'])('returns search to its origin %s after a note visit, preserving filters and never reopening the palette', async origin => {
  vi.useFakeTimers()
  const go = vi.fn()
  vi.stubGlobal('window', { innerWidth: 1100, yogurt: {
    setup: { state: async () => ({ phase: 'ready' }), onState: () => () => {} },
    onboarding: { plan: async () => ({ steps: [], intro: false }) }, nav: { go },
  } })
  const draw = renderer(App)
  draw()
  const [setup, plan] = vi.mocked(useEffect).mock.calls.slice(2, 4)
  setup[0](); plan[0](); await Promise.resolve()
  draw(); vi.mocked(useEffect).mock.calls[4][0](); vi.runAllTimers()
  find(draw(), 'Workspace').props.go(origin)
  find(draw(), 'Workspace').props.search()
  const state: SearchRequest = { text: 'paper', people: [{ name: 'Mara Vale', email: 'mara@vale.example' }],
    folders: ['f1'], date: { start: 5, end: 15 } }
  find(draw(), 'Search').props.onSearchAll(state)
  expect(go).toHaveBeenLastCalledWith('/search')
  const page = find(draw(), 'MeetingSearch')
  expect(page.props.state).toBe(state)
  const refined = { ...state, field: 'summary', newest: true, offset: 50 }
  page.props.change(refined); page.props.position.current = 470
  find(draw(), 'MeetingSearch').props.open('sample-note')
  expect(go).toHaveBeenLastCalledWith('/note/sample-note')
  find(draw(), 'Workspace').props.back()
  const returned = find(draw(), 'MeetingSearch')
  expect(returned.props.state).toBe(refined)
  expect(returned.props.position.current).toBe(470)
  find(draw(), 'Workspace').props.search()
  find(draw(), 'Search').props.onSearchAll(refined)
  find(draw(), 'Workspace').props.back()
  expect(go).toHaveBeenLastCalledWith(origin === '/search' ? '' : origin)
  if (origin === '/note/original') expect(find(draw(), 'Note').props.id).toBe('original')
  if (!origin || origin === '/search') expect(find(draw(), 'Home')).toBeDefined()
  expect(() => find(draw(), 'Search')).toThrow('Missing Search')
})

it('ignores an older page after editing the full search and opens the current matching note', async () => {
  vi.useFakeTimers()
  const pending: ((data: MeetingSearchPage) => void)[] = []
  const read = vi.fn(() => new Promise<MeetingSearchPage>(resolve => pending.push(resolve)))
  vi.stubGlobal('window', { yogurt: { search: { page: read } } })
  let state: SearchRequest = { text: 'paper', companies: ['sample.test'], date: { start: 1, end: 10 }, field: 'mine', offset: 50 }
  const change = (next: SearchRequest) => { state = next }
  const open = vi.fn(), position = { current: 80 }
  const draw = renderer(() => MeetingSearch({ state, change, position, open }))
  const run = () => vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.[0] === state)![0]()
  draw(); const cancel = run()
  await vi.advanceTimersByTimeAsync(120)
  const prev = state
  find(draw(), 'Search all meetings').props.onChange({ target: { value: 'blue' } })
  expect(state).toEqual({ ...prev, text: 'blue', offset: undefined })
  expect(position.current).toBe(0)
  cancel?.(); draw(); run()
  await vi.advanceTimersByTimeAsync(120)
  const row: SearchResult = { meetingId: 'm1', title: 'Blue sample', startedAt: 4, parts: [{ text: 'blue', hit: true }], snippetField: 'mine', preview: 'A short local summary.', attendees: [] }
  pending[1]({ results: [row], total: 1 }); await Promise.resolve()
  pending[0]({ results: [], total: 0 }); await Promise.resolve()
  const results = find(draw(), 'Results')
  expect(renderToStaticMarkup(results)).toContain('My notes · ')
  expect(renderToStaticMarkup(results)).toContain('A short local summary.')
  expect(read).toHaveBeenCalledTimes(2)
  results.props.children[0].props.children.props.onClick()
  expect(open).toHaveBeenCalledExactlyOnceWith('m1')
})

it('keeps result glyphs limited to saved folders and the separate full-search action', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('document', { activeElement: null })
  vi.stubGlobal('HTMLButtonElement', class {})
  vi.stubGlobal('window', { yogurt: {
    capabilities: { calendar: true },
    settings: { get: async () => ({ theme: 'light' }) },
    meetings: { onChange: () => () => {} },
    search: {
      peopleWithCounts: async () => [{ name: 'Sample attendee', email: 'participant@example.test', count: 1 }],
      query: async () => [{ meetingId: 'm1', title: 'Planning', startedAt: 1000, parts: [], attendees: [], preview: '' }],
    },
  } })
  const folders = [{ id: 'f1', name: 'Planning', icon: 'calendar' as const, color: 'violet' as const, count: 1, createdAt: 1 }]
  const render = renderer(() => Search({ onSearchAll() {}, folder: folders[0], folders, onOpen() {}, onNavigate() {}, onSettingsChange() {}, onShortcuts() {}, onClose() {}, sidebarCollapsed: false, onToggleSidebar() {} }))
  render()
  vi.mocked(useEffect).mock.calls[1][0]()
  vi.mocked(useEffect).mock.calls[2][0]()
  await Promise.resolve()
  const icons = new Map<string, unknown>()
  const options = new Set<string>()
  const inspect = (node: ReactNode) => {
    if (Array.isArray(node)) { node.forEach(inspect); return }
    if (!node || typeof node !== 'object' || !('props' in node)) return
    const { props } = node as ReactElement<any>
    if (props.role === 'option') {
      options.add(props.id)
      const icon = props.children[0]
      if (props.id === 'command-folder-f1') {
        if (icons.has(props.id)) expect(icon.type).toBe(icons.get(props.id))
        icons.set(props.id, icon.type)
        expect(icon.props.appearance).toBe(folders[0])
        expect(renderToStaticMarkup(icon)).toContain(`stroke-width="${ICON_STROKE_WIDTH}"`)
      } else if (props.id === 'command-all-meetings') {
        expect(renderToStaticMarkup(node)).toContain('data-icon="Search"')
      } else {
        expect(renderToStaticMarkup(node)).not.toContain('<svg')
        expect(renderToStaticMarkup(node)).not.toContain('search-meeting-dot')
      }
    }
    inspect(props.children)
  }
  for (const query of ['', 'plan', 'planning', 'November 11, 2028', 'att', 'Sample attendee', 'theme', 'what was decided?']) {
    find(render(), 'search-input').props.onChange({ target: { value: query } })
    render()
    vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.length === 7)![0]()
    await vi.runAllTimersAsync()
    const tree = render()
    inspect(tree)
    expect(find(tree, 'search-field-icon').props).toMatchObject({ size: 20, strokeWidth: 1.5, 'aria-hidden': 'true' })
    if (query === 'Sample attendee') expect(find(tree, 'search-person-filter')).toBeDefined()
    if (query === 'November 11, 2028') expect(find(tree, 'search-date')).toBeDefined()
    find(tree, 'search').props.onKeyDown({ key: 'ArrowDown', nativeEvent: {}, preventDefault() {} })
    inspect(render())
  }
  expect([...icons.keys()]).toEqual(['command-folder-f1'])
  expect([...options]).toEqual(expect.arrayContaining(['search-m1', 'command-folder-f1', 'command-all-meetings', 'search-person-email%3Aparticipant%40example.test']))
})

it('renders and selects Ask before a folder prefix without joining-word settings matches', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('document', { activeElement: null })
  vi.stubGlobal('HTMLButtonElement', class {})
  vi.stubGlobal('window', { yogurt: { settings: { get: async () => ({ openAtLogin: true, theme: 'light' }) }, search: { query: async () => [] } } })
  const onNavigate = vi.fn()
  const folders = [{ id: 'archive', name: 'Archive', icon: 'folder' as const, color: 'teal' as const, count: 1, createdAt: 1 }]
  const draw = renderer(() => Search({ initial: { query: 'a' }, folders, onSearchAll() {}, onOpen() {}, onNavigate,
    onSettingsChange() {}, onShortcuts() {}, onClose() {}, sidebarCollapsed: false, onToggleSidebar() {} }))
  draw(); vi.mocked(useEffect).mock.calls[1][0]()
  await Promise.resolve(); draw()
  vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.length === 7)![0]()
  await vi.runAllTimersAsync()
  const tree = draw(), markup = renderToStaticMarkup(find(tree, 'search-results'))
  expect([...markup.matchAll(/\bid="([^"]+)"[^>]*\brole="option"/g)].map(match => match[1]))
    .toEqual(['command-chat', 'command-folder-archive', 'command-all-meetings'])
  expect(find(tree, 'search-input').props['aria-activedescendant']).toBe('command-chat')
  expect(find(tree, 'command-chat').props['aria-selected']).toBe(true)
  find(tree, 'search').props.onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() {} })
  expect(onNavigate).toHaveBeenCalledExactlyOnceWith('/chat')
})

it.each([
  { os: 'darwin', shortcut: '⌃⌘S', caps: ['⌃', '⌘', 'S'], ask: '⌘↵' },
  { os: 'win32', shortcut: 'Ctrl+Shift+S', caps: ['Ctrl', 'Shift', 'S'], ask: 'Ctrl+↵' },
  { os: 'linux', shortcut: 'Ctrl+Shift+S', caps: ['Ctrl', 'Shift', 'S'], ask: 'Ctrl+↵' },
])('splits shortcut caps while preserving accessible text and footer actions on $os', async ({ os, shortcut, caps, ask }) => {
  vi.useFakeTimers()
  vi.stubGlobal('document', { activeElement: null })
  const query = 'sidebar', askQuestion = vi.fn().mockResolvedValue(true), onShortcuts = vi.fn()
  vi.stubGlobal('window', { yogurt: { os, search: { query: async () => [] },
    conversations: { current: async () => 'sample-chat', ask: askQuestion, draft: async () => {} },
  } })
  const draw = renderer(() => Search({ initial: { query }, onSearchAll() {}, onOpen() {}, onNavigate() {},
    onSettingsChange() {}, onShortcuts, onClose() {}, sidebarCollapsed: false, onToggleSidebar() {} }))
  draw(); vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.length === 7)![0]()
  await vi.runAllTimersAsync()
  const tree = draw(), row = find(tree, 'command-sidebar')
  const markup = renderToStaticMarkup(row)
  expect(markup).toContain(`<span class="sr-only">${shortcut}</span>`)
  expect(markup).toContain('<span class="search-keys" aria-hidden="true">')
  expect([...markup.matchAll(/<kbd[^>]*>([^<]+)<\/kbd>/g)].map(match => match[1])).toEqual(caps)
  expect(row.props['aria-selected']).toBe(true)
  expect(find(tree, 'search-input').props['aria-activedescendant']).toBe('command-sidebar')
  const footer = renderToStaticMarkup(find(tree, 'search-footer'))
  expect(footer).toContain('↵</kbd>Select')
  expect(footer).toContain('esc</kbd>Close')
  expect(footer).toContain(`<span class="sr-only">${ask}</span>`)
  expect(find(tree, 'search-shortcuts').props['aria-label']).toBe('Keyboard shortcuts')
  find(tree, 'search-shortcuts').props.onClick()
  expect(onShortcuts).toHaveBeenCalledOnce()
  await find(tree, 'search-secondary-hint').props.onClick()
  expect(askQuestion).toHaveBeenCalledExactlyOnceWith('sample-chat', query)
})

it('keeps section labels out of the option list and preserves the empty palette footer', () => {
  vi.stubGlobal('document', { activeElement: null })
  vi.stubGlobal('window', { yogurt: {} })
  const recent = [{ meetingId: 'sample', title: 'A long result title '.repeat(20), startedAt: 1, parts: [], attendees: [], preview: '' }]
  const tree = renderer(() => Search({ recent, onSearchAll() {}, onOpen() {}, onNavigate() {}, onSettingsChange() {},
    onShortcuts() {}, onClose() {}, sidebarCollapsed: false }))()
  const markup = renderToStaticMarkup(find(tree, 'search-results'))
  expect([...markup.matchAll(/class="command-section">([^<]+)</g)].map(match => match[1])).toEqual(['Recent meetings', 'Go to'])
  expect(markup.match(/role="option"/g)).toHaveLength(2)
  expect(markup).toContain(recent[0].title)
  expect(markup).toContain('class="search-meeting-title"')
  const footer = renderToStaticMarkup(find(tree, 'search-footer'))
  expect(footer).toContain('↵</kbd>Open note')
  expect(footer).toContain('↑↓</kbd>Navigate')
  expect(footer).toContain('esc</kbd>Close')
  expect(find(tree, 'search-input').props).toMatchObject({ role: 'combobox', 'aria-label': 'Search', 'aria-controls': 'search-results' })
})

it('keeps meeting rows quiet, retains needed body matches, and pins full search outside the results', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('document', { activeElement: null })
  vi.stubGlobal('HTMLButtonElement', class {})
  const recent = Array.from({ length: 24 }, (_, i) => ({ meetingId: 'm' + i, title: 'Launch planning and follow-up decisions '.repeat(3), startedAt: 1000 + i,
    attendees: [{ name: 'A long attendee name', email: 'attendee@example.test' }], confident: i !== 1, parts: [{ text: 'Body match for launch', hit: true }] }))
  vi.stubGlobal('window', { yogurt: { search: { query: async () => recent } } })
  const onSearchAll = vi.fn()
  const draw = renderer(() => Search({ initial: { query: 'launch' }, onSearchAll, onOpen() {}, onNavigate() {},
    onSettingsChange() {}, onShortcuts() {}, onClose() {}, sidebarCollapsed: false }))
  draw(); vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.length === 7)![0]()
  await vi.runAllTimersAsync()
  const tree = draw(), first = find(tree, 'search-m0'), second = find(tree, 'search-m1')
  expect(find(first, 'search-result-title').props.title).toBe(recent[0].title)
  expect(renderToStaticMarkup(first)).not.toContain('A long attendee name')
  expect(renderToStaticMarkup(first)).not.toContain('search-snippet')
  expect(renderToStaticMarkup(second)).toContain('Body match for launch')
  expect(find(first, 'search-metadata').props.children).not.toContain('·')
  expect(find(first, 'search-metadata').props.title).toContain('·')
  expect(find(find(tree, 'search-all'), 'command-all-meetings')).toBeDefined()
  expect(() => find(find(tree, 'search-scroll'), 'command-all-meetings')).toThrow('Missing')
  for (let i = 0; i < 5; i++) find(draw(), 'search').props.onKeyDown({ key: 'ArrowDown', nativeEvent: {}, preventDefault() {} })
  expect(find(draw(), 'search-input').props['aria-activedescendant']).toBe('command-all-meetings')
  find(draw(), 'search').props.onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() {} })
  expect(onSearchAll).toHaveBeenCalledExactlyOnceWith({ text: 'launch', people: [], folders: [], date: undefined })
})

it.each(['/chat', '/chat/saved'])('focuses Ask without a conversation lookup or navigation on %s', async route => {
  const current = vi.fn().mockResolvedValue('other'), go = vi.fn(), focus = vi.fn()
  const keydown = vi.fn(), onAsk = vi.fn(), takeAsk = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  vi.stubGlobal('window', { addEventListener: keydown, yogurt: { os: 'win32', conversations: { current }, nav: { onAsk, takeAsk } } })
  vi.stubGlobal('document', { querySelectorAll: () => [], getElementById: (id: string) => id === 'library-question' ? { focus } : null })
  renderer(() => Workspace({ route, go, search() {}, shortcuts() {}, dismissDialogs() {}, collapsed: false, sidebarMotion: false, toggleSidebar() {}, children: null }))()
  vi.mocked(useEffect).mock.lastCall![0]()
  keydown.mock.calls[0][1]({ code: 'KeyJ', ctrlKey: true, preventDefault() {} })
  onAsk.mock.calls[0][0]()
  await Promise.resolve()
  expect(focus.mock.calls).toEqual([[{ preventScroll: true }], [{ preventScroll: true }]])
  expect(current).not.toHaveBeenCalled()
  expect(go).not.toHaveBeenCalled()
})

it.each(['darwin', 'win32'])('toggles the meeting panel once per shortcut press on %s', os => {
  const listeners = new Map<string, (e: any) => void>()
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }), addEventListener: (name: string, fn: (e: any) => void) => listeners.set(name, fn), removeEventListener() {},
    yogurt: { os, nav: { onAsk: () => () => {}, takeAsk: vi.fn().mockResolvedValue(false) } } })
  const renderAsk = renderer(() => Ask({ id: 'm1', recording: false, anchor: null, onSource() {} }))
  let tree = renderAsk()
  const click = vi.fn(() => { find(tree, 'chat-open').props.onClick(); tree = renderAsk() })
  let open: { dataset: { testid?: string } }[] = []
  vi.stubGlobal('document', { querySelectorAll: () => open, getElementById: () => ({ click }) })
  const frames: (() => void)[] = []
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => frames.push(fn))
  vi.stubGlobal('cancelAnimationFrame', () => {})
  const dismissDialogs = vi.fn(() => { open = [] })
  const renderWorkspace = renderer(() => Workspace({ route: '/note/m1', go() {}, search() {}, shortcuts() {}, dismissDialogs, collapsed: false, sidebarMotion: false, toggleSidebar() {}, children: null }))
  renderWorkspace()
  vi.mocked(useEffect).mock.lastCall![0]()
  const press = (extra = {}) => listeners.get('keydown')!({ code: 'KeyJ', metaKey: os === 'darwin', ctrlKey: os !== 'darwin', preventDefault() {}, ...extra })
  expect(find(tree, 'chat-open').props['aria-expanded']).toBe(false)
  press()
  expect(find(tree, 'chat-open').props['aria-expanded']).toBe(true)
  press({ repeat: true }); press({ isComposing: true }); press({ defaultPrevented: true })
  expect(click).toHaveBeenCalledTimes(1)
  expect(find(tree, 'chat-open').props['aria-expanded']).toBe(true)
  press()
  expect(find(tree, 'chat-open').props['aria-expanded']).toBe(false)
  press()
  expect(find(tree, 'chat-open').props['aria-expanded']).toBe(true)
  // a confirmation or form keeps ⌘J
  open = [{ dataset: {} }]
  press()
  expect(click).toHaveBeenCalledTimes(3)
  // Keyboard shortcuts closes, then Ask toggles (#175)
  open = [{ dataset: { testid: 'shortcuts-dialog' } }]
  press()
  expect(dismissDialogs).toHaveBeenCalledTimes(1)
  expect(click).toHaveBeenCalledTimes(3)
  frames.shift()!()
  expect(click).toHaveBeenCalledTimes(4)
  expect(find(tree, 'chat-open').props['aria-expanded']).toBe(false)
})

it.each([6, 999].flatMap(radius => [[false, false, radius], [true, false, radius], [false, true, radius], [true, true, radius]] as const))('clips the suggestions and composer with the moving surface (narrow %s, reduced motion %s, radius %s)', async (narrow, reduced, radius) => {
  const rect = (x: number, y: number, width: number, height: number) => ({ x, y, width, height, top: y, left: x, right: x + width, bottom: y + height })
  const to = narrow ? rect(16, 16, 328, 640) : rect(760, 200, 420, 440)
  // Exercise a button outside the final panel, anchored on either side.
  const from = narrow ? rect(20, 700, 140, 30) : rect(1040, 670, 140, 30)
  const node = (bounds: ReturnType<typeof rect>, computed: Record<string, string>) => ({
    getBoundingClientRect: () => bounds, computed, style: { overflow: '' },
    animate: vi.fn((_frames: Keyframe[], _options: KeyframeAnimationOptions) => {
      let finish!: () => void
      const finished = new Promise<void>(resolve => { finish = resolve })
      return { playState: 'running', cancel() { this.playState = 'idle' }, finished, finish }
    }),
  })
  const button = { ...node(from, { opacity: '1', borderRadius: `${radius}px` }), focus: vi.fn() }
  const shell = node(to, { left: '-1px', top: '-1px', width: `${to.width}px`, height: `${to.height}px`, borderRadius: '12px', opacity: '1' })
  const body = node(to, { opacity: '1' })
  const input = { focus: vi.fn() }
  const dialog = { ...node(to, { opacity: '1' }), style: { setProperty() {} }, show: vi.fn(), showModal: vi.fn(), close() {}, querySelector: () => input }
  const anchor = { getBoundingClientRect: () => to } as HTMLElement
  const viewport = { matches: narrow, addEventListener: vi.fn() }
  vi.stubGlobal('window', { matchMedia: (query: string) => query.includes('max-width') ? viewport : { matches: reduced }, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('innerHeight', 800)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('MutationObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('getComputedStyle', (element: { computed: Record<string, string> }) => element.computed)
  const render = renderer(() => Ask({ id: 'morph', recording: false, anchor, onSource() {} }))
  let tree = render()
  for (const [effect] of vi.mocked(useEffect).mock.calls) effect()
  find(tree, 'chat-open').props.ref.current = button
  find(tree, 'chat-open').props.onClick()
  tree = render()
  const panel = find(tree, 'chat-panel')
  panel.props.ref.current = dialog
  const surface = find(panel, 'chat-morph-surface')
  surface.props.ref.current = shell
  find(surface, 'chat-panel-contents').props.ref.current = body
  const conversation = find(surface, 'AskConversation')
  expect(surface.props['aria-hidden']).toBeUndefined()
  expect(conversation.props).toMatchObject({ id: '', panel: true, pendingDraftKey: 'meeting/morph' })
  const dispose = vi.mocked(useLayoutEffect).mock.lastCall![0]() as () => void
  expect(input.focus).toHaveBeenCalledWith({ preventScroll: true })
  const view = renderer(() => AskConversation(conversation.props))()
  expect(find(view, 'chat-suggestions')).toBeDefined()
  expect(find(view, 'chat-box').type).toBe('form')

  const toggle = () => find(tree, 'chat-open').props.onClick()
  if (reduced) {
    expect(dialog.animate.mock.lastCall?.[0]).toEqual([{ opacity: 0 }, { opacity: 1 }])
    toggle()
    expect(dialog.animate.mock.lastCall?.[0].at(-1)).toEqual({ opacity: 0 })
    expect(dialog.animate.mock.lastCall?.[1].duration).toBe(120)
    expect(shell.animate).not.toHaveBeenCalled()
    expect(shell.style.overflow).toBe('')
    // Cross the modal breakpoint before the close fade finishes.
    viewport.matches = !narrow
    viewport.addEventListener.mock.calls[0][1]()
    dispose()
    render()
    vi.mocked(useLayoutEffect).mock.lastCall![0]()
    await Promise.resolve()
    expect(narrow ? dialog.show : dialog.showModal).not.toHaveBeenCalled()
    expect(find(render(), 'chat-open').props['aria-expanded']).toBe(false)
    expect(button.focus).toHaveBeenCalledWith({ preventScroll: true })
    return
  }
  const collapsed = { '--ask-left': `${from.left - to.left - 1}px`, '--ask-top': `${from.top - to.top - 1}px`, width: `${from.width}px`, height: `${from.height}px`, borderRadius: radius === 999 ? '15px' : '6px' }
  const expanded = { '--ask-left': '-1px', '--ask-top': '-1px', width: 'calc(100% + 2px)', height: 'calc(100% + 2px)', borderRadius: '12px' }
  const shape = () => shell.animate.mock.calls.at(-2)!
  expect(shape()[0]).toEqual([collapsed, expanded])
  expect(shape()[1].duration).toBe(180)
  expect(shell.style.overflow).toBe('clip')
  expect(body.animate.mock.calls.flatMap(([frames]) => frames).every(frame => Object.keys(frame).every(k => k === 'opacity'))).toBe(true)
  const first = shell.animate.mock.results.at(-2)!.value

  // Reverse from the painted bounds. A late completion from the first opening cannot release the new clip.
  const midway = { left: '40px', top: '80px', width: narrow ? '100px' : '210px', height: '140px', borderRadius: radius === 999 ? '999px' : '8px' }
  Object.assign(shell.computed, midway)
  toggle()
  const resumed = { '--ask-left': midway.left, '--ask-top': midway.top, width: midway.width, height: midway.height, borderRadius: radius === 999 ? narrow ? '50px' : '70px' : '8px' }
  expect(shape()[0]).toEqual([resumed, collapsed])
  expect(shape()[1].duration).toBe(150)
  toggle()
  expect(shape()[0]).toEqual([resumed, expanded])
  first.finish()
  await Promise.resolve()
  expect(shell.style.overflow).toBe('clip')
  shell.animate.mock.results.at(-2)!.value.finish()
  await Promise.resolve()
  expect(shell.style.overflow).toBe('')
  for (const el of [shell, body, button]) {
    for (const result of el.animate.mock.results) result.value.playState = 'finished'
  }
  toggle()
  expect(shape()[0]).toEqual([expanded, collapsed])
  expect(shell.style.overflow).toBe('clip')
})


it.each(['send', 'load', 'resolve'] as const)('keeps an early Enter through loading, without duplicate requests or a lost draft (%s failure)', async failure => {
  let id = '', loadError = false
  let loaded!: (view: ConversationView) => void, loadFailed!: (error: Error) => void, rejected!: (error: Error) => void
  const get = vi.fn(() => new Promise<ConversationView>((resolve, reject) => { loaded = resolve; loadFailed = reject }))
  const ask = vi.fn(() => new Promise<string>((_resolve, reject) => { rejected = reject }))
  const draft = vi.fn().mockResolvedValue(undefined)
  const body = {}
  vi.stubGlobal('document', { body, activeElement: body })
  vi.stubGlobal('window', { yogurt: {
    conversations: { get, ask, draft, onChange: () => () => {} },
    meetings: { onChange: () => () => {} }, folders: { onChange: () => () => {} },
  } })
  const render = renderer(() => AskConversation({ id, loadError, pendingDraftKey: `meeting/early-${failure}`, panel: true, onSelect() {}, onDeleted() {}, onSource() {} }))
  const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }
  const drain = () => vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.length === 3 && typeof deps[0] !== 'boolean' && deps[1] === loadError && deps[2] === false)![0]()
  const enter = (tree: ReactNode) => find(tree, 'chat-input').props.onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() {} })
  let tree = render()
  const focus = vi.fn()
  find(tree, 'chat-input').props.ref.current = { focus, closest: () => null }
  find(tree, 'chat-input').props.onChange({ target: { value: 'Who owns the next step?', selectionStart: 23 } })
  tree = render()
  enter(tree)
  tree = render()
  expect(find(tree, 'chat-input').props.readOnly).toBe(true)
  expect(focus).toHaveBeenCalledWith({ preventScroll: true })
  enter(tree)
  expect(ask).not.toHaveBeenCalled()
  if (failure === 'resolve') {
    loadError = true
    tree = render(); drain(); tree = render()
  } else {
    id = `early-${failure}`
    tree = render()
    vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.length === 1 && deps[0] === id)![0]()
    if (failure === 'load') loadFailed(new Error('read failed'))
    else loaded({ id, title: '', draft: '', chips: [], draftChips: [], firstChips: null, turns: [], waitsForMeeting: false, waitsForModel: false })
    await flush()
    tree = render(); drain(); tree = render(); drain()
    if (failure === 'send') {
      enter(tree)
      expect(ask).toHaveBeenCalledExactlyOnceWith(id, 'Who owns the next step?')
      rejected(new Error('request failed'))
      await flush()
    } else expect(ask).not.toHaveBeenCalled()
    tree = render()
  }
  expect(find(tree, 'chat-input').props.readOnly).toBe(false)
  expect(find(tree, 'chat-input').props.value).toBe('Who owns the next step?')
  if (failure === 'load') {
    await find(tree, 'conversation-load-retry').props.onClick()
    expect(get).toHaveBeenCalledTimes(2)
  }
  if (failure === 'send') {
    expect(find(tree, 'chat-send').props.disabled).toBe(false)
    enter(tree)
    expect(ask).toHaveBeenCalledTimes(2)
  }
})

function mentionComposer(panel: boolean, draft = 'Keep this question') {
  vi.stubGlobal('document', { body: {} })
  const context = vi.fn().mockResolvedValue(undefined), save = vi.fn().mockResolvedValue(undefined)
  const targets = vi.fn().mockResolvedValue([
    { kind: 'folder', id: 'folder', title: 'Planning' },
    { kind: 'meeting', id: 'attached', title: 'Already attached' },
    { kind: 'meeting', id: 'meeting', title: 'Planning review' },
  ])
  const removeContext = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('window', { yogurt: { conversations: { context, removeContext, draft: save, targets } } })
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => { callback(); return 0 })
  const initial: ConversationView = { id: `mention-${panel}`, title: '', draft, chips: [{ kind: 'meeting', id: 'attached', title: 'Already attached' }], draftChips: [], firstChips: null, turns: [], waitsForMeeting: false, waitsForModel: false }
  const render = renderer(() => AskConversation({ id: initial.id, initial, panel, onSelect() {}, onDeleted() {}, onSource() {} }))
  const prefix = panel ? 'chat' : 'chat-page'
  const input = () => find(render(), `${prefix}-input`).props
  const popup = () => find(render(), 'ask-box-actions').props.children[0].props
  const caret = { closest: () => null, selectionStart: 5, selectionEnd: 9, focus: vi.fn(), setSelectionRange: vi.fn() }
  input().ref.current = caret
  const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }
  const lookup = async () => {
    render()
    const cleanup = vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.length === 4)![0]()
    await flush()
    return cleanup
  }
  const type = (value: string) => input().onChange({ target: { value, selectionStart: value.length } })
  const key = (props: any, key: string) => props.onKeyDown({ key, nativeEvent: {}, preventDefault() {}, stopPropagation() {} })
  return { render, prefix, input, popup, caret, lookup, type, key, flush, context, removeContext, save, targets, initial }
}

it.each([false, true])('keeps the scope selector open after picking and restores the saved caret on close (panel: %s)', async panel => {
  const c = mentionComposer(panel)
  c.popup().onOpenChange(true)
  expect(c.popup().open).toBe(true)
  expect(c.input().value).toBe('Keep this question')
  expect(c.input()['aria-expanded']).toBe(false)
  expect(c.save).not.toHaveBeenCalled()
  expect(find(c.render(), 'ask-selector-positioner').props.side).toBe(panel ? 'top' : 'bottom')
  await c.lookup()
  expect(c.targets).toHaveBeenCalledWith('')
  let search = find(c.render(), 'Search meetings and folders').props
  expect(search.placeholder).toBe('Search…')
  expect(search.role).toBe('combobox')
  expect(search['aria-controls']).toBe(`${c.prefix}-contexts`)
  expect(search['aria-activedescendant']).toBe(`${c.prefix}-context-0`)
  // Arrow order follows the displayed groups, even when the service returns folders first.
  expect(find(c.render(), `${c.prefix}-context-0`).props.children[1].props.children).toBe('Already attached')
  expect(find(c.render(), `${c.prefix}-context-0`).props['aria-selected']).toBe(true)
  expect(find(c.render(), `${c.prefix}-context-1`).props.children[1].props.children).toBe('Planning review')
  search.onChange({ target: { value: 'Plan' } })
  await c.lookup()
  expect(c.targets).toHaveBeenLastCalledWith('Plan')
  search = find(c.render(), 'Search meetings and folders').props
  c.key(search, 'ArrowDown')
  c.key(find(c.render(), 'Search meetings and folders').props, 'ArrowDown')
  search = find(c.render(), 'Search meetings and folders').props
  expect(search['aria-activedescendant']).toBe(`${c.prefix}-context-2`)
  find(c.render(), `${c.prefix}-context-2`).props.onClick()
  await c.flush()
  expect(c.context).toHaveBeenCalledExactlyOnceWith(c.initial.id, [...c.initial.chips, { kind: 'folder', id: 'folder', title: 'Planning' }])
  expect(c.input().value).toBe('Keep this question')
  expect(c.save).not.toHaveBeenCalled()
  expect(c.popup().open).toBe(true)
  expect(c.caret.focus).not.toHaveBeenCalled()
  c.key(find(c.render(), 'Search meetings and folders').props, 'Escape')
  expect(c.popup().open).toBe(false)
  c.popup().children[1].props.children.props.children.props.finalFocus()
  expect(c.caret.focus).toHaveBeenCalled()
  expect(c.caret.setSelectionRange).toHaveBeenCalledWith(5, 9)
})

it('leaves the selector and draft intact if attaching fails, and dismisses without saving on Escape or outside press', async () => {
  const c = mentionComposer(true)
  c.context.mockRejectedValue(new Error('write failed'))
  c.popup().onOpenChange(true)
  await c.lookup()
  find(c.render(), `${c.prefix}-context-2`).props.onClick()
  await c.flush()
  expect(c.popup().open).toBe(true)
  expect(c.input().value).toBe('Keep this question')
  expect(find(c.render(), 'chat-send-error').props.role).toBe('alert')
  expect(c.save).not.toHaveBeenCalled()
  c.key(find(c.render(), 'Search meetings and folders').props, 'Escape')
  expect(c.popup().open).toBe(false)
  c.popup().onOpenChange(true)
  c.popup().onOpenChange(false, { reason: 'outside-press' })
  expect(c.popup().open).toBe(false)
  expect(c.input().value).toBe('Keep this question')
})

it.each([false, true])('follows caret selection between mentions without taking focus or editing the draft (panel: %s)', async panel => {
  const c = mentionComposer(panel, '')
  c.type('@First\n@Second')
  await c.lookup()
  expect(c.targets).toHaveBeenLastCalledWith('Second')
  c.save.mockClear()
  c.input().onSelect({ currentTarget: { value: c.input().value, selectionStart: 6 } })
  await c.lookup()
  expect(c.targets).toHaveBeenLastCalledWith('First')
  expect(c.input()['aria-controls']).toBe(`${c.prefix}-contexts`)
  expect(c.input()['aria-activedescendant']).toBe(`${c.prefix}-context-0`)
  expect(find(c.render(), 'ask-picker ask-mention').props.id).toBe(`${c.prefix}-contexts`)
  expect(c.caret.focus).not.toHaveBeenCalled()
  expect(c.save).not.toHaveBeenCalled()
  c.input().onSelect({ currentTarget: { value: c.input().value, selectionStart: 0 } })
  expect(c.input()['aria-expanded']).toBe(false)
})

it.each([false, true])('dismisses empty inline searches on space until a new @, and still inserts inline matches (panel: %s)', async panel => {
  const c = mentionComposer(panel, '')
  c.targets.mockResolvedValue([])
  c.type('@missing')
  await c.lookup()
  expect(c.input()['aria-expanded']).toBe(true)
  c.type('@missing ')
  expect(c.input()['aria-expanded']).toBe(false)
  c.type('@missing and now I am typing')
  expect(c.input()['aria-expanded']).toBe(false)
  c.input().onClick({ currentTarget: { value: c.input().value, selectionStart: 8 } })
  expect(c.input()['aria-expanded']).toBe(false)
  expect(c.input().value).toBe('@missing and now I am typing')
  c.type('@')
  expect(c.input()['aria-expanded']).toBe(false)
  c.type('@missing and now I am typing @')
  expect(c.input()['aria-expanded']).toBe(true)
  const target = { kind: 'meeting', id: 'next', title: 'Next meeting' }
  c.targets.mockResolvedValue([target])
  c.type('@missing and now I am typing @Next')
  await c.lookup()
  c.type('@missing and now I am typing @Next ')
  expect(c.input()['aria-expanded']).toBe(true)
  await c.lookup()
  c.key(c.input(), 'Enter')
  await c.flush()
  expect(c.context).toHaveBeenCalledWith(c.initial.id, [...c.initial.chips, target])
  expect(c.input().value).toBe('@missing and now I am typing ')
  expect(c.input()['aria-expanded']).toBe(false)
})

it.each([false, true].flatMap(panel => [false, true].flatMap(inline => [
  { query: '', meetings: 8, folders: 5, shown: 5, firstNew: 3 },
  { query: '', meetings: 8, folders: 1, shown: 4, firstNew: 3 },
  { query: '', meetings: 8, folders: 0, shown: 5, firstNew: 5 },
  { query: 'Plan', meetings: 8, folders: 5, shown: 10, firstNew: 6 },
  { query: 'Plan', meetings: 12, folders: 0, shown: 10, firstNew: 10 },
  { query: 'Plan', meetings: 2, folders: 5, shown: 6, firstNew: 6 },
  { query: '', meetings: 2, folders: 2, shown: 4, firstNew: -1 },
].map(example => ({ panel, inline, ...example })))))(
  'caps and expands $meetings meetings/$folders folders for "$query" (panel: $panel, inline: $inline)',
  async ({ panel, inline, query, meetings, folders, shown, firstNew }) => {
    const c = mentionComposer(panel, '')
    const matches = [
      ...Array.from({ length: meetings }, (_, i) => ({ kind: 'meeting', id: `m${i}`, title: `Plan meeting ${i}` })),
      ...Array.from({ length: folders }, (_, i) => ({ kind: 'folder', id: `f${i}`, title: `Plan folder ${i}` })),
    ]
    c.targets.mockResolvedValue(matches)
    if (inline) c.type(`@${query}`)
    else { c.popup().onOpenChange(true); find(c.render(), 'Search meetings and folders').props.onChange({ target: { value: query } }) }
    await c.lookup()
    const control = () => inline ? c.input() : find(c.render(), 'Search meetings and folders').props
    const offset = !inline && !query ? 1 : 0
    const count = meetings + folders - shown
    if (!count) {
      expect(() => find(c.render(), `${c.prefix}-context-${offset + shown}`)).toThrow('Missing')
      return
    }
    const more = find(c.render(), `${c.prefix}-context-${offset + shown}`).props
    expect(more.children[1].props.children).toBe(`${count} more ${count === 1 ? 'result' : 'results'}`)
    expect(() => find(c.render(), `${c.prefix}-context-${offset + shown + 1}`)).toThrow('Missing')
    if (panel) more.onClick()
    else {
      c.key(control(), 'ArrowUp')
      expect(control()['aria-activedescendant']).toBe(`${c.prefix}-context-${offset + shown}`)
      c.key(control(), 'Enter')
    }
    expect(c.context).not.toHaveBeenCalled()
    expect(control()['aria-activedescendant']).toBe(`${c.prefix}-context-${offset + firstNew}`)
    expect(find(c.render(), `${c.prefix}-context-${offset + firstNew}`).props.children[1].props.children).toBe(matches[firstNew].title)
    expect(find(c.render(), `${c.prefix}-context-${offset + matches.length - 1}`).props.children[1].props.children).toBe(matches.at(-1)!.title)
    expect(() => find(c.render(), `${c.prefix}-context-${offset + matches.length}`)).toThrow('Missing')
    c.key(control(), 'Enter')
    await c.flush()
    expect(c.context).toHaveBeenCalledWith(c.initial.id, [...c.initial.chips, matches[firstNew]])
  },
)

const shareRoot = (tree: ReactNode) => [find(tree, 'share-group').props.children].flat().find(child => child?.type === Menu.Root)!.props

it.each([true, false])('opens sharing only after the latest note saves: %s', async saved => {
  const { ShareMenu } = await import('../src/renderer/src/components/ShareMenu')
  const beforeUse = vi.fn(async () => saved)
  const render = renderer(() => ShareMenu({ hasNotes: true, hasTranscript: true, trashed: false, id: 'note', shown: 'mine', status: 'idle', hasEnhanced: true, beforeUse }))
  shareRoot(render()).onOpenChange(true)
  find(render(), 'share-create-link').props.onClick()
  shareRoot(render()).onOpenChangeComplete(false)
  await Promise.resolve(); await Promise.resolve()
  expect(beforeUse).toHaveBeenCalledOnce()
  if (saved) expect(find(render(), 'ShareDialog').props.id).toBe('note')
  else expect(() => find(render(), 'ShareDialog')).toThrow('Missing')
})

it('keeps one Share menu button in the existing group', async () => {
  const { ShareMenu } = await import('../src/renderer/src/components/ShareMenu')
  const group = find(renderer(() => ShareMenu({ hasNotes: true, hasTranscript: true, trashed: false, id: 'note', shown: 'mine', status: 'idle', hasEnhanced: true, beforeUse: async () => true }))(), 'share-group')
  const menu = [group.props.children].flat().find(child => child?.type === Menu.Root)!
  expect([menu.props.children].flat().flatMap(child => child?.props?.['data-testid'] ?? [])).toEqual(['share-button'])
})

it('shows the first summary line in the link preview without its list marker', async () => {
  const { SharePreview } = await import('../src/renderer/src/components/SharePreview')
  for (const [line, words] of [['- Keep the hero simple.', 'Keep the hero simple.'], ['  * [x] Ship it', 'Ship it'], ['2. Pricing in the nav', 'Pricing in the nav'], ['-1 is not a list', '-1 is not a list']]) {
    const tree = renderer(() => SharePreview({ title: 'Planning', startedAt: 0, summary: `## Launch page\n${line}`, transcript: false, working: false }))()
    expect(find(tree, 'share-note-text').props.text).toBe(words)
  }
})

it.each([['', ''], ['roadmap', 'No matches']])('says No matches on Shared links only while searching: "%s"', async (query, said) => {
  const { SharedLinks } = await import('../src/renderer/src/screens/SharedLinks')
  const rows = query ? Array.from({ length: 10 }, (_, i) => ({ id: `link-${i}`, title: `Meeting ${i}`, status: 'live', createdAt: 0, expiresAt: 9e12 })) : []
  vi.stubGlobal('window', { yogurt: { platform: 'darwin', share: { list: async () => rows, onChange: () => () => {} }, meetings: { onChange: () => () => {} } } })
  const render = renderer(() => SharedLinks())
  render()
  const cleanup = vi.mocked(useEffect).mock.calls[0][0]()
  await Promise.resolve(); await Promise.resolve()
  if (query) find(render(), 'Search shared links').props.onChange({ target: { value: query } })
  if (query) expect(find(render(), 'links-results').props.children).toBe(said)
  else {
    expect(() => find(render(), 'links-results')).toThrow('Missing')
    expect(find(render(), 'LibraryEmpty').props.testId).toBe('shared-links-none')
  }
  if (typeof cleanup === 'function') cleanup()
})

it('retries the pending share operation through main after reopening a failed link', async () => {
  vi.useFakeTimers()
  const { ShareDialog } = await import('../src/renderer/src/components/ShareDialog')
  const value = { meetingId: 'note', title: 'Fictional note', startedAt: 0, summary: '', available: true, problem: 'network', share: { status: 'live', expiresAt: Date.now(), transcript: false } }
  const share = { get: vi.fn(async () => value), retry: vi.fn(async () => value), create: vi.fn(), onChange: () => () => {}, onProgress: () => () => {} }
  vi.stubGlobal('window', { yogurt: { share, notes: { get: async () => ({ meetingId: 'note', status: 'done' }), onChange: () => () => {} } } })
  const render = renderer(() => ShareDialog({ id: 'note', onClose() {} }))
  render()
  const cleanup = vi.mocked(useEffect).mock.calls[0][0]()
  await Promise.resolve()
  find(render(), 'share-retry').props.onClick()
  for (let i = 0; i < 6; i++) await Promise.resolve()
  expect(share.retry).toHaveBeenCalledExactlyOnceWith('note')
  expect(share.create).not.toHaveBeenCalled()
  if (typeof cleanup === 'function') cleanup()
})

it.each([true, false])('hands available Share actions to Base UI focus management (summary=%s)', async hasEnhanced => {
  const { ShareMenu } = await import('../src/renderer/src/components/ShareMenu')
  const render = renderer(() => ShareMenu({ hasNotes: true, hasTranscript: true, trashed: false, id: 'note', shown: 'mine', status: 'idle', hasEnhanced, beforeUse: async () => true }))
  shareRoot(render()).onOpenChange(true)
  const menu = find(render(), 'share-menu')
  expect(menu.type).toBe(Menu.Popup)
  expect(menu.props.finalFocus).toBeUndefined()
  const items = menu.props.children.filter((item: ReactElement<any>) => item.type === Menu.Item)
  expect(items.map((item: ReactElement<any>) => item.props['data-testid'])).toEqual(['share-create-link', 'share-copy-summary', 'share-copy-notes', 'share-copy-transcript', 'share-export'])
  expect(items.find((item: ReactElement<any>) => !item.props.disabled).props['data-testid']).toBe(hasEnhanced ? 'share-copy-summary' : 'share-copy-notes')
})

it('retains an export error and reopens the file save action on retry', async () => {
  vi.useFakeTimers()
  const toast = watchRetryToast()
  const { ShareMenu } = await import('../src/renderer/src/components/ShareMenu')
  const save = vi.fn().mockResolvedValueOnce('failed').mockResolvedValueOnce('saved')
  vi.stubGlobal('window', { yogurt: { share: { save }, notes: { get: async () => ({ status: 'idle', enhanced: null }) } } })
  const render = renderer(() => ShareMenu({ hasNotes: true, hasTranscript: true, trashed: false, id: 'note', shown: 'mine', status: 'idle', hasEnhanced: false, beforeUse: async () => true }))
  shareRoot(render()).onOpenChange(true)
  find(render(), 'share-export').props.onClick()
  await vi.advanceTimersByTimeAsync(2100)
  expect(() => find(render(), 'share-export-retry')).toThrow('Missing')
  const notice = toast.mock.lastCall?.[0]
  expect(notice).toMatchObject({ title: "Couldn't save the file", timeout: 0, actionProps: { children: 'Try again' } })
  await (notice!.actionProps!.onClick as Function)()
  expect(save.mock.calls).toEqual([['note', 'mine'], ['note', 'mine']])
})


it('collapses expanded results for a new search and each new button opening', async () => {
  const c = mentionComposer(false)
  c.targets.mockResolvedValue(Array.from({ length: 20 }, (_, i) => ({ kind: 'meeting', id: String(i), title: `Plan ${i}` })))
  c.popup().onOpenChange(true)
  await c.lookup()
  find(c.render(), `${c.prefix}-context-6`).props.onClick()
  find(c.render(), 'Search meetings and folders').props.onChange({ target: { value: 'Plan' } })
  await c.lookup()
  expect(find(c.render(), `${c.prefix}-context-10`).props.children[1].props.children).toBe('10 more results')
  find(c.render(), `${c.prefix}-context-10`).props.onClick()
  c.popup().onOpenChange(false)
  c.popup().onOpenChange(true)
  await c.lookup()
  expect(find(c.render(), `${c.prefix}-context-6`).props.children[1].props.children).toBe('15 more results')
})


it.each([false, true])('uses a ghost scope button only for All meetings (panel: %s)', panel => {
  const c = mentionComposer(panel)
  const scope = () => find(c.render(), 'ask-scope').props
  expect(scope().className.split(' ')).not.toContain('ghost-btn')
  expect(find(c.render(), 'ask-scope-clear').props['aria-label']).toBe('Clear meetings')
  c.initial.chips = []
  expect(scope()['aria-label']).toBe('Choose meetings or folders')
  expect(scope().className.split(' ')).toContain('ghost-btn')
})

it.each([0, 1, 2, 5])('labels a scope of %s items without truncating its count', count => {
  const chips = Array.from({ length: count }, (_, i) => ({ kind: 'meeting' as const, id: String(i), title: 'A very long meeting title '.repeat(20) }))
  const label = scopeLabel(chips)
  expect(label.name).toBe(count ? chips[0].title.trim() : 'All meetings')
  expect(label.others).toBe(count > 1 ? `and ${count - 1} more` : '')
  const contents = AskContext({ chips })
  expect(find(contents, 'ask-scope-name').props.children).toBe(label.name)
  if (count > 1) expect(find(contents, 'ask-scope-others').props.children[1].props).toMatchObject({ dir: 'ltr', children: `+${count - 1}` })
})

it('caps selected scope at three, reveals the rest, and gives query matches the full list', async () => {
  const c = mentionComposer(true)
  c.initial.chips = Array.from({ length: 5 }, (_, i) => ({ kind: i ? 'meeting' : 'folder', id: String(i), title: `Scope ${i}` }))
  c.popup().onOpenChange(true)
  await c.lookup()
  expect(find(c.render(), 'In this chat').props.children[1]).toHaveLength(3)
  expect(find(c.render(), `${c.prefix}-context-3`).props.children[1].props.children).toBe('and 2 more')
  expect(find(c.render(), `${c.prefix}-context-4`).props.children[1].props.children).toBe('Already attached')
  find(c.render(), `${c.prefix}-context-3`).props.onClick()
  expect(find(c.render(), 'In this chat').props.children[1]).toHaveLength(5)
  c.targets.mockResolvedValue([c.initial.chips[0]])
  find(c.render(), 'Search meetings and folders').props.onChange({ target: { value: 'Scope' } })
  await c.lookup()
  expect(() => find(c.render(), 'In this chat')).toThrow('Missing')
  const row = find(c.render(), `${c.prefix}-context-0`).props
  expect(row['aria-selected']).toBe(true)
  expect(row.children[1].props.children).toBe('Scope 0')
  expect(() => find(c.render(), `${c.prefix}-context-1`)).toThrow('Missing')
  row.onClick(); await c.flush()
  expect(c.removeContext).toHaveBeenCalledExactlyOnceWith(c.initial.id, c.initial.chips[0])
  expect(c.popup().open).toBe(true)
})

it.each(['picker', 'pill'])('clears saved and draft scope from the %s and keeps history', async control => {
  const c = mentionComposer(false)
  c.initial.firstChips = [...c.initial.chips]
  c.initial.draftChips = [{ kind: 'folder', id: 'pending', title: 'Pending' }]
  const scope = [...c.initial.chips, ...c.initial.draftChips]
  c.popup().onOpenChange(true)
  await c.lookup()
  find(c.render(), control === 'picker' ? 'text-action ask-picker-clear' : 'ask-scope-clear').props.onClick()
  await c.flush()
  expect(c.removeContext.mock.calls).toEqual(scope.map(chip => [c.initial.id, chip]))
  expect(c.popup().open).toBe(true)
  c.initial.chips = []; c.initial.draftChips = []
  expect(scopeLabel(c.initial.chips).name).toBe('All meetings')
  expect(() => find(c.render(), 'ask-scope-clear')).toThrow('Missing')
  expect(() => find(c.render(), 'In this chat')).toThrow('Missing')
  expect(c.initial.firstChips).toEqual([scope[0]])
})

it('retries a failed player track while keeping the healthy track mounted', async () => {
  const { Player } = await import('../src/renderer/src/components/Player')
  const hook = vi.spyOn(await import('react'), 'useImperativeHandle').mockImplementation(() => {})
  try {
    const openTranscript = vi.fn()
    const player = Player({ id: 'test', tracks: ['me', 'them'], openTranscript })!
    const render = renderer(() => (player.type as Function)(player.props))
    find(render(), 'player-audio-them').props.onError({ currentTarget: { error: { code: 2 } } })
    expect(find(render(), 'player-audio-me').key).toBe('me')
    find(render(), 'player-retry').props.onClick()
    expect(find(render(), 'player-audio-them').key).toBe('them')
    expect(find(render(), 'player-audio-me').key).toBe('me')
    for (const track of ['me', 'them']) {
      find(render(), 'player-audio-' + track).props.onError({ currentTarget: { error: { code: 4 } } })
    }
    const link = find(render(), 'player-open-transcript')
    expect(link.type).toBe('a')
    expect(link.props.href).toBe('#transcript-lines')
    expect(find(render(), 'player-retry').props.className).toBe('workspace-button')
    link.props.onClick({ preventDefault() {} })
    expect(openTranscript).toHaveBeenCalledOnce()
  } finally { hook.mockRestore() }
})


it('adds only pending scope after a chat starts and disables toggles during an answer', async () => {
  const c = mentionComposer(true)
  c.initial.firstChips = [...c.initial.chips]
  c.popup().onOpenChange(true)
  await c.lookup()
  find(c.render(), `${c.prefix}-context-1`).props.onClick()
  await c.flush()
  expect(c.context).toHaveBeenCalledWith(c.initial.id, [{ kind: 'meeting', id: 'meeting', title: 'Planning review' }])
  c.initial.turns = [{ id: 1, question: 'Question', answer: '', status: 'answering', sources: [] }]
  const row = find(c.render(), `${c.prefix}-context-0`).props
  expect(row.disabled).toBe(true)
  row.onClick(); await c.flush()
  expect(c.removeContext).not.toHaveBeenCalled()
})


it('toggles query matches repeatedly without closing (mouse)', async () => {
  const c = mentionComposer(false)
  c.initial.chips = []
  const target = { kind: 'folder' as const, id: 'planning', title: 'Planning' }
  c.targets.mockResolvedValue([target])
  c.context.mockImplementation(async (_id, chips) => { c.initial.chips = chips })
  c.removeContext.mockImplementation(async () => { c.initial.chips = [] })
  c.popup().onOpenChange(true)
  find(c.render(), 'Search meetings and folders').props.onChange({ target: { value: 'Plan' } })
  await c.lookup()
  for (const checked of [true, false, true]) {
    find(c.render(), `${c.prefix}-context-0`).props.onClick()
    await c.flush()
    expect(find(c.render(), `${c.prefix}-context-0`).props['aria-selected']).toBe(checked)
    expect(c.popup().open).toBe(true)
    expect(c.input().value).toBe('Keep this question')
  }
  c.popup().onOpenChange(false)
  c.popup().children[1].props.children.props.children.props.finalFocus()
  expect(c.caret.setSelectionRange).toHaveBeenCalledWith(5, 9)
})

it('Enter picks a query match and closes the picker, back to the question', async () => {
  const c = mentionComposer(false)
  c.initial.chips = []
  const target = { kind: 'folder' as const, id: 'planning', title: 'Planning' }
  c.targets.mockResolvedValue([target])
  c.context.mockImplementation(async (_id, chips) => { c.initial.chips = chips })
  c.popup().onOpenChange(true)
  find(c.render(), 'Search meetings and folders').props.onChange({ target: { value: 'Plan' } })
  await c.lookup()
  c.key(find(c.render(), 'Search meetings and folders').props, 'Enter')
  await c.flush()
  expect(c.context).toHaveBeenCalledWith(expect.anything(), [target])
  expect(c.popup().open).toBe(false)
  expect(c.input().value).toBe('Keep this question')
})

it('keeps checked scope and reports failed removal without closing', async () => {
  const c = mentionComposer(true)
  c.removeContext.mockRejectedValue(new Error('write failed'))
  c.popup().onOpenChange(true)
  await c.lookup()
  find(c.render(), `${c.prefix}-context-0`).props.onClick()
  await c.flush()
  expect(find(c.render(), `${c.prefix}-context-0`).props['aria-selected']).toBe(true)
  expect(find(c.render(), 'chat-send-error').props.role).toBe('alert')
  expect(c.popup().open).toBe(true)
  expect(c.input().readOnly).toBe(false)
})


it('uses a required native clock and keeps incomplete times out of the upload', async () => {
  const { AudioUploadWhen } = await import('../src/renderer/src/components/AudioUploadWhen')
  const at = +new Date(2025, 0, 3, 8), onChange = vi.fn()
  const fields = renderer(() => AudioUploadWhen({ at, durationMs: 60000, onChange }))
  const render = () => find(fields(), 'Start time').props
  expect(render()).toMatchObject({ type: 'time', required: true })
  const field = { value: '', setCustomValidity: vi.fn() }
  render().onChange({ currentTarget: field })
  render().onBlur({ currentTarget: field })
  expect(render()['aria-invalid']).toBe(true)
  expect(find(fields(), 'upload-time-error').props.id).toBe(render()['aria-describedby'])
  expect(onChange).not.toHaveBeenCalled()
  field.value = '23:59'
  render().onChange({ currentTarget: field })
  expect(onChange).toHaveBeenLastCalledWith(+new Date(2025, 0, 3, 23, 59))
  expect(render()['aria-invalid']).toBeUndefined()
})


it('prefills a reopened picker and anchors it to the composer without sideways fallback', async () => {
  const c = mentionComposer(false)
  find(c.render(), 'ask-scope').props.onPointerEnter()
  await c.flush()
  c.popup().onOpenChange(true)
  expect(find(c.render(), `${c.prefix}-context-1`).props.children[1].props.children).toBe('Planning review')
  const positioner = find(c.render(), 'ask-selector-positioner').props
  expect(positioner.anchor).toBe(find(c.render(), `${c.prefix}-box`).props.ref)
  expect(positioner.collisionAvoidance).toEqual({ fallbackAxisSide: 'none' })
  expect(positioner.align).toBe('start')
  expect(positioner.sideOffset).toBe(6)
})

it('checks an inline match already in scope and consumes its mention without adding it twice', async () => {
  const c = mentionComposer(false, '')
  c.targets.mockResolvedValue([c.initial.chips[0]])
  c.type('@Already')
  await c.lookup()
  const row = find(c.render(), `${c.prefix}-context-0`).props
  expect(row.children[2].type).toBe(Check)
  c.key(c.input(), 'Enter')
  await c.flush()
  expect(c.context).not.toHaveBeenCalled()
  expect(c.removeContext).not.toHaveBeenCalled()
  expect(c.input().value).toBe('')
  expect(c.input()['aria-expanded']).toBe(false)
})

it.each([false, true])('keeps Copy on the current answer without revealing older controls during streaming (panel: %s)', panel => {
  vi.stubGlobal('document', { body: {} })
  vi.stubGlobal('window', { yogurt: { conversations: {} } })
  const initial: ConversationView = { id: 'copy-visibility', title: '', draft: '', chips: [], draftChips: [], firstChips: [], waitsForMeeting: false, waitsForModel: false,
    turns: [1, 2, 3].map(id => ({ id, question: 'What changed?', answer: 'The release is ready.', status: 'done', sources: [], createdAt: id })) }
  const render = renderer(() => AskConversation({ id: initial.id, initial, panel, onSelect() {}, onDeleted() {}, onSource() {} }))
  const turns = () => find(render(), 'ask-thread-content').props.children.props.children[0] as ReactElement<any>[]
  expect(turns().map(turn => turn.props.showCopy)).toEqual([false, false, true])
  initial.turns[2].status = 'answering'
  expect(turns().map(turn => turn.props.showCopy)).toEqual([false, false, true])
  initial.turns[2].status = 'waiting'
  expect(turns().map(turn => turn.props.showCopy)).toEqual([false, false, true])
  initial.turns[2].status = 'failed'
  initial.turns[2].answer = ''
  expect(turns().map(turn => turn.props.showCopy)).toEqual([false, false, true])
})

it('hands the same shell from the Mac launch to a read error, checking and the ready workspace', async () => {
  vi.useFakeTimers()
  let checking!: (s: { phase: string }) => void
  vi.stubGlobal('window', { innerWidth: 1100, yogurt: { platform: 'darwin',
    setup: { state: vi.fn().mockRejectedValue(new Error('read')), onState: (update: typeof checking) => { checking = update; return () => {} } },
    onboarding: { plan: async () => ({ steps: [], intro: false }) },
  } })
  const render = renderer(App)
  let tree = render()
  expect(find(tree, 'MacLaunch').props.active).toBe(true)
  const shell = find(tree, 'app-shell')
  expect(shell.props.inert).toBe(true)
  const [readSetup, readPlan] = vi.mocked(useEffect).mock.calls.slice(2, 4)
  readSetup[0](); readPlan[0]()
  await Promise.resolve()
  tree = render()
  expect(find(tree, 'MacLaunch').props.active).toBe(false)
  expect(find(tree, 'ReadError').props.testId).toBe('setup-read-error')
  checking({ phase: 'checking' })
  expect(find(render(), 'MacLaunch').props.active).toBe(true)
  checking({ phase: 'ready' })
  render()
  vi.mocked(useEffect).mock.calls[4][0]() // readiness releases the launch hold
  vi.runAllTimers()
  tree = render()
  expect(find(tree, 'app-shell').type).toBe(shell.type)
  expect(find(tree, 'app-shell').props.inert).toBeUndefined()
  expect(find(tree, 'MacLaunch').props.active).toBe(false)
  const workspace = find(tree, 'Workspace')
  expect(workspace.props.route).toBe('')
})

it.each([false, true])('Settings preserves its note, history and sidebar (collapsed: %s)', async collapsed => {
  vi.useFakeTimers()
  const go = vi.fn()
  vi.stubGlobal('window', { innerWidth: collapsed ? 800 : 1100, yogurt: {
    nav: { go }, setup: { state: async () => ({ phase: 'ready' }), onState: vi.fn() },
    onboarding: { plan: async () => ({ steps: [], intro: false }) },
  } })
  const draw = renderer(App)
  draw()
  const [setup, plan] = vi.mocked(useEffect).mock.calls.slice(2, 4)
  setup[0](); plan[0](); await Promise.resolve()
  draw(); vi.mocked(useEffect).mock.calls[4][0](); vi.runAllTimers()
  const workspace = () => find(draw(), 'Workspace').props
  workspace().go('/note/standup')
  go.mockClear()
  workspace().go('/settings/calendar')
  expect(workspace().route).toBe('/note/standup')
  expect(workspace().collapsed).toBe(collapsed)
  expect(find(draw(), 'SettingsModal').props.focus).toBe('calendar')
  workspace().go('/settings/recordings')
  expect(find(draw(), 'SettingsModal').props.focus).toBe('recordings')
  find(draw(), 'SettingsModal').props.onClose()
  expect(() => find(draw(), 'SettingsModal')).toThrow()
  expect(go).not.toHaveBeenCalled()
  workspace().back()
  expect(workspace().route).toBe('')
  workspace().forward()
  expect(workspace().route).toBe('/note/standup')
})

it('indexes the Markdown folder setting in Storage & backup in every language', async () => {
  const { Settings } = await import('../src/renderer/src/screens/Settings')
  const { LOCALES, setLanguage, t } = await import('../src/shared/i18n')
  vi.stubGlobal('window', { yogurt: { capabilities: {} } })
  try {
    for (const { id } of LOCALES) {
      setLanguage(id)
      const page = find(renderer(() => Settings({ focus: 'general', indexing: true }))(), 'settings-page-storage')
      expect(page.props.hidden).toBe(true)
      const backup = find(page, 'Backup')
      const autoExport = find(renderer(() => (backup.type as Function)(backup.props))(), 'AutoExport')
      const tree = renderer(() => (autoExport.type as Function)(autoExport.props))()
      const label = find(tree, 'settings-label').props
      expect(label.children).toBe(t('Save a copy of each meeting to a folder'))
      expect(label['data-settings-keywords']).toBe(t('Each meeting is saved as a Markdown file and kept up to date. Works with Obsidian, Dropbox and Google Drive.'))
      expect(label['data-settings-keywords'].toLowerCase()).toContain('markdown')
    }
  } finally { setLanguage('en') }
})


it('indexes transcription timing in Recording & notes in every language', async () => {
  const { Settings } = await import('../src/renderer/src/screens/Settings')
  const { LOCALES, setLanguage, t } = await import('../src/shared/i18n')
  vi.stubGlobal('window', { yogurt: { capabilities: {} } })
  try {
    for (const { id } of LOCALES) {
      setLanguage(id)
      const page = find(renderer(() => Settings({ focus: 'general', indexing: true }))(), 'settings-page-recording')
      expect(page.props.hidden).toBe(true)
      const control = find(page, 'settings-transcription-timing')
      expect(control.props.value).toBe('live')
      expect(control.props['aria-describedby']).toBe('transcription-timing-description')
      expect(find(page, 'transcription-timing-description').props.children).toBe(t('Yogurt transcribes while you record.'))
      const summary = find(page, 'settings-summary-timing')
      expect(summary.props.value).toBe('after-call')
      expect(find(page, 'summary-timing-description').props.children).toBe(t('Yogurt writes a summary when the transcript is ready.'))
    }
  } finally { setLanguage('en') }
})

it('associates both timing selects with their exact visible names before and after clearing Settings search', async () => {
  const { Settings } = await import('../src/renderer/src/screens/Settings')
  vi.stubGlobal('window', { yogurt: { capabilities: {} } })
  let indexing = true
  const draw = renderer(() => Settings({ focus: 'recording', indexing }))
  for (const searching of [true, false]) {
    indexing = searching
    const page = find(draw(), 'settings-page-recording')
    const labels: ReactElement<any>[] = []
    const visit = (node: ReactNode) => {
      if (Array.isArray(node)) { node.forEach(visit); return }
      if (!node || typeof node !== 'object' || !('props' in node)) return
      const element = node as ReactElement<any>
      if (element.type === 'label') labels.push(element)
      visit(element.props.children)
    }
    visit(page)
    for (const [id, name] of [['settings-transcription-timing', 'Transcribe'], ['settings-summary-timing', 'Summary']]) {
      const control = find(page, id)
      expect(control.type).toBe(SettingsSelect)
      expect(labels.filter(label => label.props.htmlFor === control.props.id).map(label => label.props.children)).toEqual([name])
    }
  }
})

it('filters picker choices, toggles with Space and Return, wraps arrows and restores focus on Escape', () => {
  const doc = { activeElement: null as unknown }
  vi.stubGlobal('document', doc)
  let values: string[] = []
  const change = vi.fn((next: string[]) => { values = next })
  const choices = [{ value: 'fieldnote.example', label: 'fieldnote.example' }, { value: 'reed.example', label: 'reed.example' }]
  const rows = choices.map(c => ({ dataset: { filterChoice: c.value }, focus: vi.fn(function(this: unknown) { doc.activeElement = this }), scrollIntoView: vi.fn() }))
  const draw = renderer(() => SearchFilter({ label: 'Company', values, choices, multiple: true, change })) as () => ReactElement<any>
  let tree = draw()
  const trigger = { focus: vi.fn() }, input = {}
  find(tree, 'result-filter-trigger').props.ref.current = trigger
  find(tree, 'Search…').props.ref.current = input
  const popup = () => find(draw(), 'ask-picker search-filter-picker').props
  popup().ref.current = { querySelectorAll: () => rows }
  tree.props.onOpenChange(true)
  doc.activeElement = input
  const key = (key: string, isComposing = false) => popup().onKeyDown({ key, nativeEvent: { isComposing }, preventDefault() {}, stopPropagation() {} })
  key('ArrowUp'); expect(doc.activeElement).toBe(rows[1])
  key('ArrowDown'); expect(doc.activeElement).toBe(rows[0])
  key(' '); expect(values).toEqual(['fieldnote.example'])
  key('ArrowDown'); key('Enter'); expect(values).toEqual(['fieldnote.example', 'reed.example'])
  expect(draw().props.open).toBe(true)
  expect(find(draw(), 'result-filter-trigger').props.children[0].props.children).toBe('Company: 2')
  key(' ', true); expect(values).toHaveLength(2)
  key(' '); expect(values).toEqual(['fieldnote.example'])
  find(draw(), 'Search…').props.onChange({ target: { value: 'REED' } })
  const matches = popup().children[1].props.children[0]
  expect(matches).toHaveLength(1)
  expect(matches[0].props.children.at(-1).props.children).toBe('reed.example')
  expect(values).toEqual(['fieldnote.example'])
  doc.activeElement = input
  popup().ref.current = { querySelectorAll: () => [rows[1]] }
  key('Enter'); expect(values).toHaveLength(2)
  key('Escape'); expect(draw().props.open).toBe(false)
  expect(trigger.focus).toHaveBeenCalledWith({ preventScroll: true })
  find(draw(), 'Clear Company').props.onClick()
  expect(values).toEqual([])
  expect(rows[0].scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
})

it('keeps single-choice pickers unfiltered and closes after choosing', () => {
  let values: string[] = []
  const draw = renderer(() => SearchFilter({ label: 'Date', values, choices: [{ value: '7', label: 'Last 7 days' }], change: next => { values = next } })) as () => ReactElement<any>
  const tree = draw()
  tree.props.onOpenChange(true)
  expect(() => find(draw(), 'Search…')).toThrow('Missing Search…')
  const option = find(draw(), 'ask-picker-results').props.children[0][0]
  expect(option.props.role).toBe('radio')
  option.props.onClick()
  expect(values).toEqual(['7'])
  expect(draw().props.open).toBe(false)
  expect(find(draw(), 'result-filter-trigger').props.children[0].props.children).toBe('Last 7 days')
})

it.each([null, 'saved-thread'])('puts Recent conversations in the top bar for Ask %s, returning focus to its trigger', id => {
  const actions = {}, getElementById = vi.fn(() => actions)
  vi.stubGlobal('document', { getElementById })
  const draw = renderer(() => ChatPage({ id, go() {}, openSource() {} }))
  draw()
  vi.mocked(useLayoutEffect).mock.calls[0][0]()
  const tree = draw(), trigger = find(tree, 'chat-recent')
  expect(getElementById).toHaveBeenCalledWith('workspace-note-actions')
  expect(trigger.props.className).toBe('ghost-btn workspace-icon')
  expect(trigger.props['aria-label']).toBe('Recent conversations')
  expect(find(tree, 'ActionTooltipPopup').props.label).toBe('Recent conversations')
  expect(find(tree, 'chat-recent-list').props.finalFocus).toBe(trigger.props.ref)
  expect(find(tree, 'StartRecording')).toBeDefined()
  expect(() => find(tree, 'ask-page-toolbar')).toThrow('Missing')
})

it('keeps full search without an in-page Back row', () => {
  const search = renderer(() => MeetingSearch({ state: { text: '' }, change() {}, position: { current: 0 }, open() {} }))()
  expect(() => find(search, 'BackButton')).toThrow('Missing BackButton')
})


it('marks the default sort choice as selected before a filter is set', () => {
  const tree = renderer(() => SearchFilter({ label: 'Best match', choices: [{ value: '', label: 'Best match' }, { value: 'newest', label: 'Newest' }], change() {} }))()
  const first = find(tree, 'ask-picker-results').props.children[0][0]
  expect(first.props['aria-checked']).toBe(true)
  expect(first.props.children[1].type).toBe(Check)
})


it('keeps the same toast host after newly portaled Ask anchors and inside open Ask dialogs', () => {
  const host = {
    parentElement: null as any, beside: false,
    hasAttribute: () => host.beside,
    toggleAttribute: (_: string, value: boolean) => { host.beside = value },
    querySelector: () => null, remove: vi.fn(),
  }
  const parent = () => {
    const element = { lastElementChild: null as any, append: vi.fn((node: typeof host) => { node.parentElement = element; element.lastElementChild = node }) }
    return element
  }
  const body = parent()
  vi.stubGlobal('document', { body, createElement: () => host })
  renderer(() => TrashToast({ go() {}, route: '' }))()
  const dispose = vi.mocked(useLayoutEffect).mock.calls.find(([, deps]) => deps?.[0] === host)![0]() as () => void
  try {
    expect(body.lastElementChild).toBe(host)
    // A note arrives after the stack has already mounted on another page.
    body.lastElementChild = { className: 'note-floating-ask' }
    renderer(() => Ask({ id: 'new-note', recording: false, anchor: null, onSource() {} }))()
    vi.mocked(useLayoutEffect).mock.calls.find(([, deps]) => deps?.[1] === 'new-note')![0]()
    expect(body.lastElementChild).toBe(host)
    expect(body.append).toHaveBeenCalledTimes(2)
    setToastDialog(null)
    expect(body.append).toHaveBeenCalledTimes(2)
    const dialog = parent()
    setToastDialog(dialog as unknown as HTMLDialogElement, true)
    expect(host.parentElement).toBe(dialog)
    expect(host.beside).toBe(true)
    setToastDialog(dialog as unknown as HTMLDialogElement, true)
    expect(dialog.append).toHaveBeenCalledOnce()
    setToastDialog(null)
    expect(host.parentElement).toBe(body)
    expect(body.lastElementChild).toBe(host)
    expect(host.beside).toBe(false)
  } finally { dispose() }
})

it('focuses the committed calendar card after link and unlink, independent of the IPC reply', async () => {
  const linkEvent = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('window', { yogurt: { capabilities: { calendar: true }, meetings: { linkEvent } } })
  const frame = vi.fn()
  vi.stubGlobal('requestAnimationFrame', frame)
  let meeting = { id: 'focus-note', title: 'Planning', startedAt: Date.now(), eventId: null, state: 'done' } as any
  const renderChip = renderer(() => NoteDate({ m: meeting }))
  find(renderChip(), 'note-date').props.onClick({ detail: 1 })
  const initial = find(renderChip(), 'DateCard')
  const Card = initial.type as (props: any) => ReactNode
  const draw = renderer(() => Card({ ...initial.props, m: meeting }))
  const heading = { focus: vi.fn() }, toggle = { focus: vi.fn() }
  let tree = draw()
  const headingRef = find(tree, 'note-date-heading').props.ref
  headingRef.current = heading
  const focusCommit = () => vi.mocked(useLayoutEffect).mock.calls.find(([, deps]) => deps?.length === 2 && deps[0] === meeting.eventId && typeof deps[1] === 'boolean')![0]()
  focusCommit()
  expect(heading.focus).not.toHaveBeenCalled()
  const picker = find(tree, 'EventPicker')
  const event = { id: 'linked', title: 'Planning', start: meeting.startedAt, end: meeting.startedAt + 60_000 }
  const Picker = picker.type as (props: any) => ReactNode
  const pick = renderer(() => Picker({ ...picker.props, result: { status: 'granted', events: [event] } }))()
  find(pick, 'note-date-event').props.onClick()
  await Promise.resolve(); await Promise.resolve()
  expect(linkEvent).toHaveBeenCalledWith(meeting.id, 'linked', meeting.startedAt)
  expect(frame).not.toHaveBeenCalled()
  expect(heading.focus).not.toHaveBeenCalled()
  // The meeting notification arrives after the reply, removing the old heading.
  meeting = { ...meeting, eventId: 'linked' }
  tree = draw(); tree = draw()
  find(tree, 'note-date-events-toggle').props.ref.current = toggle
  headingRef.current = null
  focusCommit()
  expect(toggle.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true })
  draw(); focusCommit()
  expect(toggle.focus).toHaveBeenCalledOnce()
  const toggleRef = find(tree, 'note-date-events-toggle').props.ref
  const linkedPicker = find(tree, 'EventPicker')
  linkedPicker.props.onLinking(true)
  meeting = { ...meeting, eventId: null }
  tree = draw(); tree = draw()
  toggleRef.current = null
  find(tree, 'note-date-heading').props.ref.current = heading
  focusCommit()
  expect(heading.focus).not.toHaveBeenCalled()
  // The reverse order: the new card arrived while the request still disabled its controls.
  linkedPicker.props.onLinking(false)
  draw(); focusCommit()
  expect(heading.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true })
})


it('opens Shared links from the Settings navigation and focuses its heading', async () => {
  const { Settings } = await import('../src/renderer/src/screens/Settings')
  const { SettingsSidebar } = await import('../src/renderer/src/components/SettingsSidebar')
  const { SharedLinks } = await import('../src/renderer/src/screens/SharedLinks')
  const { sectionFor } = await import('../src/renderer/src/settingsSections')
  const { isAppRoute } = await import('../src/shared/routes')
  vi.stubGlobal('window', { yogurt: { capabilities: {} } })
  expect(isAppRoute('/settings/shared-links')).toBe(true)
  expect(sectionFor('shared-links')).toBe('shared-links')
  const go = vi.fn()
  const sidebar = renderer(() => SettingsSidebar({ focus: 'general', go, onFilter() {} }))
  find(sidebar(), 'settings-nav-shared-links').props.onClick()
  expect(go).toHaveBeenCalledExactlyOnceWith('/settings/shared-links')
  let focus = 'general'
  const settings = renderer(() => Settings({ focus }))
  settings()
  focus = 'shared-links'
  const { headingRef } = find(settings(), 'SharedLinks').props
  headingRef.current = { focus: vi.fn() }
  vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.length === 1 && deps[0] === focus)![0]()
  expect(headingRef.current.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true })
  const heading = find(renderer(() => SharedLinks({ headingRef }))(), 'native-library links-library').props.children[0]
  expect(heading.props.ref).toBe(headingRef)
  expect(heading.props.tabIndex).toBe(-1)
})

it('appends Shared links as the end approaches, searches all records, and opens surviving ended meetings', async () => {
  const { SharedLinks } = await import('../src/renderer/src/screens/SharedLinks')
  const rows = Array.from({ length: 85 }, (_, i) => ({ id: `link-${i}`, meetingId: `note-${i}`, title: `Meeting ${i}`, startedAt: 0, createdAt: i, expiresAt: 9e12, status: 'live', transcript: false, meetingDeleted: false }))
  rows.push(...[false, true].map((meetingDeleted, i) => ({ ...rows[0], id: `ended-${i}`, meetingId: `past-${i}`, title: 'Past meeting', status: 'ended', meetingDeleted })))
  const go = vi.fn(), disconnect = vi.fn(), observe = vi.fn()
  let intersect!: (entries: { isIntersecting: boolean }[]) => void
  vi.stubGlobal('IntersectionObserver', class { constructor(callback: typeof intersect) { intersect = callback } observe = observe; disconnect = disconnect })
  vi.stubGlobal('window', { yogurt: { nav: { go }, platform: 'darwin', share: { list: async () => rows, onChange: () => () => {} }, meetings: { onChange: () => () => {} } } })
  const draw = renderer(() => SharedLinks())
  draw()
  const cleanup = vi.mocked(useEffect).mock.calls[0][0]()
  try {
    await Promise.resolve(); await Promise.resolve()
    let tree = draw()
    const all = (node: ReactNode): ReactElement<any>[] => Array.isArray(node) ? node.flatMap(all) : node && typeof node === 'object' && 'props' in node ? [node as ReactElement<any>, ...all((node as ReactElement<any>).props.children)] : []
    const rendered = () => all(draw()).filter(el => el.props['data-testid'] === 'shared-row')
    expect(rendered()).toHaveLength(40)
    all(tree).find(el => el.props.className === 'native-library links-library')!.props.ref.current = { scrollTo: vi.fn() }
    find(tree, 'links-more').props.ref({})
    draw()
    const stop = vi.mocked(useEffect).mock.calls.at(-1)![0]()
    intersect([{ isIntersecting: true }]); tree = draw()
    expect(rendered()).toHaveLength(80)
    if (typeof stop === 'function') stop()
    find(tree, 'Search shared links').props.onChange({ target: { value: 'Meeting 0' } })
    expect(rendered()).toHaveLength(1)
    expect(find(draw(), 'links-results').props.children).toBe('1 link')
    find(draw(), 'Search shared links').props.onChange({ target: { value: '' } })
    const ended = all(draw()).find(el => el.props.id === 'links-ended-tab')!
    ended.props.onClick()
    expect(rendered()).toHaveLength(2)
    const buttons = rendered().flatMap(all).filter(el => el.type === 'button')
    expect(buttons).toHaveLength(1)
    buttons[0].props.onClick()
    expect(go).toHaveBeenCalledExactlyOnceWith('/note/past-0')
    expect(JSON.stringify(rendered())).not.toContain('https://yogurt.so/s/')
    expect(observe).toHaveBeenCalledOnce()
  } finally { if (typeof cleanup === 'function') cleanup() }
})


it('keeps legal links in General and opens them through the external-link handler', async () => {
  const { Settings } = await import('../src/renderer/src/screens/Settings')
  vi.stubGlobal('window', { yogurt: { capabilities: {} } })
  const legal = find(renderer(() => Settings({ focus: 'general' }))(), 'settings-description settings-legal')
  const links = (legal.props.children as ReactElement<any>[]).filter(child => child?.type === 'a')
  expect(links.map(link => [link.props.children, link.props.href])).toEqual([
    ['Terms of Service', 'https://yogurt.so/terms'], ['Privacy Policy', 'https://yogurt.so/privacy'],
  ])
  for (const link of links) expect(link.props).toMatchObject({ target: '_blank', rel: 'noopener noreferrer' })
})

it.each([0, 3, 9, 10, 85])('offers search based on the current tab count (%s), not the combined count or filtered matches', async count => {
  const { SharedLinks } = await import('../src/renderer/src/screens/SharedLinks')
  const rows = ['live', 'ended'].flatMap(status => Array.from({ length: count }, (_, i) => ({ id: `${status}-${i}`, title: `Meeting ${i}`, status, createdAt: 0, expiresAt: 9e12 })))
  vi.stubGlobal('window', { yogurt: { platform: 'darwin', share: { list: async () => rows, onChange: () => () => {} }, meetings: { onChange: () => () => {} } } })
  const draw = renderer(() => SharedLinks())
  draw()
  const cleanup = vi.mocked(useEffect).mock.calls[0][0]()
  try {
    await Promise.resolve()
    if (!count) {
      expect(find(draw(), 'LibraryEmpty').props.testId).toBe('shared-links-none')
      for (const control of ['links-open-tab', 'links-ended-tab', 'Search shared links', 'trash-note']) expect(() => find(draw(), control)).toThrow('Missing')
      return
    }
    for (const scope of ['open', 'ended']) {
      find(draw(), `links-${scope}-tab`).props.onClick()
      expect(find(draw(), 'trash-note').props.children).toBe(scope === 'open' ? 'Open links can still be read. Stop sharing to remove access.' : 'Kept on this Mac, even after the meeting is deleted.')
      if (count < 10) expect(() => find(draw(), 'Search shared links')).toThrow('Missing')
      else {
        expect(find(draw(), 'Search shared links').props.value).toBe('')
        find(draw(), 'Search shared links').props.onChange({ target: { value: 'Meeting 0' } })
        expect(find(draw(), 'links-results').props.children).toBe('1 link')
        expect(find(draw(), 'Search shared links').props.value).toBe('Meeting 0')
      }
    }
  } finally { if (typeof cleanup === 'function') cleanup() }
})

it('does not leave a hidden filter when a tab drops below ten links', async () => {
  const { SharedLinks } = await import('../src/renderer/src/screens/SharedLinks')
  const rows = Array.from({ length: 10 }, (_, i) => ({ id: `link-${i}`, title: `Meeting ${i}`, status: 'live', createdAt: 0, expiresAt: 9e12 }))
  const list = vi.fn(async () => rows)
  let changed!: () => void
  vi.stubGlobal('window', { yogurt: { platform: 'darwin', share: { list, onChange: (fn: () => void) => { changed = fn; return () => {} } }, meetings: { onChange: () => () => {} } } })
  const draw = renderer(() => SharedLinks())
  draw()
  const cleanup = vi.mocked(useEffect).mock.calls[0][0]()
  try {
    await Promise.resolve()
    find(draw(), 'Search shared links').props.onChange({ target: { value: 'missing' } })
    expect(find(draw(), 'links-results').props.children).toBe('No matches')
    list.mockResolvedValueOnce(rows.slice(0, 3)); changed(); await Promise.resolve()
    const tree = draw()
    expect(() => find(tree, 'Search shared links')).toThrow('Missing')
    expect(find(tree, 'links-results').props.children).toBe('')
    expect(find(tree, 'shared-row')).toBeDefined()
    vi.mocked(useEffect).mock.calls[1][0]()
    changed(); await Promise.resolve()
    expect(find(draw(), 'Search shared links').props.value).toBe('')
  } finally { if (typeof cleanup === 'function') cleanup() }
})

it('puts shared contents before the date and says an ended link status once', async () => {
  const { SharedLinks } = await import('../src/renderer/src/screens/SharedLinks')
  const date = new Date(2026, 11, 9).getTime()
  const rows = ['live', 'ended', 'expired'].map((status, i) => ({ id: status, title: `Meeting ${i}`, status, createdAt: date, endedAt: date, expiresAt: date, transcript: i === 2 }))
  vi.stubGlobal('window', { yogurt: { platform: 'darwin', share: { list: async () => rows, onChange: () => () => {} }, meetings: { onChange: () => () => {} } } })
  const draw = renderer(() => SharedLinks())
  const words = (node: ReactNode): string => Array.isArray(node) ? node.map(words).join('') : typeof node === 'string' ? node : node && typeof node === 'object' && 'props' in node ? words((node as ReactElement<any>).props.children) : ''
  draw()
  const cleanup = vi.mocked(useEffect).mock.calls[0][0]()
  try {
    await Promise.resolve()
    expect(words(find(draw(), 'links-panel'))).toContain('Summary, shared Dec 9Ends Dec 9')
    find(draw(), 'links-ended-tab').props.onClick()
    const ended = words(find(draw(), 'links-panel'))
    expect(ended).toContain('Summary, shared Dec 9Stopped Dec 9')
    expect(ended).toContain('Summary and transcript, shared Dec 9Expired Dec 9')
    expect(ended).not.toContain('No longer shared')
  } finally { if (typeof cleanup === 'function') cleanup() }
})

it.each([1, 0])('toggles the selected agenda event and switches events with activation detail %i', async detail => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 11, 12))
  const events = ['first', 'second'].map(id => ({ id, title: id, start: Date.now(), end: Date.now() + 60_000, attendees: [], url: null }))
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {}, yogurt: {
    calendar: { day: async () => ({ status: 'granted', events }), onChange: () => () => {}, onEventsChange: () => () => {} }, meetings: { onChange: () => () => {} },
  } })
  const draw = renderer(() => Agenda({ revision: 0, onStart: async () => {}, onOpen() {} }))
  draw()
  const cleanup = vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.length === 3 && typeof deps[0] === 'function')![0]()
  for (let n = 0; n < 6; n++) await Promise.resolve()
  const rows = () => find(draw(), 'coming-up').props.children
  const first = { focus: vi.fn() }, second = { focus: vi.fn() }
  // Native buttons route click, Enter and Space through the same onClick handler.
  const { Event } = await import('../src/renderer/src/components/Agenda')
  const activate = (index: number, button: typeof first) => find(renderer(() => Event(rows()[index].props))(), 'event-details').props.onClick({ currentTarget: button, detail })
  activate(0, first)
  expect(rows()[0].props.selected).toBe(true)
  activate(0, first)
  expect(rows().every((row: ReactElement<any>) => !row.props.selected)).toBe(true)
  expect(first.focus).toHaveBeenCalledOnce()
  activate(0, first); activate(1, second)
  expect(rows().map((row: ReactElement<any>) => row.props.selected)).toEqual([false, true])
  activate(1, second)
  expect(second.focus).toHaveBeenCalledOnce()
  cleanup?.()
})

it('retains a rejected inline folder name, retries it, and lets Escape discard it', async () => {
  const { Folder: FolderPage } = await import('../src/renderer/src/screens/Folder')
  const folder = { id: 'f', name: 'Original', icon: 'folder', color: 'teal', count: 0, createdAt: 1 } as Folder
  const rename = vi.fn().mockRejectedValueOnce(new Error('disk')).mockResolvedValue(undefined)
  vi.stubGlobal('window', { yogurt: { folders: { rename } } })
  const page = renderer(() => FolderPage({ folder, open() {}, onUploaded() {} }))()
  const title = find(page, 'FolderTitle')
  const draw = renderer(() => (title.type as (p: any) => ReactNode)(title.props))
  find(draw(), 'folder-title').props.children.props.onClick()
  const input = () => find(draw(), 'folder-title-input')
  input().props.onChange({ target: { value: 'Attempted name' } })
  input().props.onBlur()
  for (let n = 0; n < 4; n++) await Promise.resolve()
  expect(input().props.value).toBe('Attempted name')
  expect(input().props['aria-invalid']).toBe(true)
  expect(find(draw(), 'folder-title-error').props.children).toBe("Couldn't rename this folder.")
  input().props.onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() {} })
  for (let n = 0; n < 4; n++) await Promise.resolve()
  expect(rename).toHaveBeenNthCalledWith(2, 'f', 'Attempted name')
  expect(() => input()).toThrow('Missing')
  find(draw(), 'folder-title').props.children.props.onClick()
  input().props.onChange({ target: { value: 'Cancelled name' } })
  input().props.onKeyDown({ key: 'Escape', nativeEvent: {} })
  expect(rename).toHaveBeenCalledTimes(2)
  expect(() => input()).toThrow('Missing')
})

it.each(['false', 'rejection'])('keeps the saved microphone on %s and retries the same device', async failure => {
  const { MicMenu } = await import('../src/renderer/src/components/MicMenu')
  const toast = watchRetryToast(), close = vi.spyOn(toasts, 'close')
  const view = { choice: null, using: 'Built-in', defaultName: 'Built-in', devices: [{ id: 'usb', name: 'USB' }] }
  const setMic = vi.fn().mockImplementationOnce(() => failure === 'false' ? Promise.resolve(false) : Promise.reject(new Error('unavailable')))
    .mockImplementation(async (id) => { view.choice = id; view.using = 'USB'; return true })
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {}, yogurt: { audio: { mics: async () => ({ ...view }), setMic, onMics: () => () => {} } } })
  const draw = renderer(() => MicMenu({ recording: false }))
  draw(); const cleanup = vi.mocked(useEffect).mock.calls[0][0]()
  await Promise.resolve(); await Promise.resolve()
  find(draw(), 'rec-mic-chip').props.onClick({ detail: 1 })
  find(draw(), 'mic-option').props.onClick()
  for (let n = 0; n < 8; n++) await Promise.resolve()
  expect(find(draw(), 'rec-mic').props.children).toBe('Built-in')
  const error = toast.mock.lastCall![0]
  expect(error.title).toBe("Couldn't change the microphone.")
  expect(error.actionProps!.children).toBe('Try again')
  await (error.actionProps!.onClick as () => Promise<void>)()
  expect(setMic).toHaveBeenNthCalledWith(2, 'usb')
  expect(find(draw(), 'rec-mic').props.children).toBe('USB')
  expect(close).toHaveBeenCalledWith('microphone-save-error')
  cleanup?.(); close.mockRestore()
})

it('names an empty search and clears filters without discarding the query or sort', async () => {
  vi.useFakeTimers()
  const { LibraryEmpty } = await import('../src/renderer/src/screens/Home')
  let state: SearchRequest = { text: 'missing phrase', newest: true, offset: 50, people: [{ name: 'Mara', email: null }], folders: ['f'], companies: ['example.test'], field: 'summary', date: { start: 1, end: 10 } }
  vi.stubGlobal('window', { yogurt: { search: { page: async () => ({ results: [], total: 0 }) } } })
  const position = { current: 40 }
  const draw = renderer(() => MeetingSearch({ state, position, change: value => { state = value }, open() {} }))
  const read = async () => { draw(); vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.[0] === state)![0](); await vi.advanceTimersByTimeAsync(120) }
  await read(); await read()
  const empty = find(draw(), 'LibraryEmpty')
  expect(empty.type).toBe(LibraryEmpty)
  expect(empty.props.description).toContain('missing phrase')
  expect(empty.props.children.props.children).toBe('Clear filters')
  empty.props.children.props.onClick()
  expect(state).toEqual({ text: 'missing phrase', newest: true, offset: undefined, people: undefined, folders: undefined, companies: undefined, field: undefined, date: undefined })
  expect(position.current).toBe(0)
})

it('keeps the saved spoken language after failure and retries the same choice without a focus-read race', async () => {
  const { useSpoken } = await import('../src/renderer/src/components/SpokenMenu')
  const toast = watchRetryToast()
  let resolveSave!: () => void, focus!: () => Promise<void>
  const get = vi.fn().mockResolvedValue({ spoken: 'en' })
  const setSpoken = vi.fn().mockRejectedValueOnce(new Error('disk')).mockImplementationOnce(() => new Promise<void>(resolve => { resolveSave = resolve }))
  vi.stubGlobal('window', { addEventListener: (_: string, fn: typeof focus) => { focus = fn }, removeEventListener() {}, yogurt: { settings: { get, setSpoken } } })
  let state!: ReturnType<typeof useSpoken>
  const draw = renderer(() => { state = useSpoken(); return null })
  draw(); const cleanup = vi.mocked(useEffect).mock.calls[0][0]()
  await Promise.resolve(); draw()
  expect(state[0]).toBe('en')
  expect(await state[1]('de')).toBe(false)
  draw(); expect(state[0]).toBe('en')
  const error = toast.mock.lastCall![0]
  expect(error.title).toBe("Couldn't change the spoken language.")
  const retry = (error.actionProps!.onClick as () => Promise<void>)()
  await focus()
  expect(get).toHaveBeenCalledOnce()
  resolveSave(); await retry; draw()
  expect(setSpoken).toHaveBeenNthCalledWith(2, 'de')
  expect(state[0]).toBe('de')
  cleanup?.()
})

it('retries a failed spoken-language read', async () => {
  const { useSpoken } = await import('../src/renderer/src/components/SpokenMenu')
  const toast = watchRetryToast()
  const get = vi.fn().mockRejectedValueOnce(new Error('disk')).mockResolvedValue({ spoken: 'fr' })
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {}, yogurt: { settings: { get } } })
  let state!: ReturnType<typeof useSpoken>
  const draw = renderer(() => { state = useSpoken(); return null })
  draw(); const cleanup = vi.mocked(useEffect).mock.calls[0][0]()
  await Promise.resolve(); await Promise.resolve(); draw()
  expect(state[0]).toBeUndefined()
  const error = toast.mock.lastCall![0]
  expect(error.title).toBe("Couldn't load the spoken language.")
  await (error.actionProps!.onClick as () => Promise<void>)(); draw()
  expect(state[0]).toBe('fr')
  cleanup?.()
})

it('uses the same retry behavior in the recording microphone submenu', async () => {
  const { MicrophoneSubmenu } = await import('../src/renderer/src/components/MicMenu')
  const toast = watchRetryToast()
  const setMic = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true)
  const view = { choice: null, using: 'Built-in', defaultName: 'Built-in', devices: [{ id: 'usb', name: 'USB' }] }
  vi.stubGlobal('window', { yogurt: { audio: { mics: async () => view, setMic, onMics: () => () => {} } } })
  const draw = renderer(() => MicrophoneSubmenu({}))
  draw(); const cleanup = vi.mocked(useEffect).mock.calls[0][0]()
  await Promise.resolve()
  const popup = find(draw(), 'recording-mic-menu')
  popup.props.children.props.onValueChange('usb')
  for (let n = 0; n < 8; n++) await Promise.resolve()
  expect(find(draw(), 'recording-mic-menu').props.children.props.value).toBe('')
  const error = toast.mock.lastCall![0]
  expect(error.title).toBe("Couldn't change the microphone.")
  await (error.actionProps!.onClick as () => Promise<void>)()
  expect(setMic).toHaveBeenNthCalledWith(2, 'usb')
  cleanup?.()
})

it('toggles the meeting row folder disclosure and excludes its opener from outside dismissal', async () => {
  const { MeetingRow } = await import('../src/renderer/src/components/MeetingRow')
  let choose!: (id: string) => void, away!: (event: any) => void
  const target = {}, folder = { contains: (node: unknown) => node === target, focus: vi.fn() }
  vi.stubGlobal('document', { addEventListener: (_: string, fn: typeof away) => { away = fn }, removeEventListener() {} })
  vi.stubGlobal('window', { yogurt: {} })
  const draw = renderer(() => MeetingRow({ id: 'm', recording: false, selected: false, targets: ['m'], memberships: { folders: [], byMeeting: new Map() } as any, busy: false, onSelect() {}, onClick() {}, onTrash() {}, children: (open, more) => { choose = open; return more } }))
  let tree = draw() as ReactElement<any>
  tree.props.ref.current = { querySelector: () => folder }
  choose('f'); tree = draw() as ReactElement<any>
  expect(tree.props['data-menu-open']).toBe(true)
  vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.[0] === 'button')![0]()
  away({ target }); expect((draw() as ReactElement<any>).props['data-menu-open']).toBe(true)
  choose('f'); expect((draw() as ReactElement<any>).props['data-menu-open']).toBe(false)
  expect(folder.focus).toHaveBeenCalledOnce()
})

it('retains the matching email excerpt alongside the Home-style search identity', async () => {
  vi.useFakeTimers()
  const state = { text: 'mara@vale.example' }
  const result = { meetingId: 'm', title: 'Planning', startedAt: Date.now(), attendees: [{ name: 'Mara Vale', email: state.text }], parts: [], confident: true }
  vi.stubGlobal('window', { yogurt: { search: { page: async () => ({ results: [result], total: 1 }) } } })
  const draw = renderer(() => MeetingSearch({ state, position: { current: 0 }, change() {}, open() {} }))
  draw(); vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.[0] === state)![0]()
  await vi.advanceTimersByTimeAsync(120)
  expect(find(draw(), 'meeting-description').props.children[1].props.children).toContain('Mara')
  expect(renderToStaticMarkup(find(draw(), 'full-snippet')).replace(/<[^>]*>/g, '')).toBe(state.text)
})

it('keeps a failed Trash restore available and retries that meeting', async () => {
  const { Trash } = await import('../src/renderer/src/screens/Trash')
  const toast = watchRetryToast(), close = vi.spyOn(toasts, 'close')
  const restore = vi.fn().mockRejectedValueOnce(new Error('disk')).mockResolvedValue(undefined)
  vi.stubGlobal('window', { yogurt: { meetings: { restore, trashed: async () => [{ id: 'restore-me', title: 'Planning', startedAt: 1, attendees: [] }], onChange: () => () => {} } } })
  const draw = renderer(() => Trash({ open() {} }))
  draw(); const cleanup = vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.length === 1 && typeof deps[0] === 'function')![0]()
  for (let n = 0; n < 8; n++) await Promise.resolve()
  find(draw(), 'trash-restore').props.onClick()
  for (let n = 0; n < 8; n++) await Promise.resolve()
  expect(find(draw(), 'trash-row')).toBeDefined()
  const error = toast.mock.lastCall![0]
  expect(error.title).toBe("Couldn't restore this meeting.")
  await (error.actionProps!.onClick as () => Promise<void>)()
  expect(restore).toHaveBeenNthCalledWith(2, 'restore-me')
  expect(close).toHaveBeenCalledWith('trash-restore-restore-me')
  cleanup?.(); close.mockRestore()
})
