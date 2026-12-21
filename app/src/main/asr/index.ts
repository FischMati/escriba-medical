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
  // A retry resumes at the last committed line. Once a write fails, never
  // advance that boundary across missing audio in this pass.
  const failed = new Set<string>()
  const storage: LocalOptions['store'] = {
    updateMeeting(id, changes) {
      if (changes.transcriptionPending === true) failed.delete(id)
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
      const id = lines[0]?.meetingId
      if (id && failed.has(id)) throw new Error('Incomplete transcript write')
      try {
        const ids = store.addSegments(lines)
        lines.forEach((line, i) => committed.set(line, ids[i]))
        return ids
      } catch (err) {
        if (id) failed.add(id)
        warn('transcribe-failed')
        throw err
      }
    },
  }
  return local.hookTranscription({ ...options, store: storage, warn, send(line) {
    const id = committed.get(line)
    if (id === undefined) return
    committed.delete(line)
    send({ ...line, id })
  } })
}
