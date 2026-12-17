import { t } from './i18n'
// An idle stream is still open until the recorder sends its signed close.
export const incomingTranscriptOpen = (source?: string | null) => source === 'escriba-live' || source === 'escriba-idle'
export type TranscriptionState = 'manual' | 'preparing' | 'queued' | 'transcribing' | 'waiting-model' | 'waiting-recording' | 'stopped' | 'error' | 'done'
export const transcriptionBusy = (state?: TranscriptionState | null) => !!state && ['preparing','queued','transcribing','waiting-model','waiting-recording'].includes(state)
export function transcriptionLabel(state?: TranscriptionState | null) {
  return state === 'manual' ? t('You can transcribe this call when you are ready.') : state === 'preparing' ? t('Preparing audio…') : state === 'waiting-model' ? t('Waiting for the speech model') : state === 'waiting-recording' ? t('Waiting for recording to stop') : state === 'stopped' ? t('Transcription stopped.') : state === 'error' ? t("Yogurt couldn't transcribe this file.") : state && state !== 'done' ? t('Transcribing…') : undefined
}
