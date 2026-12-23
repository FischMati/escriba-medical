import { afterEach, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Workspace } from '../src/renderer/src/components/Workspace'
import { SIDEBAR_WIDTH, clampSidebarWidth, readSidebarWidth, saveSidebarWidth, sidebarWidthForKey } from '../src/renderer/src/sidebarWidth'

afterEach(() => vi.unstubAllGlobals())

const storage = (stored = new Map<string, string>(), innerWidth = 1200) => {
  vi.stubGlobal('window', { yogurt: { capabilities: { calendar: false } }, matchMedia: () => ({ matches: false }), innerWidth, addEventListener() {}, removeEventListener() {},
    localStorage: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v) } })
  return stored
}
const render = (collapsed: boolean) => renderToStaticMarkup(createElement(Workspace, { route: '', go() {}, search() {}, shortcuts() {}, dismissDialogs() {}, collapsed, sidebarMotion: false, toggleSidebar() {}, children: null }))

it('keeps the sidebar between its narrowest and widest, in whole pixels', () => {
  expect(clampSidebarWidth(100)).toBe(SIDEBAR_WIDTH.min)
  expect(clampSidebarWidth(5000)).toBe(SIDEBAR_WIDTH.max)
  expect(clampSidebarWidth(250.6)).toBe(251)
})

it('remembers the width for the next visit, and starts at the usual width with none saved or storage unavailable', () => {
  const stored = storage()
  expect(readSidebarWidth()).toBe(SIDEBAR_WIDTH.initial)
  saveSidebarWidth(300)
  expect(readSidebarWidth()).toBe(300)
  stored.set('workspace.sidebarWidth', '9000')
  expect(readSidebarWidth()).toBe(SIDEBAR_WIDTH.max)
  for (const invalid of ['', 'wide', 'Infinity', '-Infinity', '0', '-1']) {
    stored.set('workspace.sidebarWidth', invalid)
    expect(readSidebarWidth()).toBe(SIDEBAR_WIDTH.initial)
  }
  vi.stubGlobal('window', { yogurt: { capabilities: { calendar: false } },})
  expect(readSidebarWidth()).toBe(SIDEBAR_WIDTH.initial)
  expect(() => saveSidebarWidth(300)).not.toThrow()
})

it('steps the width with the arrow keys, toward the page in either reading direction', () => {
  expect(sidebarWidthForKey(208, 'ArrowRight', false)).toBe(208 + SIDEBAR_WIDTH.step)
  expect(sidebarWidthForKey(208, 'ArrowLeft', false)).toBe(208 - SIDEBAR_WIDTH.step)
  expect(sidebarWidthForKey(208, 'ArrowLeft', true)).toBe(208 + SIDEBAR_WIDTH.step)
  expect(sidebarWidthForKey(SIDEBAR_WIDTH.max, 'ArrowRight', false)).toBe(SIDEBAR_WIDTH.max)
  expect(sidebarWidthForKey(300, 'Home', false)).toBe(SIDEBAR_WIDTH.min)
  expect(sidebarWidthForKey(300, 'End', false)).toBe(SIDEBAR_WIDTH.max)
  expect(sidebarWidthForKey(300, 'Enter', false)).toBeUndefined()
})

it('draws the sidebar at its saved width with a splitter at its edge, and no splitter while the sidebar is hidden', () => {
  storage(new Map([['workspace.sidebarWidth', '320']]))
  const open = render(false)
  expect(open).toMatch(/role="separator"[^>]*aria-label="Resize sidebar"/)
  expect(open).toContain('aria-valuenow="320"')
  expect(open).toMatch(/class="workspace-sidebar-gap"[^>]*--sidebar-width:320px/)
  expect(open).not.toMatch(/class="workspace(?:-content| )"[^>]*--sidebar-width/)
  expect(render(true)).not.toContain('role="separator"')
})

it('exposes the available width in a narrow window and keeps the wider preference for later', () => {
  const stored = new Map([['workspace.sidebarWidth', '420']])
  for (const [viewport, width] of [[720, 240], [650, 180], [1100, 320]]) {
    storage(stored, viewport)
    const open = render(false)
    expect(open).toContain(`aria-valuemax="${width}"`)
    expect(open).toContain(`aria-valuenow="${width}"`)
    expect(open).toContain(`--sidebar-width:${width}px`)
    expect(stored.get('workspace.sidebarWidth')).toBe('420')
  }
})
