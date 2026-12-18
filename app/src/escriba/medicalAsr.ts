import * as local from '../main/asr'
import type { AsrBackend } from '../main/asr/recordingBackend'

type LocalOptions = Parameters<typeof local.hookTranscription>[0]
type MedicalOptions = Pick<LocalOptions, 'transcriber' | 'nameOf' | 'speech'> & {
  savedNames(id: string): local.RecordedOptions['nameOf']
}

/** The speech engine and call attribution belong to this device. Only the text
 * committed by the local pipeline can enter Medical's live sharing protocol. */
export function medicalAsr({ savedNames, ...device }: MedicalOptions): AsrBackend {
  return {
    ...local,
    hookTranscription({ server: _server, speech: _speech, transcriber: _transcriber, ...options }) {
      local.hookTranscription({ ...options, ...device })
    },
    transcribeRecorded(id, tracks, stopped, options) {
      return local.transcribeRecorded(id, tracks, stopped, {
        ...options,
        language: options?.language ?? undefined,
        nameOf: savedNames(id),
      })
    },
  }
}
