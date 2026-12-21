// Medical owns persistence and distribution. All ASR decisions live in Core.
import * as local from '../yogurt'
import type { HookTranscriptionOptions } from './recordingBackend'
export * from '../yogurt'

type LocalOptions = Omit<Parameters<typeof local.hookTranscription>[0], 'send'> & Pick<HookTranscriptionOptions, 'send'>

// Only broadcast a final when its exact object was successfully committed.
export function hookTranscription({ store, send, warn, ...options }: LocalOptions) {
  const committed = new WeakMap<object, number>()
  const storage: LocalOptions['store'] = {
    updateMeeting: store.updateMeeting.bind(store),
    meeting: store.meeting?.bind(store),
    segments: store.segments?.bind(store),
    hideSegments: store.hideSegments?.bind(store),
    deleteSegments: store.deleteSegments?.bind(store),
    addSegments(lines) {
      try {
        const ids = store.addSegments(lines)
        lines.forEach((line, i) => committed.set(line, ids[i]))
        return ids
      } catch (err) { warn('transcribe-failed'); throw err }
    },
  }
  return local.hookTranscription({ ...options, store: storage, warn, send(line) {
    const id = committed.get(line)
    if (id === undefined) return
    committed.delete(line)
    send({ ...line, id })
  } })
}
