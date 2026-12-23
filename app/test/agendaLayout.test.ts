import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { WorkspaceAgenda } from '../src/renderer/src/components/WorkspaceAgenda'

const hooks = vi.hoisted(() => ({ values: [] as unknown[], refs: [] as { current: unknown }[], state: 0, ref: 0, effect: 0,
  effects: [] as { deps?: unknown[]; run: () => void | (() => void); cleanup?: () => void; pending: boolean }[] }))
vi.mock('react', async original => ({ ...await original<typeof import('react')>(),
  useContext: () => null, useCallback: (callback: unknown) => callback, useMemo: (make: () => unknown) => make(), useEffect: vi.fn(),
  useState: (initial: unknown) => {
    const index = hooks.state++
    if (!(index in hooks.values)) hooks.values[index] = typeof initial === 'function' ? initial() : initial
    return [hooks.values[index], (next: unknown) => { hooks.values[index] = typeof next === 'function' ? next(hooks.values[index]) : next }]
  },
  useRef: (initial: unknown) => hooks.refs[hooks.ref++] ?? (hooks.refs[hooks.ref - 1] = { current: initial }),
  useLayoutEffect: (run: () => void | (() => void), deps?: unknown[]) => {
    const index = hooks.effect++, previous = hooks.effects[index]
    hooks.effects[index] = { run, deps, cleanup: previous?.cleanup, pending: !previous || !deps || deps.some((dep, i) => dep !== previous.deps?.[i]) }
  },
}))
vi.mock('react-dom', () => ({ createPortal: (children: unknown) => children }))
vi.mock('../src/renderer/src/components/TrashToast', () => ({ toasts: { add: vi.fn(), close: vi.fn() } }))

let page = 'Meetings'
let tree: ReactElement<any>, jump: { at: number } | undefined, collapsed: boolean, downloading: boolean, offered: boolean
const download = {}
const toolbar = { querySelector: () => downloading ? download : null }
const style = { direction: 'ltr', paddingInlineStart: '24px', paddingInlineEnd: '16px', right: '0px', columnGap: '12px' }
const workspace = { clientWidth: 620, querySelector: () => toolbar }
const focus = vi.fn(), restore = vi.fn(), stored = new Map<string, string>()
const observers = new Set<() => void>()
const mutations = new Set<() => void>()
const panel = { closest: (selector: string) => selector === '.workspace-content' ? workspace : collapsed ? null : {}, contains: (node: unknown) => node === panel }
const makeRoomForAgenda = vi.fn(() => {
  collapsed = true; workspace.clientWidth = 720
  return () => { restore(); collapsed = false; workspace.clientWidth = 480 }
})
function find(node: ReactNode, id: string): ReactElement<any> | undefined {
  if (Array.isArray(node)) return node.map(child => find(child, id)).find(Boolean)
  if (!isValidElement<any>(node)) return
  const element = node as ReactElement<{ id?: string; children?: ReactNode }>
  return element.props.id === id ? element : find(element.props.children, id)
}
function render() {
  hooks.state = 0; hooks.ref = 0; hooks.effect = 0
  tree = WorkspaceAgenda({ open() {}, children: page, agendaJump: jump, makeRoomForAgenda, offered })
  const agenda = find(tree, 'home-agenda')
  if (agenda) agenda.props.ref.current = panel
  const toggle = find(tree, 'home-agenda-toggle')
  if (toggle) toggle.props.ref.current = { focus }
  for (const effect of hooks.effects) if (effect.pending) { effect.cleanup?.(); effect.cleanup = effect.run() || undefined; effect.pending = false }
  return tree
}
const click = () => { find(tree, 'home-agenda-toggle')!.props.onClick({ detail: 1 }); render(); render() }
const unmount = () => { hooks.effects.forEach(effect => effect.cleanup?.()); hooks.effects = [] }
beforeEach(() => {
  hooks.values = []; hooks.refs = []; hooks.effects = []; observers.clear(); mutations.clear(); vi.clearAllMocks()
  stored.clear(); stored.set('home.agendaOpen', 'true'); jump = undefined; collapsed = false; workspace.clientWidth = 620
  Object.assign(style, { direction: 'ltr', paddingInlineStart: '24px', paddingInlineEnd: '16px', right: '0px' })
  downloading = false; offered = true
  vi.stubGlobal('getComputedStyle', (element: unknown) => element === download ? { minWidth: '50px' } : style)
  vi.stubGlobal('document', { getElementById: () => ({}), activeElement: null })
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }), yogurt: { capabilities: { calendar: true } },
    localStorage: { getItem: (key: string) => stored.get(key), setItem: (key: string, value: string) => stored.set(key, value) } })
  vi.stubGlobal('ResizeObserver', class {
    constructor(private resize: () => void) {}
    observe() { observers.add(this.resize) }
    disconnect() { observers.delete(this.resize) }
  })
  vi.stubGlobal('MutationObserver', class {
    constructor(private changed: () => void) {}
    observe() { mutations.add(this.changed) }
    disconnect() { mutations.delete(this.changed) }
  })
})
afterEach(() => { unmount(); vi.unstubAllGlobals() })

it.each([[720, 480, false], [865, 620, true], [1000, 755, true], [1200, 955, true]] as const)('keeps the full-height column only when both sidebars fit at %s px', (_width, available, open) => {
  workspace.clientWidth = available
  render(); render()
  expect(tree.props['data-agenda-open']).toBe(open)
  expect(find(tree, 'home-agenda')!.props.inert).toBe(!open)
  expect(find(tree, 'home-agenda-toggle')!.props['aria-expanded']).toBe(open)
  expect(stored.get('home.agendaOpen')).toBe('true')
  expect(makeRoomForAgenda).not.toHaveBeenCalled()
})

it('returns keyboard focus when resizing hides Agenda without changing the saved preference', () => {
  render(); render()
  Object.assign(document, { activeElement: panel }); workspace.clientWidth = 480
  observers.forEach(resize => resize()); render()
  expect(tree.props['data-agenda-open']).toBe(false)
  expect(focus).toHaveBeenCalledWith({ preventScroll: true })
  expect(stored.get('home.agendaOpen')).toBe('true')
  expect(observers.size).toBe(0)
  expect(mutations.size).toBe(0)
})

it('temporarily yields the left sidebar only after an explicit reopen, and restores it when Agenda closes', () => {
  workspace.clientWidth = 480; render(); render()
  click()
  expect(makeRoomForAgenda).toHaveBeenCalledOnce()
  expect(tree.props['data-agenda-open']).toBe(true)
  expect(tree.props['data-agenda-motion']).toBe(false)
  expect(collapsed).toBe(true)
  click()
  expect(restore).toHaveBeenCalledOnce()
  expect(collapsed).toBe(false)
  expect(tree.props['data-agenda-open']).toBe(false)
  expect(tree.props['data-agenda-motion']).toBe(false)
  expect(stored.get('home.agendaOpen')).toBe('false')
  unmount(); expect(restore).toHaveBeenCalledOnce()
})

it('gives an explicit Go to date the same room and restores navigation on closing the workspace', () => {
  workspace.clientWidth = 480; render(); render()
  jump = { at: Date.now() }; render(); render()
  expect(makeRoomForAgenda).toHaveBeenCalledOnce()
  expect(tree.props['data-agenda-open']).toBe(true)
  expect(stored.get('home.agendaOpen')).toBe('true')
  unmount()
  expect(restore).toHaveBeenCalledOnce()
  expect(observers.size).toBe(0)
})

it.each([
  { direction: 'rtl', paddingInlineStart: '56px', paddingInlineEnd: '132px' },
  { right: '138px' },
  { paddingInlineStart: '124px' },
])('includes native and RTL chrome clearance when deciding whether Agenda fits: %j', chrome => {
  Object.assign(style, chrome)
  render(); render()
  expect(tree.props['data-agenda-open']).toBe(false)
  expect(stored.get('home.agendaOpen')).toBe('true')
})

it('leaves the recorder room when the existing AI download control appears', () => {
  workspace.clientWidth = 580; render(); render()
  expect(tree.props['data-agenda-open']).toBe(true)
  downloading = true; mutations.forEach(changed => changed()); render()
  expect(tree.props['data-agenda-open']).toBe(false)
  expect(stored.get('home.agendaOpen')).toBe('true')
  expect(mutations.size).toBe(0)
})

it('keeps one open state and sidebar reservation while every page changes inside the workspace', () => {
  workspace.clientWidth = 480; render(); render(); click()
  for (page of ['Meeting', 'Ask', 'Ask thread', 'Folder', 'Search', 'Shared links', 'Trash']) {
    render(); render()
    expect(tree.props['data-agenda-open']).toBe(true)
    expect(find(tree, 'home-agenda-toggle')!.props['aria-expanded']).toBe(true)
    expect(makeRoomForAgenda).toHaveBeenCalledOnce()
    expect(restore).not.toHaveBeenCalled()
  }
  click()
  for (page of ['Meetings', 'Ask', 'Folder']) {
    render(); render()
    expect(tree.props['data-agenda-open']).toBe(false)
    expect(stored.get('home.agendaOpen')).toBe('false')
  }
})

it.each([true, false])('hides Agenda for Settings without changing the saved open state (%s)', open => {
  stored.set('home.agendaOpen', String(open))
  const save = vi.spyOn(window.localStorage, 'setItem')
  render(); render()
  expect(tree.props['data-agenda-open']).toBe(open)
  offered = false; render(); render()
  expect(tree.props['data-agenda-open']).toBe(false)
  expect(find(tree, 'home-agenda')).toBeUndefined()
  expect(find(tree, 'home-agenda-toggle')).toBeUndefined()
  expect(observers.size).toBe(0)
  expect(mutations.size).toBe(0)
  workspace.clientWidth = 480; render(); render()
  workspace.clientWidth = 620; offered = true; render(); render()
  expect(tree.props['data-agenda-open']).toBe(open)
  expect(tree.props['data-agenda-motion']).toBe(false)
  expect(find(tree, 'home-agenda-toggle')!.props['aria-expanded']).toBe(open)
  expect(stored.get('home.agendaOpen')).toBe(String(open))
  expect(save).not.toHaveBeenCalled()
  expect(makeRoomForAgenda).not.toHaveBeenCalled()
})

it('returns from Settings without replaying a pointer toggle still in motion', () => {
  stored.set('home.agendaOpen', 'false')
  render(); render(); click()
  expect(tree.props['data-agenda-open']).toBe(true)
  expect(tree.props['data-agenda-motion']).toBe(true)
  offered = false; render(); render()
  expect(tree.props['data-agenda-motion']).toBe(false)
  offered = true; render(); render()
  expect(tree.props['data-agenda-open']).toBe(true)
  expect(tree.props['data-agenda-motion']).toBe(false)
})

it('preserves a temporary open state and sidebar reservation across Settings', () => {
  stored.set('home.agendaOpen', 'false')
  workspace.clientWidth = 480; render(); render()
  jump = { at: Date.now() }; render(); render()
  expect(tree.props['data-agenda-open']).toBe(true)
  expect(makeRoomForAgenda).toHaveBeenCalledOnce()
  offered = false; jump = undefined; render(); render()
  offered = true; render(); render()
  expect(tree.props['data-agenda-open']).toBe(true)
  expect(tree.props['data-agenda-motion']).toBe(false)
  expect(stored.get('home.agendaOpen')).toBe('false')
  expect(makeRoomForAgenda).toHaveBeenCalledOnce()
  expect(restore).not.toHaveBeenCalled()
})

it.each([false, true])('slides pointer toggles only when motion is allowed (reduced: %s)', reduced => {
  vi.stubGlobal('window', { ...window, matchMedia: () => ({ matches: reduced }) })
  render(); render(); click()
  expect(tree.props['data-agenda-motion']).toBe(!reduced)
  expect(find(tree, 'home-agenda')!.props.inert).toBe(true)
})
