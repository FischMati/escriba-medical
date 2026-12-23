import * as local from '../main/asr'
import type { AsrBackend } from '../main/asr/recordingBackend'
import type { Track } from '../main/capture'

type LocalOptions = Parameters<typeof local.hookTranscription>[0]
type MedicalOptions = Pick<LocalOptions, 'server' | 'nameOf' | 'speech'> & {
  savedNames(id: string): local.RecordedOptions['nameOf']
}

// The ASR implementation is entirely in Core. The host owns the vault and
// broadcasts only committed lines, using the IDs returned by that exact write.
export function medicalAsr({ savedNames, ...device }: MedicalOptions): AsrBackend {
  return {
    ...local,
    hookTranscription({ server: _server, speech: _speech, transcriber: _transcriber, ...options }) {
      local.hookTranscription({ ...options, ...device })
    },
    // Quitting and locking seal the audio next, which waits for its transcript. Past the limit, what is still
    // unread is let go: the next launch reads it from the saved recording.
    async settleTranscription(capMs) {
      await local.settleTranscription(capMs)
      for (const { meetingId } of local.transcriptPartials()) void local.cancelTranscript(meetingId)
    },
    async transcribeRecorded(id, tracks, stopped, options) {
      // A decoder may own a temporary decrypted file. Close even if another
      // track fails before Yogurt reaches the normal end of feedRecording.
      const open = new Set<AsyncIterator<Float32Array>>()
      const inputs: typeof tracks = {}
      for (const track of Object.keys(tracks) as Track[]) {
        const source = tracks[track]
        if (!source) continue
        inputs[track] = { [Symbol.asyncIterator]() {
          const it = source[Symbol.asyncIterator]()
          open.add(it)
          return {
            async next() {
              const result = await it.next()
              if (result.done) open.delete(it)
              return result
            },
            async return() {
              open.delete(it)
              return it.return ? it.return() : { done: true, value: undefined }
            },
          }
        } }
      }
      const failures: unknown[] = []
      let complete = false
      try {
        complete = await local.transcribeRecorded(id, inputs, stopped, { ...options, nameOf: savedNames(id) })
      } catch (error) { failures.push(error) }
      const closed = await Promise.allSettled([...open].map(async it => it.return?.()))
      for (const result of closed) if (result.status === 'rejected') failures.push(result.reason)
      if (failures.length > 1) throw new AggregateError(failures, 'Failed to transcribe and close recording')
      if (failures.length) throw failures[0]
      return complete
    },
  }
}
