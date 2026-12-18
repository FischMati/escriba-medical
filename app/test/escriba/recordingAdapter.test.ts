import { afterEach, expect, it, vi } from 'vitest'
import { medicalAsr } from '../../src/escriba/medicalAsr'
import * as local from '../../src/main/asr'
import * as core from '../../src/main/asr/recordingBackend'

vi.mock('../../src/main/asr', () => ({
  hookTranscription: vi.fn(),
  transcribeRecorded: vi.fn(async () => true),
  liveSilentMs: vi.fn(() => 12),
}))

afterEach(() => { core.resetAsrBackend(); vi.clearAllMocks() })

it('uses only the device transcriber and local attribution for a live Medical session', () => {
  const transcriber = vi.fn(() => [])
  const nameOf = () => 'local'
  const remote = vi.fn()
  const send = vi.fn()
  core.registerAsrBackend(medicalAsr({ transcriber, nameOf, savedNames: () => undefined }))
  core.hookTranscription({
    modelPath: () => 'local.bin', send, warn: vi.fn(),
    store: { addSegments: vi.fn(), updateMeeting: vi.fn() },
    server: remote, transcriber: remote, speech: remote,
  })
  const params = vi.mocked(local.hookTranscription).mock.calls[0][0]
  expect(params.transcriber).toBe(transcriber)
  expect(params.nameOf).toBe(nameOf)
  expect(params.send).toBe(send)
  expect(params.server).toBeUndefined()
  expect(params.speech).toBeUndefined()
  expect(core.liveSilentMs('m1')).toBe(12)
  expect(remote).not.toHaveBeenCalled()
})

it('reuses the saved call names and cancellation signal for a local reread', async () => {
  const controller = new AbortController()
  const fromMs = { me: 125 }
  const nameOf = () => 'saved'
  const savedNames = vi.fn(() => nameOf)
  const save = vi.fn()
  const stop = () => false
  core.registerAsrBackend(medicalAsr({ savedNames }))
  expect(await core.transcribeRecorded('m1', {}, stop, { language: null, signal: controller.signal, fromMs, save })).toBe(true)
  expect(savedNames).toHaveBeenCalledWith('m1')
  expect(local.transcribeRecorded).toHaveBeenCalledWith('m1', {}, stop, {
    nameOf, language: undefined, signal: controller.signal, fromMs, save,
  })
})
