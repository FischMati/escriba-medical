import { fileURLToPath } from 'node:url'

// CaptureActivity needs a speech level. Medical supplies a local value,
// not the streaming client, vendor services or credentials from Work.
export const recordingAliases = {
  '@vendor-natively/electron/audio/sttGapRecovery': fileURLToPath(new URL('./src/escriba/activityThreshold.ts', import.meta.url)),
}
