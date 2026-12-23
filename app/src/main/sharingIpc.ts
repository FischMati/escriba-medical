import { clipboard, ipcMain, safeStorage, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { isId } from './ipcArgs'
import { createSharing } from './sharing'
import { isShareOptions, isShareUpdate, type ShareOptions, type ShareUpdate } from '../shared/sharing'
import type { Store } from './store'

export function hookSharing(d: { store: Store; window(): BrowserWindow | undefined; busy(id: string): boolean }) {
  const changed = () => { const win = d.window(); if (win && !win.isDestroyed()) win.webContents.send('sharing:changed') }
  const sharing = createSharing({ ...d, changed, storage: safeStorage, copy: async text => { clipboard.writeText(text) },
    progress: (id, phase) => { const win = d.window(); if (win && !win.isDestroyed()) win.webContents.send('sharing:progress', id, phase) } })
  const trusted = (event: IpcMainInvokeEvent) => {
    const win = d.window()
    if (!win || win.isDestroyed() || event.sender !== win.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Sharing unavailable')
  }
  ipcMain.handle('sharing:list', event => { trusted(event); return sharing.list() })
  for (const method of ['get', 'copy', 'stop', 'retry'] as const) ipcMain.handle(`sharing:${method}`, (event, id: unknown) => {
    trusted(event)
    if (!isId(id)) throw new Error('Invalid meeting')
    return sharing[method](id)
  })
  for (const method of ['create', 'update'] as const) ipcMain.handle(`sharing:${method}`, (event, id: unknown, options: unknown) => {
    trusted(event)
    if (!isId(id) || (method === 'create' ? !isShareOptions(options) : options !== undefined && !isShareUpdate(options))) throw new Error('Invalid sharing settings')
    return method === 'create' ? sharing.create(id, options as ShareOptions) : sharing.update(id, options as ShareUpdate | undefined)
  })
  const timer = setInterval(() => { void sharing.tick().catch(() => { /* No raw network, keychain or database errors in diagnostics. */ }) }, 500)
  timer.unref()
  return { stop: () => clearInterval(timer), live: sharing.live, end: sharing.end, settled: sharing.settled }
}
