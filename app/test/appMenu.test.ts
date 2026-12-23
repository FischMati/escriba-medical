import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, MenuItemConstructorOptions } from 'electron'

const state = vi.hoisted(() => ({
  templates: [] as MenuItemConstructorOptions[][],
  handlers: new Map<string, (...args: any[]) => void>(),
  fromId: vi.fn(),
}))
vi.mock('electron', () => ({
  app: { name: 'Yogurt' },
  BrowserWindow: { fromId: state.fromId },
  Menu: {
    buildFromTemplate: (template: MenuItemConstructorOptions[]) => { state.templates.push(template); return template },
    setApplicationMenu: vi.fn(),
  },
  ipcMain: { on: (channel: string, handler: (...args: any[]) => void) => state.handlers.set(channel, handler) },
}))
const quitByUser = vi.hoisted(() => vi.fn())
vi.mock('../src/main/quitByUser', () => ({ quitByUser }))
vi.mock('../src/shared/i18n', () => ({ t: (text: string) => text, onLanguage: vi.fn() }))
import { appMenuTemplate, hideYogurt, installAppMenu } from '../src/main/appMenu'

const sidebarItem = (template = state.templates.at(-1)!) => template
  .flatMap(item => Array.isArray(item.submenu) ? item.submenu : [])
  .find(item => item.id === 'toggle-sidebar')!

beforeEach(() => { state.templates.length = 0; state.handlers.clear() })

it.each(['darwin', 'win32', 'linux'])('routes page Undo and Redo on %s only while the main meeting page requests it', os => {
  const webContents = { send: vi.fn(), undo: vi.fn(), redo: vi.fn() }
  const main = { id: 1, webContents, isDestroyed: () => false, isFocused: () => true } as unknown as BrowserWindow
  installAppMenu(() => main, undefined, os)
  const items = () => state.templates.at(-1)!.flatMap(item => Array.isArray(item.submenu) ? item.submenu : [])
  const report = state.handlers.get('page-undo:active')!
  const before = state.templates.length
  report({ sender: {} }, true); report({ sender: webContents }, 'true')
  expect(state.templates).toHaveLength(before)
  expect(items().find(item => item.role === 'undo')).toBeDefined()
  report({ sender: webContents }, true)
  for (const direction of ['undo', 'redo'] as const) {
    const item = items().find(item => item.id === `page-${direction}`)!
    expect(item.role).toBeUndefined()
    expect(item.accelerator).toBe(direction === 'undo' ? 'CommandOrControl+Z' : os === 'darwin' ? 'Shift+Command+Z' : 'Ctrl+Y')
    ;(item.click as (...args: unknown[]) => void)(item, main)
    expect(webContents.send).toHaveBeenLastCalledWith('page-undo:command', direction)
    const other = { id: 2, isDestroyed: () => false, webContents: { undo: vi.fn(), redo: vi.fn() } }
    state.fromId.mockReturnValue(other)
    ;(item.click as (...args: unknown[]) => void)(item, other)
    expect(other.webContents[direction]).toHaveBeenCalledOnce()
  }
  const native = state.handlers.get('page-undo:native')!
  native({ sender: {} }, 'undo'); native({ sender: webContents }, 'delete')
  expect(webContents.undo).not.toHaveBeenCalled()
  native({ sender: webContents }, 'undo')
  expect(webContents.undo).toHaveBeenCalledOnce()
  report({ sender: webContents }, false)
  expect(items().find(item => item.role === 'undo')).toBeDefined()
  expect(items().find(item => item.role === 'redo')).toBeDefined()
  expect(items().find(item => item.id === 'page-undo')).toBeUndefined()
})

it('keeps Command+H wired to Hide while page Undo turns on and off', () => {
  const hide = vi.fn(), webContents = { send: vi.fn() }
  const main = { webContents, isDestroyed: () => false } as unknown as BrowserWindow
  installAppMenu(() => main, undefined, 'darwin', hide)
  for (const active of [true, false, true]) {
    state.handlers.get('page-undo:active')!({ sender: webContents }, active)
    const items = state.templates.at(-1)!.flatMap(item => Array.isArray(item.submenu) ? item.submenu : [])
    const item = items.find(item => item.id === 'hide')!
    expect(item).toMatchObject({ accelerator: 'Command+H', click: hide })
    ;(item.click as () => void)()
    expect(items.some(item => item.id === 'page-undo')).toBe(active)
  }
  expect(hide).toHaveBeenCalledTimes(3)
  expect(webContents.send).not.toHaveBeenCalled()
})

it('documents the native sidebar shortcut and names the action for the current state', () => {
  const toggle = vi.fn()
  for (const [open, label, enabled] of [[true, 'Hide sidebar', true], [false, 'Show sidebar', true], [null, 'Show sidebar', false]] as const) {
    expect(sidebarItem(appMenuTemplate('Yogurt', { open, toggle }))).toMatchObject({
      label, enabled, accelerator: 'Control+Command+S',
    })
  }
})

it('accepts sidebar state only from the main window and sends the menu action back there', () => {
  const webContents = { send: vi.fn() }
  let main: BrowserWindow | undefined = { webContents, isDestroyed: () => false } as unknown as BrowserWindow
  installAppMenu(() => main)
  expect(sidebarItem()).toMatchObject({ enabled: false })
  const report = state.handlers.get('sidebar:state')!
  expect(report).toBeTypeOf('function')
  report({ sender: webContents }, true)
  expect(sidebarItem()).toMatchObject({ label: 'Hide sidebar', enabled: true })
  const before = state.templates.length
  report({ sender: {} }, false)
  report({ sender: webContents }, 'false')
  expect(state.templates).toHaveLength(before)
  ;(sidebarItem().click as () => void)()
  expect(webContents.send).toHaveBeenCalledExactlyOnceWith('sidebar:toggle')
  report({ sender: webContents }, false)
  expect(sidebarItem()).toMatchObject({ label: 'Show sidebar', enabled: true })
  report({ sender: webContents }, null)
  expect(sidebarItem()).toMatchObject({ enabled: false })
  ;(sidebarItem().click as () => void)()
  main = undefined
  ;(sidebarItem().click as () => void)()
  expect(webContents.send).toHaveBeenCalledTimes(1)
})

it('offers reopen shortcuts only while the main window is hidden, without changing its route', () => {
  let visible = false
  const main = { isDestroyed: () => false, isVisible: () => visible } as BrowserWindow
  const reopen = vi.fn()
  const refresh = installAppMenu(() => main, reopen)
  const shortcuts = () => state.templates.at(-1)!.flatMap(item => Array.isArray(item.submenu) ? item.submenu : [])
    .filter(item => item.id?.startsWith('reopen-'))
  expect(shortcuts().map(item => item.accelerator)).toEqual(['Command+N', 'Command+J'])
  for (const item of shortcuts()) (item.click as () => void)()
  expect(reopen).toHaveBeenCalledTimes(2)
  visible = true; refresh()
  expect(shortcuts()).toEqual([]) // The renderer keeps its existing shortcuts while visible.
})

it('Quit (the menu, Cmd+Q, Ctrl+Q) is the person quitting, so an AI app won\'t start Yogurt again (#147)', () => {
  for (const [os, accelerator] of [['darwin', 'Command+Q'], ['win32', 'Ctrl+Q'], ['linux', 'Ctrl+Q']] as const) {
    const item = appMenuTemplate('Yogurt', undefined, undefined, os).flatMap(i => Array.isArray(i.submenu) ? i.submenu : []).find(i => i.id === 'quit')!
    expect(item).toMatchObject({ accelerator })
    expect(item.role).toBeUndefined()
    quitByUser.mockClear()
    ;(item.click as () => void)()
    expect(quitByUser).toHaveBeenCalledOnce()
  }
})

describe('Windows and Linux', () => {
  const all = (template: MenuItemConstructorOptions[]) => template.flatMap(item => Array.isArray(item.submenu) ? item.submenu : [])
  it("have no app menu or the Mac's own items, and use Ctrl", () => {
    for (const os of ['win32', 'linux']) {
      const template = appMenuTemplate('Yogurt', { open: true, toggle: vi.fn() }, vi.fn(), os)
      expect(template.map(item => item.label)).toEqual(['File', 'Edit', 'View', 'Window'])
      const roles = all(template).map(item => item.role).filter(Boolean)
      for (const mac of ['about', 'services', 'hide', 'hideOthers', 'unhide', 'front', 'zoom']) expect(roles).not.toContain(mac)
      expect(roles).toEqual(expect.arrayContaining(['close', 'undo', 'copy', 'paste', 'reload', 'toggleDevTools', 'zoomIn', 'togglefullscreen', 'minimize']))
      expect(sidebarItem(template)).toMatchObject({ accelerator: 'Ctrl+Shift+S' })
      expect(all(template).find(item => item.id === 'quit')).toMatchObject({ accelerator: 'Ctrl+Q' })
      // no window can be focused while it's hidden there, so no hidden reopen shortcuts
      expect(all(template).filter(item => item.id?.startsWith('reopen-'))).toEqual([])
      expect(JSON.stringify(template)).not.toContain('Command')
    }
  })
  it('hides the menu bar itself, keeping its shortcuts', () => {
    installAppMenu(() => undefined, undefined, 'win32')
    expect(state.templates.at(-1)!.map(item => item.label)).toEqual(['File', 'Edit', 'View', 'Window'])
  })
})

describe('Hide Yogurt (Command+H) while the recording pill would float over other apps (#315)', () => {
  const hideItem = (template: MenuItemConstructorOptions[]) => template.flatMap(item => Array.isArray(item.submenu) ? item.submenu : []).find(item => item.id === 'hide')!
  const window = (visible: boolean) => ({ isDestroyed: () => false, isVisible: () => visible, hide: vi.fn() })
  it('hides only the windows, so the pill can show; hiding the whole app brought the window straight back', () => {
    const appHide = vi.fn(), main = window(true), card = window(true), pill = window(false), gone = window(false)
    hideYogurt({ pill: () => true, windows: () => [main, card, pill, gone], isPill: w => w === pill, appHide })
    expect(main.hide).toHaveBeenCalled(); expect(card.hide).toHaveBeenCalled()
    expect(pill.hide).not.toHaveBeenCalled(); expect(gone.hide).not.toHaveBeenCalled()
    expect(appHide).not.toHaveBeenCalled()
  })
  it('hides the whole app as usual when no pill would show', () => {
    const appHide = vi.fn(), main = window(true)
    hideYogurt({ pill: () => false, windows: () => [main], isPill: () => false, appHide })
    expect(appHide).toHaveBeenCalled(); expect(main.hide).not.toHaveBeenCalled()
  })
  it('is the Hide item, on Command+H, when given', () => {
    const hide = vi.fn()
    const item = hideItem(appMenuTemplate('Yogurt', undefined, undefined, 'darwin', hide))
    expect(item).toMatchObject({ label: 'Hide {app}', accelerator: 'Command+H' })
    expect(item.role).toBeUndefined()
    ;(item.click as () => void)(); expect(hide).toHaveBeenCalled()
  })
})
