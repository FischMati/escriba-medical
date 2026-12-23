// Medical owns persistence and distribution. All ASR decisions live in Core.
import * as local from '../yogurt'
import type { Store } from '../store'
import type { HookTranscriptionOptions } from './recordingBackend'
export * from '../yogurt'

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
  const storage: LocalOptions['store'] = {
    updateMeeting(id, changes) {
      if (changes.transcriptionPending === true) unsaved.delete(id)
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
        catch (error) {
          store.deferAsrCleanup?.(ids)
          warn('transcribe-failed')
          throw error
        }
      }
    }),
    addSegments(lines) {
      const id = lines[0]?.meetingId, late = unsaved.get(id) ?? []
      if (late.length && store.meeting?.(id)?.state !== 'recording') throw new Error('Incomplete transcript write')
      let ids: number[]
      try { ids = store.addSegments([...late, ...lines]) }
      catch (err) {
        unsaved.set(id, [...late, ...lines])
        if (!late.length) warn('transcribe-failed')
        throw err
      }
      unsaved.delete(id)
      ids = ids.slice(late.length)
      lines.forEach((line, i) => committed.set(line, ids[i]))
      // Core already tried to show the late ones: the screens read them from the store
      if (late.length) options.refresh?.(id)
      return ids
    },
  }
  return local.hookTranscription({ ...options, store: storage, warn, send(line) {
    const id = committed.get(line)
    if (id === undefined) return
    committed.delete(line)
    send({ ...line, id })
  } })
}
