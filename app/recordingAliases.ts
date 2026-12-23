import { fileURLToPath } from 'node:url'

// CaptureActivity needs a speech level. Medical supplies a local value,
// not the streaming client, vendor services or credentials from Work.
export const recordingAliases = {
  '@vendor-natively/electron/audio/sttGapRecovery': fileURLToPath(new URL('./src/escriba/activityThreshold.ts', import.meta.url)),
}

// Scope the Medical speech adapter to the one import in the upstream ASR.
// Notes, chat, settings and calendar continue using the complete vocabulary.
export const medicalSpeechVocabulary = {
  name: 'medical-speech-vocabulary',
  enforce: 'pre' as const,
  resolveId(source: string, importer?: string) {
    if (source === './transcribe' && importer?.replaceAll('\\', '/').endsWith('/src/main/yogurt/index.ts')) {
      return fileURLToPath(new URL('./src/escriba/medicalReader.ts', import.meta.url))
    }
    if (source === '../vocab' && importer?.replaceAll('\\', '/').endsWith('/src/main/yogurt/index.ts')) {
      return fileURLToPath(new URL('./src/escriba/speechVocabulary.ts', import.meta.url))
    }
  },
}
