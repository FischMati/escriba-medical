import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { titleBarOverlay, windowChrome } from '../src/main/windowChrome'

it('centers the recorder and meeting actions with native chrome without padding the current recorder as a heading', () => {
  const css = readFileSync(new URL('../src/renderer/src/workspace.css', import.meta.url), 'utf8')
  const workspace = readFileSync(new URL('../src/renderer/src/components/Workspace.tsx', import.meta.url), 'utf8')
  expect(css).toContain(':root { --titlebar-center:27px; }')
  expect(css).toContain(':root[data-chrome=overlay],:root[data-fullscreen] { --titlebar-center:26px; }')
  expect(css).toMatch(/\.workspace-toolbar \{[^}]*height:52px;[^}]*align-items:center;[^}]*padding:calc\(2 \* var\(--titlebar-center\) - 52px\) 56px 0 24px;[^}]*border:0/)
  expect(css).toContain('top:calc(var(--titlebar-center) - 14px)')
  expect(css).toContain('.workspace-toolbar-actions { display:flex;align-items:center;')
  expect(workspace).toMatch(/<header className="workspace-toolbar"[^]*id="workspace-note-actions"[^]*id="workspace-actions"[^]*<RecordingReturn[^]*<\/header>/)
  expect(css).not.toContain('.workspace-toolbar :is([aria-current]')
})

it('a Mac keeps its inset traffic lights and native glass, exactly as before', () => {
  expect(windowChrome('darwin', false)).toEqual({ titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 20 }, backgroundColor: '#f4f4f1', vibrancy: 'under-window', visualEffectState: 'active' })
  expect(windowChrome('darwin', true)).toMatchObject({ backgroundColor: '#15191d' })
})

it('Windows and Linux: no title or menu bar; the system draws its window buttons over the top right, in the colours of the bar under them', () => {
  for (const os of ['win32', 'linux']) {
    expect(windowChrome(os, false)).toEqual({ titleBarStyle: 'hidden', titleBarOverlay: { color: '#eff1ee', symbolColor: '#222923', height: 52 }, autoHideMenuBar: true, backgroundColor: '#eff1ee' })
    expect(windowChrome(os, true)).toEqual({ titleBarStyle: 'hidden', titleBarOverlay: { color: '#191e23', symbolColor: '#eaf1f4', height: 52 }, autoHideMenuBar: true, backgroundColor: '#191e23' })
  }
  expect(titleBarOverlay(true)).toEqual({ color: '#191e23', symbolColor: '#eaf1f4', height: 52 })
})

it('reflects native fullscreen state on the document without exposing window controls to the page', async () => {
  const ipc = Object.assign(new EventEmitter(), { send: vi.fn() }), toggleAttribute = vi.fn(), expose = vi.fn()
  vi.doMock('electron', () => ({ ipcRenderer: ipc, contextBridge: { exposeInMainWorld: expose } }))
  vi.stubGlobal('document', { documentElement: { toggleAttribute } })
  try {
    await import('../src/preload/index')
    ipc.emit('window:fullscreen', {}, true)
    ipc.emit('window:fullscreen', {}, false)
    expect(toggleAttribute.mock.calls).toEqual([['data-fullscreen', true], ['data-fullscreen', false]])
    expect(expose.mock.calls.map(([name]) => name)).toEqual(['yogurt', 'escriba'])
    expect(expose.mock.calls[0][1]).not.toHaveProperty('window')
  } finally {
    vi.unstubAllGlobals()
    vi.doUnmock('electron')
  }
})

it('the sidebar and page reach the top edge without a full-width chrome rule', () => {
  const css = readFileSync(new URL('../src/renderer/src/workspace.css', import.meta.url), 'utf8')
  expect(css).toMatch(/\.workspace-sidebar \{[^}]*inset-block:0;/)
  expect(css).toContain('--reading-surface:var(--bg)')
  expect(css.match(/\.workspace-drag-region \{[^}]*\}/)?.[0]).not.toContain('border')
  expect(css).not.toContain('linear-gradient(var(--chrome) 0 52px')
})
