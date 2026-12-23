// Medical owns persistence and distribution. All ASR decisions live in Core.
import * as local from '../main/yogurt'
import { keepErrorHandlers } from '../main/keepErrorHandlers'
import type { HookTranscriptionOptions } from '../main/asr/recordingBackend'
import type { Store } from './medicalStore'
export * from '../main/yogurt'

type OriginalOptions = Parameters<typeof local.hookTranscription>[0]
type LocalOptions = Omit<OriginalOptions, 'send' | 'store'> & Pick<HookTranscriptionOptions, 'send'> & {
  store: OriginalOptions['store'] & Partial<Pick<Store, 'deferAsrCleanup'>>
}

// Only broadcast a final when its exact object was successfully committed.
export function hookTranscription({ store, send, warn, ...options }: LocalOptions) {
  const committed = new WeakMap<object, number>()
  // Lines a write left out. A retry resumes at the last committed line, so never
  // save past them: while recording they go first in the next write, and in a
  // saved recording the rest of the pass is refused.
  const unsaved = new Map<string, Parameters<LocalOptions['store']['addSegments']>[0]>()
  // Transcripts being written; true: some audio got no lines. Core reads again from there when it finishes, but only
  // remembers where while the app lives. What is saved from then on is marked, so the next launch can do the same.
  const open = new Map<string, boolean>()
  const storage: LocalOptions['store'] = {
    updateMeeting(id, changes) {
      if (changes.transcriptionPending === true) { unsaved.delete(id); open.set(id, false) }
      else if (changes.transcriptionPending === false) open.delete(id)
      return store.updateMeeting(id, changes)
    },
    meeting: store.meeting?.bind(store),
    segments: store.segments?.bind(store),
    hideSegments: store.hideSegments?.bind(store),
    // The vault deletes a set of IDs atomically. Retry a transient failure
    // before returning to Yogurt, which otherwise only logs a failed cleanup.
    deleteSegments: store.deleteSegments && (ids => {
      try { store.deleteSegments!(ids) }
      catch {
        try { store.deleteSegments!(ids) }
        catch (error) { warn('transcribe-failed'); throw error }
      }
    }),
    addSegments(lines) {
      const id = lines[0]?.meetingId, late = unsaved.get(id) ?? []
      if (late.length && store.meeting?.(id)?.state !== 'recording') throw new Error('Incomplete transcript write')
      let ids: number[]
      // Yogurt's store answers nothing; Medical's, the new lines' ids
      try { ids = store.addSegments([...late, ...lines]) as unknown as number[] }
      catch (err) {
        unsaved.set(id, [...late, ...lines])
        if (!late.length) warn('transcribe-failed')
        throw err
      }
      unsaved.delete(id)
      lines.forEach((line, i) => committed.set(line, ids[late.length + i]))
      if (open.get(id)) store.deferAsrCleanup?.(ids)
      // Core already tried to show the late ones: the screens read them from the store
      if (late.length) options.refresh?.(id)
      return ids.slice(late.length)
    },
  }
  // Yogurt loads its echo canceller in there.
  return keepErrorHandlers(() => local.hookTranscription({ ...options, store: storage, warn(code) {
    if (code === 'transcribe-failed' || code === 'falling-behind') for (const id of open.keys()) open.set(id, true)
    warn(code)
  }, send(line) {
    const id = committed.get(line)
    if (id === undefined) return
    committed.delete(line)
    send({ ...line, id })
  } }))
}
