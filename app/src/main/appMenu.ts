import { app, BrowserWindow, ipcMain, Menu, type BaseWindow, type MenuItemConstructorOptions } from 'electron'
import { onLanguage, t } from '../shared/i18n'
import { quitByUser } from './quitByUser'

/**
 * The Mac's menu bar for Yogurt: Electron's own menu, with every label in the interface language
 * (Electron's are English only). The roles keep what each item does and its shortcut. Quit is the person's own,
 * so an AI app won't start Yogurt again until they open it (#147).
 */
type PageUndo = (direction: 'undo' | 'redo', window: BaseWindow | undefined) => void
const undoItems = (os: string, pageUndo?: PageUndo): MenuItemConstructorOptions[] => (['undo', 'redo'] as const).map(role => ({
  label: role === 'undo' ? t('Undo') : t('Redo'),
  ...(pageUndo ? { id: `page-${role}`, accelerator: role === 'undo' ? 'CommandOrControl+Z' : os === 'darwin' ? 'Shift+Command+Z' : 'Ctrl+Y', click: (_item, window) => pageUndo(role, window) } : { role }),
}))

export function appMenuTemplate(name = app.name, sidebar?: { open: boolean | null; toggle(): void }, reopen?: () => void, os = 'darwin', hide?: () => void, pageUndo?: PageUndo): MenuItemConstructorOptions[] {
  if (os !== 'darwin') return pcMenuTemplate(sidebar, os, pageUndo)
  return [
    { label: name, submenu: [
      { role: 'about', label: t('About {app}', { app: name }) },
      { type: 'separator' },
      { role: 'services', label: t('Services') },
      { type: 'separator' },
      hide ? { id: 'hide', label: t('Hide {app}', { app: name }), accelerator: 'Command+H', click: hide } : { id: 'hide', role: 'hide', label: t('Hide {app}', { app: name }) },
      { role: 'hideOthers', label: t('Hide Others') },
      { role: 'unhide', label: t('Show All') },
      { type: 'separator' },
      { id: 'quit', label: t('Quit {app}', { app: name }), accelerator: 'Command+Q', click: () => quitByUser() },
    ] },
    { label: t('File'), submenu: [
      // With no visible renderer, these app-local shortcuts only bring the retained window back.
      ...(reopen ? ['N', 'J'].map(key => ({ id: `reopen-${key}`, label: t('Open Yogurt'), accelerator: `Command+${key}`, visible: false, acceleratorWorksWhenHidden: true, click: reopen })) : []),
      { role: 'close', label: t('Close Window') },
    ] },
    { label: t('Edit'), submenu: [
      ...undoItems(os, pageUndo),
      { type: 'separator' },
      { role: 'cut', label: t('Cut') },
      { role: 'copy', label: t('Copy') },
      { role: 'paste', label: t('Paste') },
      { role: 'pasteAndMatchStyle', label: t('Paste and Match Style') },
      { role: 'delete', label: t('Delete') },
      { role: 'selectAll', label: t('Select All') },
    ] },
    { label: t('View'), submenu: [
      { id: 'toggle-sidebar', label: sidebar?.open ? t('Hide sidebar') : t('Show sidebar'), accelerator: 'Control+Command+S', enabled: sidebar?.open != null, click: () => sidebar?.toggle() },
      { type: 'separator' },
      { role: 'reload', label: t('Reload') },
      { role: 'forceReload', label: t('Force Reload') },
      { role: 'toggleDevTools', label: t('Toggle Developer Tools') },
      { type: 'separator' },
      { role: 'resetZoom', label: t('Actual Size') },
      { role: 'zoomIn', label: t('Zoom In') },
      { role: 'zoomOut', label: t('Zoom Out') },
      { type: 'separator' },
      { role: 'togglefullscreen', label: t('Toggle Full Screen') },
    ] },
    { role: 'windowMenu', label: t('Window'), submenu: [
      { role: 'minimize', label: t('Minimize') },
      { role: 'zoom', label: t('Zoom') },
      { type: 'separator' },
      { role: 'front', label: t('Bring All to Front') },
    ] },
  ]
}

/**
 * Windows and Linux: no app menu and no Mac-only items. The windows hide the menu bar; the menu stays
 * for its shortcuts (zoom, reload, the sidebar), with Ctrl.
 */
function pcMenuTemplate(sidebar: { open: boolean | null; toggle(): void } | undefined, os: string, pageUndo?: PageUndo): MenuItemConstructorOptions[] {
  return [
    { label: t('File'), submenu: [
      { role: 'close', label: t('Close Window'), accelerator: 'Ctrl+W' },
      { id: 'quit', label: t('Quit {app}', { app: 'Yogurt' }), accelerator: 'Ctrl+Q', click: () => quitByUser() },
    ] },
    { label: t('Edit'), submenu: [
      ...undoItems(os, pageUndo),
      { type: 'separator' },
      { role: 'cut', label: t('Cut') },
      { role: 'copy', label: t('Copy') },
      { role: 'paste', label: t('Paste') },
      { role: 'pasteAndMatchStyle', label: t('Paste and Match Style'), accelerator: 'Ctrl+Shift+V' },
      { role: 'delete', label: t('Delete') },
      { role: 'selectAll', label: t('Select All') },
    ] },
    { label: t('View'), submenu: [
      { id: 'toggle-sidebar', label: sidebar?.open ? t('Hide sidebar') : t('Show sidebar'), accelerator: 'Ctrl+Shift+S', enabled: sidebar?.open != null, click: () => sidebar?.toggle() },
      { type: 'separator' },
      { role: 'reload', label: t('Reload') },
      { role: 'forceReload', label: t('Force Reload') },
      { role: 'toggleDevTools', label: t('Toggle Developer Tools') },
      { type: 'separator' },
      { role: 'resetZoom', label: t('Actual Size') },
      { role: 'zoomIn', label: t('Zoom In') },
      { role: 'zoomOut', label: t('Zoom Out') },
      { type: 'separator' },
      { role: 'togglefullscreen', label: t('Toggle Full Screen') },
    ] },
    { label: t('Window'), submenu: [
      { role: 'minimize', label: t('Minimize'), accelerator: 'Ctrl+M' },
    ] },
  ]
}

/** Sets the menu, and sets it again when the interface language changes */
type Hideable = Pick<BrowserWindow, 'isDestroyed' | 'isVisible' | 'hide'>
/**
 * Command+H. While the recording pill would float over other apps, only Yogurt's windows hide so the pill shows:
 * hiding the whole app hid the pill too, and showing it again un-hid the app, window and all (#315).
 */
export function hideYogurt<W extends Hideable>(d: { pill(): boolean; windows(): W[]; isPill(w: W): boolean; appHide(): void }) {
  if (!d.pill()) return d.appHide()
  for (const w of d.windows()) if (!w.isDestroyed() && w.isVisible() && !d.isPill(w)) w.hide()
}

export function installAppMenu(mainWindow: () => BrowserWindow | undefined, reopen?: () => void, os = 'darwin', hide?: () => void) {
  let open: boolean | null = null
  let pageUndoActive = false
  const pageUndo: PageUndo = (direction, window) => {
    if (!window || window.isDestroyed()) return
    const main = mainWindow()
    if (window === main && pageUndoActive) main.webContents.send('page-undo:command', direction)
    else BrowserWindow.fromId(window.id)?.webContents[direction]()
  }
  const toggle = () => {
    const window = mainWindow()
    if (open !== null && window && !window.isDestroyed()) window.webContents.send('sidebar:toggle')
  }
  const set = () => Menu.setApplicationMenu(Menu.buildFromTemplate(appMenuTemplate(app.name, { open, toggle }, reopen && !mainWindow()?.isVisible() ? reopen : undefined, os, hide, pageUndoActive ? pageUndo : undefined)))
  ipcMain.on('page-undo:active', (event, value: unknown) => {
    if (event.sender !== mainWindow()?.webContents || typeof value !== 'boolean' || value === pageUndoActive) return
    pageUndoActive = value; set()
  })
  ipcMain.on('page-undo:native', (event, direction: unknown) => {
    const window = mainWindow()
    if (event.sender !== window?.webContents || !window?.isFocused() || (direction !== 'undo' && direction !== 'redo')) return
    window.webContents[direction]()
  })
  ipcMain.on('sidebar:state', (event, value: unknown) => {
    if (event.sender !== mainWindow()?.webContents || (value !== null && typeof value !== 'boolean') || value === open) return
    open = value
    set()
  })
  set()
  onLanguage(set)
  return set
}
