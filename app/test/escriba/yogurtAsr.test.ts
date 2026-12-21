import { afterEach, expect, it, vi } from 'vitest'
import { createTranscriber } from '../../src/main/yogurt/transcribe'
import { qwenServer } from '../../src/escriba/qwenServer'
import { medicalAsr } from '../../src/escriba/medicalAsr'
import * as core from '../../src/main/asr/recordingBackend'
import type { Qwen3TranscribeOpts } from '../../src/escriba/bridge'

const samples = Float32Array.from({ length: 32000 }, (_, i) => .15 * Math.sin(i / 5))
const chunk = { track: 'me' as const, startMs: 700, samples, clearMs: 1500 }
const empty = new Float32Array(16_000)
const dispose: Array<() => void> = []
afterEach(async () => {
  await core.settleTranscription(1500)
  core.stopTranscriptionServer()
  core.resetAsrBackend()
  dispose.splice(0).forEach(fn => fn())
})

it('passes audio, language and preview mode through the native Yogurt request, without leaking an endpoint to a web origin', async () => {
  const infer = vi.fn(async (_: Qwen3TranscribeOpts) => 'Un turno de prueba.')
  const local = qwenServer(infer, async () => ({ start: 0, end: 32000 }))
  dispose.push(local.kill)
  const [a, b] = await Promise.all([local.url(), local.url()])
  expect(a).toBe(b)
  expect(new URL(a).hostname).toBe('127.0.0.1')
  expect((await fetch(new URL('/inference', a), { method: 'POST' })).status).toBe(404)
  expect((await fetch(a + '/inference', { method: 'POST', headers: { Origin: 'https://example.org' } })).status).toBe(404)
  expect(infer).not.toHaveBeenCalled()
  const read = createTranscriber({ url: local.url, language: () => 'pt' })
  expect(await read(chunk, { partial: true })).toMatchObject([{ track: 'me', startMs: 700, endMs: 2700 }])
  expect(infer.mock.calls[0][0]).toMatchObject({ language: 'pt', partial: true, maxTokens: 192 })
  expect(infer.mock.calls[0][0].pcm[1]).toBeCloseTo(samples[1], 4)
  await read(chunk)
  expect(infer.mock.calls[1][0]).toMatchObject({ partial: false, maxTokens: 384 })
  await local.stop()
  expect(await local.alive(a)).toBe(false)
  expect(await local.url()).not.toBe(a)
})

it('distinguishes silence, failed detection and native failure', async () => {
  const infer = vi.fn(async () => 'Inventado')
  const detect = vi.fn(async (): Promise<false | { start: number; end: number }> => false)
  const local = qwenServer(infer, detect)
  dispose.push(local.kill)
  const read = createTranscriber({ url: local.url })
  expect(await read(chunk)).toEqual([])
  expect(infer).not.toHaveBeenCalled()
  detect.mockRejectedValueOnce(new Error('VAD'))
  await expect(read(chunk)).rejects.toThrow('500')
  expect(infer).not.toHaveBeenCalled()
  detect.mockResolvedValueOnce({ start: 0, end: 32000 })
  infer.mockRejectedValueOnce(new Error('worker'))
  await expect(read(chunk)).rejects.toThrow('500')
})

it('sends a recorded track through the registered backend, preserves its speaker and shares only the committed row', async () => {
  const sent = vi.fn()
  const saved = vi.fn(() => [47])
  const bypass = vi.fn()
  const infer = vi.fn(async (_: Qwen3TranscribeOpts) => 'Podemos vernos el jueves por la tarde.')
  const warn = vi.fn()
  const backend = medicalAsr({ savedNames: () => () => 'Participante', server: () => qwenServer(infer, async () => ({ start: 0, end: 32000 })) })
  core.registerAsrBackend(backend)
  core.hookTranscription({
    modelPath: () => 'local.gguf', send: sent, warn, spoken: () => 'es',
    store: { addSegments: saved, updateMeeting: vi.fn() },
    transcriber: bypass, server: bypass,
  })
  async function* track() { yield empty; yield samples; yield empty }
  expect(await core.transcribeRecorded('ok', { them: track() }, undefined, { language: 'pt' })).toBe(true)
  expect(infer).toHaveBeenCalledWith(expect.objectContaining({ language: 'pt' }), expect.any(AbortSignal))
  expect(bypass).not.toHaveBeenCalled()
  expect(saved).toHaveBeenCalledBefore(sent)
  expect(sent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 47, speaker: 'Participante', track: 'them' }))
  saved.mockImplementationOnce(() => { throw new Error('vault write failed') })
  expect(await core.transcribeRecorded('failed', { them: track() })).toBe(false)
  expect(sent).toHaveBeenCalledTimes(1)
  expect(warn).toHaveBeenCalledWith('transcribe-failed')
  const replace = vi.fn()
  expect(await core.transcribeRecorded('rewrite', { them: track() }, undefined, { save: replace })).toBe(true)
  expect(replace).toHaveBeenCalled()
  expect(sent).toHaveBeenCalledTimes(1)
  const closed = vi.fn()
  async function* first() { try { yield samples } finally { closed() } }
  async function* second(): AsyncGenerator<Float32Array> { throw new Error('decoder') }
  expect(await core.transcribeRecorded('broken', { me: first(), them: second() })).toBe(false)
  expect(closed).toHaveBeenCalledOnce()
})

it('does not retry the same chunk while the native worker is still processing it', async () => {
  const { recoverer } = await import('../../src/main/yogurt/server')
  let finish!: (text: string) => void
  const pending = new Promise<string>(resolve => { finish = resolve })
  const infer = vi.fn(() => pending)
  const server = qwenServer(infer, async () => ({ start: 0, end: samples.length }))
  dispose.push(server.kill)
  await server.url()
  const read = createTranscriber({ url: server.url, timeoutMs: 250, recover: recoverer(server) })
  try {
    await expect(read(chunk)).rejects.toThrow()
    expect(infer).toHaveBeenCalledOnce()
    expect(server.launches).toBe(1)
  } finally { finish('Done') }
})

it('uses the speech interval in the original meeting clock and preserves enough audio for quiet edges', async () => {
  const infer = vi.fn(async (_: Qwen3TranscribeOpts) => 'Un ensayo de prueba.')
  const server = qwenServer(infer, async () => ({ start: 64000, end: 108000 }))
  dispose.push(server.kill)
  const read = createTranscriber({ url: server.url, language: () => 'es' })
  const pcm = new Float32Array(14 * 16000)
  pcm[56000] = 0.5
  pcm[115999] = -0.5
  const result = await read({ ...chunk, samples: pcm })
  expect(result).toMatchObject([{ startMs: 4700, endMs: 7450 }])
  const sent = infer.mock.calls[0][0].pcm
  expect(sent.length).toBe(60000)
  expect(sent[0]).toBeCloseTo(0.5, 4)
  expect(sent.at(-1)).toBeCloseTo(-0.5, 4)
})

it('keeps the resume boundary before an unsuccessful save for the rest of this pass', async () => {
  const write = vi.fn(() => [77]).mockImplementationOnce(() => { throw new Error('storage') })
  const sent = vi.fn()
  const warn = vi.fn()
  const infer = vi.fn(async () => 'Primera parte de una prueba de guardado.')
  core.registerAsrBackend(medicalAsr({ savedNames: () => undefined, server: () => qwenServer(infer, async () => ({ start: 0, end: 32000 })) }))
  core.hookTranscription({ modelPath: () => 'local.gguf', send: sent, warn, spoken: () => 'es',
    store: { addSegments: write, updateMeeting: vi.fn() } })
  async function* two() { yield empty; yield samples; yield empty; yield empty; yield samples; yield empty }
  expect(await core.transcribeRecorded('gap', { them: two() })).toBe(false)
  expect(infer.mock.calls.length).toBeGreaterThanOrEqual(2)
  expect(write).toHaveBeenCalledOnce()
  expect(sent).not.toHaveBeenCalled()
  expect(warn).toHaveBeenCalledOnce()
  expect(await core.transcribeRecorded('gap', { them: two() })).toBe(true)
  expect(sent.mock.calls.length).toBeGreaterThanOrEqual(2)
})
