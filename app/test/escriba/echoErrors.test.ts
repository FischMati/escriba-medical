import { expect, it, vi } from 'vitest'
import { hookTranscription } from '../../src/escriba/transcription'
import { aec3, loadAec3 } from '../../src/main/yogurt/aec3'

it('starting the transcription leaves the errors of the process to the app', async () => {
  const handlers = () => ['uncaughtException', 'unhandledRejection'].map(event => (process as NodeJS.EventEmitter).listeners(event))
  const own = handlers()
  const unhook = hookTranscription({ store: { addSegments: vi.fn(), updateMeeting: vi.fn() }, modelPath: () => undefined, send: vi.fn(), warn: vi.fn() })
  await loadAec3()
  expect(aec3()).not.toBeNull()
  expect(handlers()).toEqual(own)
  unhook()
})
