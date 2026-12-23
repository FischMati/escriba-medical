import { ipcMain } from 'electron'
import type { DictationSettings } from '../shared/dictation'
import type { ShareView } from '../shared/sharing'
import type { hookDictation as yogurtDictation } from '../main/dictation'
import type { hookSharing as yogurtSharing } from '../main/sharingIpc'

/**
 * Partes de Yogurt que Medical no ofrece: el dictado en otras apps y los enlaces compartidos, que suben la sesión a un
 * servidor. Se llaman igual que en Yogurt, así `main/index.ts` solo cambia de dónde las importa. La ventana todavía
 * puede consultarlas y un canal sin respuesta da error.
 */
const answer = (channels: string[], value?: unknown) => { for (const channel of channels) ipcMain.handle(channel, () => value) }

export const hookDictation: typeof yogurtDictation = () => {
  const settings: DictationSettings = { on: false, playSounds: false, pasteAutomatically: false, restoreClipboard: false, muteOthers: false,
    shortcut: '', taken: false, canPaste: false, pasteDeferred: false, available: false }
  answer(['dictation:settings', 'dictation:set', 'dictation:paste-explanation'], settings)
  answer(['dictation:fn-system-action'], null)
  answer(['dictation:history', 'dictation:remove', 'dictation:clear'], [])
  answer(['dictation:copy', 'dictation:allow-paste'], false)
  return { apply() {}, stop() {} }
}
export const readDictation = async (_samples: Float32Array, _o: { signal?: AbortSignal; words: string[] }) => ''
export const warmDictation = () => undefined

export const hookSharing: typeof yogurtSharing = () => {
  const none = (meetingId: string): ShareView => ({ meetingId, title: '', startedAt: 0, summary: '', available: false, problem: 'unavailable' })
  for (const action of ['get', 'create', 'update', 'stop', 'copy', 'retry']) ipcMain.handle(`sharing:${action}`, (_e, id: string) => none(id))
  answer(['sharing:list'], [])
  return { stop() {}, live: () => false, end: async () => {}, settled: async () => {} }
}
