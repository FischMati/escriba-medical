import { afterEach, expect, it, vi } from 'vitest'
import { createTranscriber } from '../../src/main/yogurt/transcribe'
import { qwenServer } from '../../src/escriba/qwenServer'
import { medicalAsr } from '../../src/escriba/medicalAsr'
import * as core from '../../src/main/asr/recordingBackend'
import type { Qwen3TranscribeOpts, Qwen3TranscriptResult } from '../../src/escriba/bridge'
import type { Span } from '../../src/escriba/spokenLanguages'

const says = (text: string): Qwen3TranscriptResult => ({ text, pieces: [text], logprobs: [0], language: 'es', heard: [], looped: false, elapsedMs: 0, audioMs: 0 })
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
  const infer = vi.fn(async (_: Qwen3TranscribeOpts) => says('Un turno de prueba.'))
  const local = qwenServer(infer, async () => [{ start: 0, end: 32000 }])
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
  const infer = vi.fn(async () => says('Inventado'))
  const detect = vi.fn(async (): Promise<Span[]> => [])
  const local = qwenServer(infer, detect)
  dispose.push(local.kill)
  const read = createTranscriber({ url: local.url })
  expect(await read(chunk)).toEqual([])
  expect(infer).not.toHaveBeenCalled()
  detect.mockRejectedValueOnce(new Error('VAD'))
  await expect(read(chunk)).rejects.toThrow('500')
  expect(infer).not.toHaveBeenCalled()
  detect.mockResolvedValueOnce([{ start: 0, end: 32000 }])
  infer.mockRejectedValueOnce(new Error('worker'))
  await expect(read(chunk)).rejects.toThrow('500')
})

it('sends a recorded track through the registered backend, preserves its speaker and shares only the committed row', async () => {
  const sent = vi.fn()
  const saved = vi.fn(() => [47])
  const bypass = vi.fn()
  const infer = vi.fn(async (_: Qwen3TranscribeOpts) => says('Podemos vernos el jueves por la tarde.'))
  const warn = vi.fn()
  const backend = medicalAsr({ savedNames: () => () => 'Participante', server: () => qwenServer(infer, async () => [{ start: 0, end: 32000 }]) })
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
  let finish!: (result: Qwen3TranscriptResult) => void
  const pending = new Promise<Qwen3TranscriptResult>(resolve => { finish = resolve })
  const infer = vi.fn(() => pending)
  const server = qwenServer(infer, async () => [{ start: 0, end: samples.length }])
  dispose.push(server.kill)
  await server.url()
  const read = createTranscriber({ url: server.url, timeoutMs: 250, recover: recoverer(server) })
  try {
    await expect(read(chunk)).rejects.toThrow()
    expect(infer).toHaveBeenCalledOnce()
    expect(server.launches).toBe(1)
  } finally { finish(says('Done')) }
})

it('uses the speech interval in the original meeting clock and preserves enough audio for quiet edges', async () => {
  const infer = vi.fn(async (_: Qwen3TranscribeOpts) => says('Un ensayo de prueba.'))
  const server = qwenServer(infer, async () => [{ start: 64000, end: 108000 }])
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
  const infer = vi.fn(async () => says('Primera parte de una prueba de guardado.'))
  core.registerAsrBackend(medicalAsr({ savedNames: () => undefined, server: () => qwenServer(infer, async () => [{ start: 0, end: 32000 }]) }))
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

it('retries a transient vault error when removing rows after a failed recognition', async () => {
  const lines: import('../../src/main/store').Segment[] = []
  const remove = vi.fn(() => { lines.length = 0 }).mockImplementationOnce(() => { throw new Error('busy') })
  const infer = vi.fn(async () => says('Segunda parte de una prueba de guardado.')).mockRejectedValueOnce(new Error('inference'))
  core.registerAsrBackend(medicalAsr({ savedNames: () => undefined, server: () => qwenServer(infer, async () => [{ start: 0, end: 32000 }]) }))
  core.hookTranscription({ modelPath: () => 'local.gguf', send: vi.fn(), warn: vi.fn(), spoken: () => 'es',
    store: { addSegments: rows => rows.map(row => {lines.push({...row,id:77});return 77}), updateMeeting: vi.fn(),
      segments: () => lines.slice(), deleteSegments: remove } })
  async function* two() { yield empty; yield samples; yield empty; yield empty; yield samples; yield empty }
  expect(await core.transcribeRecorded('cleanup', { them: two() })).toBe(false)
  expect(remove).toHaveBeenCalledTimes(2)
  expect(remove).toHaveBeenLastCalledWith([77])
  expect(lines).toEqual([])
})

it('keeps Medical contact filters independent of the vocabulary company list', async () => {
  const { companyDomain } = await import('../../src/shared/people')
  const { companyOf } = await import('../../src/main/vocab')
  expect(companyDomain({ email: 'sample@live.com' })).toBe('live.com')
  expect(companyOf('sample@live.com')).toBeNull()
  expect(companyOf('sample@northline.example')).toBe('Northline')
})

it('rejects a malformed byte rate or block alignment before calling Silero', async () => {
  const detect = vi.fn(async () => [{ start: 0, end: 1 }])
  const server = qwenServer(vi.fn(), detect)
  dispose.push(server.kill)
  const url = await server.url()
  for (const offset of [0, 8, 36, 28, 32]) {
    const wav = Buffer.alloc(46)
    wav.write('RIFF'); wav.writeUInt32LE(38,4); wav.write('WAVEfmt ',8); wav.writeUInt32LE(16,16)
    wav.writeUInt16LE(1,20); wav.writeUInt16LE(1,22); wav.writeUInt32LE(16000,24)
    wav.writeUInt32LE(32000,28); wav.writeUInt16LE(2,32); wav.writeUInt16LE(16,34)
    wav.write('data',36); wav.writeUInt32LE(2,40)
    wav[offset] ^= 128
    const body = new FormData()
    body.set('file',new Blob([new Uint8Array(wav)]),'audio.wav')
    expect((await fetch(url + '/inference', { method: 'POST', body })).status).toBe(500)
  }
  expect(detect).not.toHaveBeenCalled()
})

it('persists failed cleanup IDs if both immediate attempts fail', async () => {
  const lines: import('../../src/main/store').Segment[] = []
  const remove = vi.fn(() => { throw new Error('busy') })
  const mark = vi.fn()
  const infer = vi.fn(async () => says('Segunda parte de una prueba de guardado.')).mockRejectedValueOnce(new Error('inference'))
  core.registerAsrBackend(medicalAsr({ savedNames: () => undefined, server: () => qwenServer(infer, async () => [{ start: 0, end: 32000 }]) }))
  const store = { addSegments: (rows: Omit<import('../../src/main/store').Segment,'id'>[]) => rows.map(row => {lines.push({...row,id:77});return 77}), updateMeeting: vi.fn(),
    segments: () => lines.slice(), deleteSegments: remove, deferAsrCleanup: mark }
  core.hookTranscription({ modelPath: () => 'local.gguf', send: vi.fn(), warn: vi.fn(), spoken: () => 'es', store })
  async function* two() { yield empty; yield samples; yield empty; yield empty; yield samples; yield empty }
  expect(await core.transcribeRecorded('cleanup-again', { them: two() })).toBe(false)
  expect(remove).toHaveBeenCalledTimes(2)
  expect(mark).toHaveBeenCalledExactlyOnceWith([77])
})
it('does not ask for another native inference after losing an active connection', async () => {
  const { recoverer } = await import('../../src/main/yogurt/server')
  let finish!: (result: Qwen3TranscriptResult) => void
  const infer = vi.fn(() => new Promise<Qwen3TranscriptResult>(resolve=>{finish=resolve}))
  const server = qwenServer(infer,async()=>[{start:0,end:32000}])
  dispose.push(server.kill)
  const used=await server.url()
  const read=createTranscriber({url:server.url,language:()=> 'es'})
  const first=read(chunk)
  try {
    await vi.waitFor(()=>expect(infer).toHaveBeenCalledOnce())
    expect(await recoverer(server)('gone',used)).toBe(false)
  } finally { finish?.(says('A test sentence.')); await first }
})

it.each(['Control anual.', 'Se mantiene afebril.', 'Se observaron lesiones.', 'Lucas.', 'Ayer hablé con Lucía.'])(
  'keeps the actual words when the title and custom vocabulary overlap with %s',
  async text => {
    const { openStore } = await import('../../src/escriba/medicalStore')
    const { setJargon, meetingWords } = await import('../../src/main/vocab')
    const store = openStore(':memory:')
    const words = ['síndrome febril', 'sesiones semanales']
    setJargon(() => words)
    try {
      const meeting = store.createMeeting({
        title: 'Control anual', titleSource: 'user', startedAt: 1, endedAt: 4001, state: 'stopped',
        attendees: [{ name: 'Lucas', email: null }], app: null, eventId: null,
      })
      const infer = vi.fn(async (_: Qwen3TranscribeOpts) => says(text))
      const send = vi.fn()
      core.registerAsrBackend(medicalAsr({ savedNames: () => undefined,
        server: () => qwenServer(infer, async () => [{ start: 0, end: 32000 }]) }))
      core.hookTranscription({ modelPath: () => 'local.gguf', send, warn: vi.fn(), spoken: () => 'es', store })
      async function* track() { yield empty; yield samples; yield empty }
      expect(await core.transcribeRecorded(meeting.id, { them: track() })).toBe(true)
      expect(infer.mock.calls[0][0].prompt).toBeUndefined()
      expect(meetingWords(store.meeting(meeting.id)!).names).toContain('Lucas')
      expect(store.segments(meeting.id).map(row => row.text)).toEqual([text])
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ text }))
      expect(meetingWords(store.meeting(meeting.id)!)).toMatchObject({ title: 'Control anual', jargon: words })
    } finally {
      setJargon(() => [])
      store.close()
    }
  })

it('respells a name only when it sounds the same', async () => {
  const { respell } = await import('../../src/escriba/speechVocabulary')
  const words = { title: '', names: ['María González', 'Marco Paz', 'Daniela Hernández', 'Martina Luz'], companies: ['Clinica'] }
  for (const text of ['Vi a Martín a la salida.', 'Ayer hablé con Mario.', 'Marca el horario.', 'Yesterday I talked to Daniel.', 'Ontem falei com o Daniel.', 'Fue a la clínica.']) {
    expect(respell(text, words)).toBe(text)
  }
  expect(respell('Vino Maria Gonzales con Hernandes.', words)).toBe('Vino María González con Hernández.')
})
