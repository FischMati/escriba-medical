import { app, clipboard, ClipboardItem, dialog, ipcMain, ShareMenu, type BrowserWindow } from 'electron'
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileNameFor, toClipboard, toMarkdownFile, toPlainText, transcriptClipboard, withHead } from '../shared/exportNotes'
import type { Store } from './store'
import { isFake } from './paths'
import { t } from '../shared/i18n'
import { projectWebsite } from '../shared/project'
import { readClean } from '../shared/cleanRead'
import { notesForFile } from '../escriba/sessionFile'

/** the notes on the side shown, falling back to the person's own when the enhanced ones are not there */
function notesOf(store: Pick<Store, 'notes'>, id: string, side: unknown) {
  const { mine, enhanced } = store.notes(id)
  return side === 'enhanced' && enhanced != null ? { md: enhanced, summary: true } : { md: mine, summary: false }
}

/**
 * Copy and export. The window only says which meeting and which side; the text is built here from what is saved,
 * and the file goes where the save dialog says, never to a path the window made up.
 */
export function hookShare(d: { store: Pick<Store, 'meeting' | 'notes' | 'segments'>; window: () => BrowserWindow | undefined; includeRecordingCredit: () => boolean }) {
  const transcript = (id: string) => { const lines = d.store.segments(id); return readClean(lines) }
  ipcMain.handle('share:app-link', (event, x: unknown, y: unknown) => {
    const win = d.window()
    if (process.platform !== 'darwin' || !win || win.isDestroyed() || win.webContents !== event.sender || event.senderFrame !== event.sender.mainFrame) return false
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return false
    const zoom = event.sender.getZoomFactor()
    const [width, height] = win.getContentSize()
    new ShareMenu({ urls: [projectWebsite] }).popup({
      window: win,
      x: Math.max(0, Math.min(width - 1, Math.round(x * zoom))),
      y: Math.max(0, Math.min(height - 1, Math.round(y * zoom))),
    })
    return true
  })
  ipcMain.handle('share:copy', async (_e, id: unknown, what: unknown, side: unknown): Promise<'copied' | 'nothing' | 'failed'> => {
    if (typeof id !== 'string' || (what !== 'notes' && what !== 'transcript')) return 'nothing'
    const notes = what === 'notes' ? notesOf(d.store, id, side) : null
    const meeting = d.store.meeting(id)
    const data = notes
      ? toClipboard(notes.summary && meeting && toPlainText(notes.md).trim() ? withHead(meeting, notes.md) : notes.md, notes.summary && d.includeRecordingCredit())
      : transcriptClipboard(transcript(id))
    if (!data.text.trim()) return 'nothing'
    try {
      await clipboard.write([new ClipboardItem({ 'text/plain': data.text, 'text/html': data.html })])
      return 'copied'
    } catch (err) {
      console.error('copy failed', err)
      return 'failed'
    }
  })
  ipcMain.handle('share:save', async (_e, id: unknown, side: unknown): Promise<'saved' | 'cancelled' | 'failed'> => {
    const m = typeof id === 'string' ? d.store.meeting(id) : undefined
    if (!m) return 'failed'
    // tests name the file themselves; people get the Mac's save panel
    let path: string | undefined = isFake() ? process.env.YOGURT_EXPORT_PATH : undefined
    if (!path) {
      const opts = { title: t('Save as file'), defaultPath: join(app.getPath('documents'), fileNameFor(m.title, m.startedAt)), filters: [{ name: t('Text file'), extensions: ['md'] }] }
      const win = d.window()
      const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
      if (r.canceled || !r.filePath) return 'cancelled'
      path = r.filePath
    }
    let staging: string | undefined
    try {
      // Stage on the destination's filesystem: a failed write must not truncate an earlier export.
      staging = await mkdtemp(join(dirname(path), '.yogurt-export-'))
      const file = join(staging, 'notes.md')
      const notes = notesForFile(d.store.notes(m.id), side)
      await writeFile(file, toMarkdownFile(m, notes.enhanced ?? notes.mine, transcript(m.id), d.includeRecordingCredit(), notes.enhanced != null ? notes.mine : ''), 'utf8')
      await rename(file, path)
      return 'saved'
    } catch (err) {
      console.error('export failed', err)
      return 'failed'
    } finally {
      if (staging) await rm(staging, { recursive: true, force: true }).catch((err) => console.warn('export cleanup failed', err))
    }
  })
}
