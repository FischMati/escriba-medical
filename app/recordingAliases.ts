import { fileURLToPath } from 'node:url'

// CaptureActivity needs a speech level. Medical supplies a local value,
// not the streaming client, vendor services or credentials from Work.
export const recordingAliases = {
  '@vendor-natively/electron/audio/sttGapRecovery': fileURLToPath(new URL('./src/escriba/activityThreshold.ts', import.meta.url)),
}

const local = (file: string) => fileURLToPath(new URL('./src/escriba/' + file, import.meta.url))
const source = (file: string) => fileURLToPath(new URL('./src/' + file, import.meta.url))

// The Medical reader stands in only where the upstream ASR creates its own, its lines only where that one makes them,
// and its echo rule only where lines are hidden.
// The Medical spelling rule stands in everywhere: transcript, notes, chat and library.
// Yogurt's base brings its own copy of the ASR. It stays as it came, and the one that runs is Core's, in main/yogurt.
// Yogurt's tests run on the store Medical ships.
export const medicalSpeechVocabulary = {
  name: 'medical-speech-vocabulary',
  enforce: 'pre' as const,
  resolveId(id: string, importer = '') {
    const from = importer.replaceAll('\\', '/')
    if (id === './transcribe' && from.endsWith('/src/main/yogurt/index.ts')) return local('medicalReader.ts')
    if (id === './parakeet' && from.endsWith('/src/main/yogurt/transcribe.ts')) return local('qwenLines.ts')
    if (id === './echo' && /\/src\/main\/yogurt\/(index|pipeline)\.ts$/.test(from)) return local('echo.ts')
    if (/^\.\.?\/vocab$/.test(id) && from.includes('/src/main/')) return local('speechVocabulary.ts')
    // The words of a meeting use Core's list of mail providers, and the contact filters Medical's own.
    if (id === '../shared/people' && from.endsWith('/src/main/vocab.ts')) return source('shared/yogurtPeople.ts')
    const asr = /\/asr\/(appleSpeech|chunker|fake|parakeet|reread|server|speedCheck|transcribe)$/.exec(id)
    if (asr) return source(`main/yogurt/${asr[1]}.ts`)
    if (id === '../src/main/store' && from.includes('/app/test/')) return local('medicalStore.ts')
  },
}
