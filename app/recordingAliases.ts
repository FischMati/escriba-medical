import { fileURLToPath } from 'node:url'

// CaptureActivity needs a speech level. Medical supplies a local value,
// not the streaming client, vendor services or credentials from Work.
export const recordingAliases = {
  '@vendor-natively/electron/audio/sttGapRecovery': fileURLToPath(new URL('./src/escriba/activityThreshold.ts', import.meta.url)),
}

const local = (file: string) => fileURLToPath(new URL('./src/escriba/' + file, import.meta.url))

// The Medical reader stands in only where the upstream ASR creates its own, its lines only where that one makes them,
// and its echo rule only where lines are hidden.
// The Medical spelling rule stands in everywhere: transcript, notes, chat and library.
export const medicalSpeechVocabulary = {
  name: 'medical-speech-vocabulary',
  enforce: 'pre' as const,
  resolveId(source: string, importer = '') {
    const from = importer.replaceAll('\\', '/')
    if (source === './transcribe' && from.endsWith('/src/main/yogurt/index.ts')) return local('medicalReader.ts')
    if (source === './parakeet' && from.endsWith('/src/main/yogurt/transcribe.ts')) return local('qwenLines.ts')
    if (source === './echo' && /\/src\/main\/yogurt\/(index|pipeline)\.ts$/.test(from)) return local('echo.ts')
    if (/^\.\.?\/vocab$/.test(source) && from.includes('/src/main/')) return local('speechVocabulary.ts')
  },
}
