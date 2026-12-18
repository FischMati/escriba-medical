import { CalendarDays, Check, ICON_STROKE_WIDTH } from '../src/renderer/src/components/Icons'
import { renderToStaticMarkup } from 'react-dom/server'
import { App } from '../src/renderer/src/App'
import { afterEach, expect, it, vi } from 'vitest'
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { useDialogFocus } from '../src/renderer/src/useDialogFocus'
import { useMeetingDateJump } from '../src/renderer/src/meetingDateJump'
import { useSearchRecents } from '../src/renderer/src/useSearchRecents'
import { Search } from '../src/renderer/src/components/Search'
import { SearchFilter } from '../src/renderer/src/components/SearchFilter'
import { BackButton } from '../src/renderer/src/components/BackButton'
import { ChatPage } from '../src/renderer/src/screens/ChatPage'
import { MeetingSearch } from '../src/renderer/src/screens/MeetingSearch'
import { Ask } from '../src/renderer/src/components/Chat'
import { AskContext, scopeLabel } from '../src/renderer/src/components/AskContext'
import { AskConversation } from '../src/renderer/src/components/AskConversation'
import type { ConversationView, Folder, MeetingSearch as SearchRequest, MeetingSearchPage, SearchResult } from '../src/shared/types'
import { Workspace } from '../src/renderer/src/components/Workspace'
import { FoldersNav } from '../src/renderer/src/components/FoldersNav'
import { SettingsToggle } from '../src/renderer/src/components/SettingsToggle'
import { toasts } from '../src/renderer/src/components/TrashToast'
import { InlineError } from '../src/renderer/src/components/InlineError'
import { Agenda } from '../src/renderer/src/components/Agenda'

vi.mock('react', async original => ({
  ...await original<typeof import('react')>(), useState: vi.fn(), useRef: vi.fn(), useEffect: vi.fn(), useLayoutEffect: vi.fn(),
  useCallback: (callback: unknown) => callback, useEffectEvent: (handler: unknown) => handler, useContext: vi.fn(),
}))
vi.mock('motion/react', async original => ({ ...await original<typeof import('motion/react')>(), useDragControls: () => ({ start: vi.fn() }) }))
vi.mock('react-dom', async original => ({ ...await original<typeof import('react-dom')>(), createPortal: (children: ReactNode) => children }))
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); vi.useRealTimers() })

// El montaje real de la bóveda se cubre con escribaVaultGate.spec.ts.
function unlockedApp() {
  const shell = App()
  const workspace = shell.props.children
  return workspace.type(workspace.props)
}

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
  props('workspace-sidebar').ref.current = { offsetLeft: dir === 'rtl' ? 512 : 0, offsetWidth: 208, offsetTop: 52, contains: () => false }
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
    return visit(element.props.children)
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
  ['darwin', true, true, 'pill'], ['darwin', false, true, 'notch'], ['darwin', true, false, 'notch'],
  ['darwin', true, false, 'pill'], ['darwin', false, false, 'pill'],
  ['win32', true, false, 'pill'], ['win32', false, false, 'off'],
  ['linux', true, false, 'off'], ['linux', false, false, 'pill'],
] as const)('offers the supported recording indicators on %s (menu bar %s, notch %s, setting %s)', async (os, showInMenuBar, notchAvailable, recordingIndicator) => {
  const { Settings } = await import('../src/renderer/src/screens/Settings')
  const settings = { get: async () => ({ showInMenuBar, notchAvailable, recordingIndicator }) }
  vi.stubGlobal('window', { yogurt: { os, settings, capabilities: {} } })
  const draw = renderer(() => Settings({ revision: 17 }))
  draw()
  vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.includes(17))![0]()
  await Promise.resolve()
  const tree = draw(), select = find(tree, 'recording-indicator')
  const options = select.props.children.filter(Boolean)
  expect(options.map((o: any) => o.props.value)).toEqual(notchAvailable ? ['pill', 'notch', 'off'] : ['pill', 'off'])
  expect(select.props.value).toBe(recordingIndicator === 'notch' && !notchAvailable ? 'pill' : recordingIndicator)
  expect(options.at(-1).props.disabled).toBe(os === 'darwin' && !showInMenuBar)
  const hint = renderToStaticMarkup(find(tree, select.props['aria-describedby']))
  expect(hint).toContain(os === 'darwin' && !showInMenuBar
    ? 'Show Escriba Medical in the menu bar to turn this off.' : 'Appears while you record with Escriba Medical in the background.')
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
    find(draw(), 'settings-theme').props.onChange({ target: { value: 'light' } })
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
  vi.stubGlobal('window', { yogurt: { capabilities: { mcp: true }, mcp: { status: async () => saved, onClients: () => () => {}, set } } })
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
  vi.stubGlobal('window', { yogurt: { capabilities: { mcp: true }, mcp: { status: async () => saved, onClients: () => () => {}, set: vi.fn(), setChanges } } })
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
  ['Connections', '/settings/connections'], ['Storage & backup', '/settings/storage'], ['Beta', '/settings/beta'],
])('solo muestra atajos para secciones disponibles en Ajustes (%s)', async (name, route) => {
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
  if (id === 'beta') {
    expect(() => find(tree, 'command-settings-beta')).toThrow('Missing command-settings-beta')
    return
  }
  expect(find(find(tree, 'command-settings-' + id), 'command-label').props.children[0]).toBe(name)
  find(tree, 'search').props.onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() {} })
  expect(onNavigate).toHaveBeenCalledExactlyOnceWith(route)
})

it.each(['', 'notifications', 'settings'])('keeps Settings section destinations out of workspace search for %j', async q => {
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
  if (q !== 'notifications') expect(find(tree, 'command-settings')).toBeDefined()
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
  expect(row.props.children[0].type).toBe(CalendarDays)
  expect(row.props.children[1].props.children[0]).toBe('Go to ' + target.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }))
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
    calendar: { day, onChange: () => () => {} }, meetings: { onChange: () => () => {} },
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
    expect(onOpen).not.toHaveBeenCalled()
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
  const draw = renderer(unlockedApp)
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
  { query: '', inSettings: true, first: 'command-settings-general', last: 'search-m3' },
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
  if (!query.trim() && !inSettings) expect(ids).toEqual(['search-m1', 'search-m2', 'search-m3', 'command-settings'])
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
    const ids = ['search-m1', 'search-m2', 'search-m3', inSettings ? 'command-settings-general' : 'command-settings']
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
  expect(find(tree, 'search-m3').props['aria-selected']).toBe(true)
  expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
  scrollIntoView.mockClear()
  find(tree, 'search-m2').props.onMouseMove({ movementX: 0, movementY: 0 })
  tree = render()
  expect(find(tree, 'search-m3').props['aria-selected']).toBe(true)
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
  expect(find(draw(), 'command-all-meetings').props.children[1].props.children[0]).toBe("Search all meetings for '" + query + "'")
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
  const draw = renderer(() => MeetingSearch({ state, change: next => { state = next }, position: { current: 0 }, folders: [folder], back() {}, open() {} }))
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
  const draw = renderer(unlockedApp)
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
  find(draw(), 'MeetingSearch').props.back()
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
  const draw = renderer(() => MeetingSearch({ state, change, position, open, back() {} }))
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

it('keeps row glyphs stable across keyboard selection', async () => {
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
  const inspect = (node: ReactNode) => {
    if (Array.isArray(node)) { node.forEach(inspect); return }
    if (!node || typeof node !== 'object' || !('props' in node)) return
    const { props } = node as ReactElement<any>
    if (props.role === 'option') {
      const icon = props.children[0]
      if (icons.has(props.id)) expect(icon.type).toBe(icons.get(props.id))
      icons.set(props.id, icon.type)
      if (props.id === 'search-m1') expect(icon.props.className).toBe('search-meeting-dot')
      else if (icon.props.appearance) expect(icon.props.appearance).toBe(folders[0])
      else {
        expect(icon.props).toMatchObject({ size: 16, 'aria-hidden': 'true' })
        expect(renderToStaticMarkup(icon)).toContain(`stroke-width="${ICON_STROKE_WIDTH}"`)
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
    if (query === 'Sample attendee') expect(find(tree, 'search-person-filter')).toBeDefined()
    if (query === 'November 11, 2028') expect(find(tree, 'search-date')).toBeDefined()
    find(tree, 'search').props.onKeyDown({ key: 'ArrowDown', nativeEvent: {}, preventDefault() {} })
    inspect(render())
  }
  expect([...icons.keys()]).toEqual(expect.arrayContaining(['search-m1', 'search-ask', 'command-agenda-date', 'command-folder-f1', 'command-theme-light', 'search-person-email%3Aparticipant%40example.test']))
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

it.each([[false, false], [true, false], [false, true], [true, true]])('clips the suggestions and composer with the moving surface (narrow %s, reduced motion %s)', async (narrow, reduced) => {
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
  const button = { ...node(from, { opacity: '1', borderRadius: '6px' }), focus: vi.fn() }
  const shell = node(to, { left: '-1px', top: '-1px', width: `${to.width}px`, height: `${to.height}px`, borderRadius: '12px', opacity: '1' })
  const body = node(to, { opacity: '1' })
  const input = { focus: vi.fn() }
  const dialog = { ...node(to, { opacity: '1' }), style: { setProperty() {} }, show: vi.fn(), showModal: vi.fn(), close() {}, querySelector: () => input }
  const anchor = { getBoundingClientRect: () => to } as HTMLElement
  const viewport = { matches: narrow, addEventListener: vi.fn() }
  vi.stubGlobal('window', { matchMedia: (query: string) => query.includes('max-width') ? viewport : { matches: reduced }, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('innerHeight', 800)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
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
  const collapsed = { '--ask-left': `${from.left - to.left - 1}px`, '--ask-top': `${from.top - to.top - 1}px`, width: `${from.width}px`, height: `${from.height}px`, borderRadius: '6px' }
  const expanded = { '--ask-left': '-1px', '--ask-top': '-1px', width: 'calc(100% + 2px)', height: 'calc(100% + 2px)', borderRadius: '12px' }
  const shape = () => shell.animate.mock.calls.at(-2)!
  expect(shape()[0]).toEqual([collapsed, expanded])
  expect(shape()[1].duration).toBe(180)
  expect(shell.style.overflow).toBe('clip')
  expect(body.animate.mock.calls.flatMap(([frames]) => frames).every(frame => Object.keys(frame).every(k => k === 'opacity'))).toBe(true)
  const first = shell.animate.mock.results.at(-2)!.value

  // Reverse from the painted bounds. A late completion from the first opening cannot release the new clip.
  const midway = { left: '40px', top: '80px', width: '210px', height: '140px', borderRadius: '8px' }
  Object.assign(shell.computed, midway)
  toggle()
  const resumed = { '--ask-left': midway.left, '--ask-top': midway.top, width: midway.width, height: midway.height, borderRadius: midway.borderRadius }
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

it.each([true, false])('focuses the first available Share action when a summary exists: %s', async hasEnhanced => {
  const { ShareMenu } = await import('../src/renderer/src/components/ShareMenu')
  vi.stubGlobal('document', new EventTarget())
  const render = renderer(() => ShareMenu({ id: 'note', shown: 'mine', status: 'idle', hasEnhanced, beforeUse: async () => true }))
  find(render(), 'share-button').props.onClick({ detail: 0 })
  const menu = find(render(), 'share-menu')
  const items = menu.props.children.filter((item: ReactElement<any> | null) => item?.props.role === 'menuitem')
  expect(items.map((item: ReactElement<any>) => item.props['data-testid'])).toEqual(['share-copy-summary', 'share-copy-notes', 'share-copy-transcript', 'share-export'])
  const focused = vi.fn()
  for (const item of items) item.props.ref({ disabled: item.props.disabled, focus: () => focused(item.props['data-testid']) })
  const cleanup = vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.includes('keyboard'))![0]()
  expect(focused).toHaveBeenCalledExactlyOnceWith(hasEnhanced ? 'share-copy-summary' : 'share-copy-notes')
  if (typeof cleanup === 'function') cleanup()
})

it('retains an export error and reopens the file save action on retry', async () => {
  vi.useFakeTimers()
  const toast = watchRetryToast()
  const { ShareMenu } = await import('../src/renderer/src/components/ShareMenu')
  const save = vi.fn().mockResolvedValueOnce('failed').mockResolvedValueOnce('saved')
  vi.stubGlobal('window', { yogurt: { share: { save } } })
  const render = renderer(() => ShareMenu({ id: 'note', shown: 'mine', status: 'idle', hasEnhanced: false, beforeUse: async () => true }))
  find(render(), 'share-button').props.onClick({ detail: 0 })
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
  const render = renderer(unlockedApp)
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

it.each([false, true])('Back from a Settings detail restores the note and its sidebar (collapsed: %s)', async collapsed => {
  vi.useFakeTimers()
  const go = vi.fn()
  vi.stubGlobal('window', { innerWidth: collapsed ? 800 : 1100, yogurt: {
    nav: { go }, setup: { state: async () => ({ phase: 'ready' }), onState: vi.fn() },
    onboarding: { plan: async () => ({ steps: [], intro: false }) },
  } })
  const draw = renderer(unlockedApp)
  draw()
  const [setup, plan] = vi.mocked(useEffect).mock.calls.slice(2, 4)
  setup[0](); plan[0]()
  await Promise.resolve()
  draw()
  vi.mocked(useEffect).mock.calls[4][0]()
  vi.runAllTimers()
  const workspace = () => find(draw(), 'Workspace').props
  workspace().go('/note/standup')
  workspace().go('/settings/calendar')
  const shell = workspace()
  expect(shell.collapsed).toBe(false)
  const layout = renderer(() => Workspace(shell))()
  const sidebar = find(find(layout, 'workspace-sidebar'), 'SettingsSidebar')
  expect(renderToStaticMarkup(sidebar)).toContain('data-testid="settings-nav-connections" aria-current="page"')
  expect(() => find(layout, 'nav-home')).toThrow()
  shell.toggleSidebar()
  sidebar.props.go('/settings/notifications')
  workspace().go('/settings/recordings')
  workspace().settingsSidebar.props.back()
  expect(go).toHaveBeenLastCalledWith('/note/standup')
  expect(workspace().collapsed).toBe(collapsed)
  workspace().forward()
  expect(workspace().route).toBe('/settings/recordings')
})

it('indexes the Markdown folder setting in Storage & backup in every language', async () => {
  const { Settings } = await import('../src/renderer/src/screens/Settings')
  const { LOCALES, setLanguage, t } = await import('../src/shared/i18n')
  vi.stubGlobal('window', { yogurt: { capabilities: { autoExport: true } } })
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

it('keeps Settings open when Escape dismisses a native select, then allows Back outside the select', async () => {
  vi.useFakeTimers()
  const go = vi.fn(), addEventListener = vi.fn(), removeEventListener = vi.fn()
  const doc = { activeElement: { tagName: 'SELECT' }, querySelector: () => null }
  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', { innerWidth: 1100, addEventListener, removeEventListener, yogurt: {
    nav: { go }, setup: { state: async () => ({ phase: 'ready' }), onState: vi.fn() },
    onboarding: { plan: async () => ({ steps: [], intro: false }) },
  } })
  const draw = renderer(unlockedApp)
  draw()
  const [setup, plan] = vi.mocked(useEffect).mock.calls.slice(2, 4)
  setup[0](); plan[0](); await Promise.resolve()
  draw();vi.mocked(useEffect).mock.calls[4][0]();vi.runAllTimers()
  find(draw(), 'Workspace').props.go('/settings/recording')
  draw()
  const cleanup = vi.mocked(useEffect).mock.calls.filter(([, deps]) => deps?.length === 2 && deps[0] === true && deps[1] === false).at(-1)![0]()
  const escape = addEventListener.mock.calls.find(([name, , capture]) => name === 'keydown' && !capture)![1]
  go.mockClear()
  const event = { key: 'Escape', preventDefault: vi.fn() }
  escape(event)
  expect(go).not.toHaveBeenCalled()
  expect(event.preventDefault).not.toHaveBeenCalled()
  expect(find(draw(), 'Workspace').props.route).toBe('/settings/recording')
  doc.activeElement = { tagName: 'BUTTON' }
  escape(event)
  expect(go).toHaveBeenCalledExactlyOnceWith('')
  expect(event.preventDefault).toHaveBeenCalledOnce()
  if (cleanup) cleanup()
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
      expect(control.type).toBe('select')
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

it('uses the shared Ask pill for Back and Ask destinations', async () => {
  const go = vi.fn(), back = vi.fn()
  vi.stubGlobal('window', { yogurt: { conversations: { current: async () => 'home', get: async () => ({ id: 'home', turns: [] }) } } })
  const search = renderer(() => MeetingSearch({ state: { text: '' }, change() {}, position: { current: 0 }, back, open() {} }))()
  const searchBack = find(search, 'BackButton')
  expect(searchBack.type).toBe(BackButton)
  expect(searchBack.props.label).toBe('Back')
  searchBack.props.onClick(); expect(back).toHaveBeenCalledExactlyOnceWith()
  const ask = renderer(() => ChatPage({ id: 'thread', go, openSource() {} }))()
  const askBack = find(ask, 'BackButton')
  expect(askBack.type).toBe(BackButton)
  expect(askBack.props.label).toBe('Ask')
  askBack.props.onClick()
  for (let n = 0; n < 6; n++) await Promise.resolve()
  expect(go).toHaveBeenCalledWith('/chat')
  const markup = renderToStaticMarkup(BackButton(askBack.props))
  expect(markup).toContain('class="ghost-btn back-button"')
})


it('marks the default sort choice as selected before a filter is set', () => {
  const tree = renderer(() => SearchFilter({ label: 'Best match', choices: [{ value: '', label: 'Best match' }, { value: 'newest', label: 'Newest' }], change() {} }))()
  const first = find(tree, 'ask-picker-results').props.children[0][0]
  expect(first.props['aria-checked']).toBe(true)
  expect(first.props.children[1].type).toBe(Check)
})
