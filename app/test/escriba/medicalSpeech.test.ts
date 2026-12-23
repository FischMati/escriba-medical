import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import bundled from '../../../catalog/catalog.json'
import licenses from '../../../catalog/licenses.json'
import { loadCatalog } from '../../src/main/catalog'
import { fakeDownloadDeps } from '../../src/main/fake'
import { medicalSpeech } from '../../src/escriba/medicalSpeech'
import { createTranscriber } from '../../src/escriba/medicalReader'
import { qwenServer, qwenTokens } from '../../src/escriba/qwenServer'
import { whisperBackup, type Backup } from '../../src/escriba/whisperBackup'
import { createWhisperServer, recoverer } from '../../src/main/yogurt/server'
import type { Qwen3TranscribeOpts, Qwen3TranscriptResult } from '../../src/escriba/bridge'

const dispose: Array<() => void> = []
afterEach(() => { for (const fn of dispose.splice(0)) fn() })
const paths = () => ({ model: '/models/primary', mmproj: '/models/proj' })
const ready = { model: '/models/large', smaller: ['/models/base'] }
const slice = (track: 'me' | 'them', seconds = 1) => ({
  track, startMs: 500, samples: new Float32Array(seconds * 16000).fill(.1), clearMs: seconds * 900,
})
const result = { text: 'No puedo.', pieces: ['No', ' puedo', '.'], logprobs: [-.9, -.9, -.9], language: 'es', heard: [], looped: false, elapsedMs: 15, audioMs: 1000 }

function connected(o: { speech?: Array<{ start: number; end: number }>; url?: () => Promise<string> } = {}) {
  const infer = vi.fn(async (_: Qwen3TranscribeOpts): Promise<Qwen3TranscriptResult> => result)
  const server = qwenServer(infer, async wav => o.speech ?? [{ start: 0, end: (wav.length - 44) / 2 }])
  dispose.push(server.kill)
  const speech = medicalSpeech({ qwen3Paths: paths, backup: () => ready, wantWhisper() {} }, { server: () => server })
  const primary = speech.server(speech.routes.parakeet()!.model)
  const reply = vi.fn(async () => Response.json({
    segments: [{ start: 0, end: 1, text: 'La segunda lectura.', avg_logprob: -.1, no_speech_prob: .01 }],
  }))
  let language: string | undefined = 'es'
  const onLanguage = vi.fn(), recover = vi.fn(async () => false)
  const read = createTranscriber({
    url: o.url ?? (async () => 'http://127.0.0.1:1'), recover, parakeet: { url: primary.url }, language: () => language,
    prompt: () => 'With Lucas.', onLanguage,
    fetchFn: async (url, init) => {
      expect((init!.body as FormData).has('prompt')).toBe(false)
      if (String(url).startsWith('http://127.0.0.1:1/')) return reply()
      return fetch(url, init)
    },
  })
  const says = (text: string, logprob: number) => {
    const pieces = text.split(/(?=[ .,?])/)
    infer.mockResolvedValue({ ...result, text, pieces, logprobs: pieces.map(() => logprob) })
  }
  const whisperWrites = (...lines: string[]) => reply.mockImplementation(async () => Response.json({
    segments: lines.map((text, i) => ({ start: i, end: i + 1, text: ' ' + text, avg_logprob: -.1, no_speech_prob: .01 })),
  }))
  return { read, infer, says, reply, whisperWrites, recover, onLanguage, set: (lang?: string) => { language = lang } }
}

it('retains real UTF-8 pieces and scores, rejecting missing or invalid metadata', () => {
  const tokens = qwenTokens({ ...result, text: 'Sí voy', pieces: ['Sí', ' ', 'voy'] }, 0, 1)
  expect(tokens.map(t => t.text).join('')).toBe('Sí voy')
  expect(tokens.map(t => t.logprob)).toEqual(result.logprobs)
  for (const logprobs of [[], [0], [0, NaN, 0], [0, .1, 0]]) {
    expect(() => qwenTokens({ ...result, logprobs }, 0, 1)).toThrow()
  }
})

it('checks a short uncertain final only on the remote track and respects changes in language', async () => {
  const { read, infer, reply, set } = connected()
  expect((await read(slice('me')))[0]).toEqual({ track: 'me', startMs: 500, endMs: 1500, text: 'No puedo.' })
  expect((await read(slice('them'), { partial: true }))[0].text).toBe('No puedo.')
  expect(reply).not.toHaveBeenCalled()
  set('pt')
  expect((await read(slice('them')))[0].text).toBe('La segunda lectura.')
  expect(infer.mock.calls.map(([c]) => c.language)).toEqual(['es', 'es', 'pt'])
  expect(reply).toHaveBeenCalledOnce()
})

it.each(['me', 'them'] as const)('checks low confidence and sparse long speech on %s', async track => {
  const { read, infer, reply } = connected()
  await read(slice(track, 6))
  infer.mockResolvedValueOnce({ ...result, logprobs: [-.01, -.01, -.01] })
  await read(slice(track, 6))
  expect(reply).toHaveBeenCalledTimes(2)
})

it('retains an uncertain short reading when the second engine fails', async () => {
  const { read, reply } = connected()
  reply.mockResolvedValueOnce(new Response(null, { status: 503 }))
  expect((await read(slice('them')))[0].text).toBe('No puedo.')
})

it.each([
  ['answers with an error', () => new Response(null, { status: 503 })],
  ['repeats itself', () => Response.json({ segments: [{ start: 0, end: 6, text: ' sí sí sí sí sí sí sí sí sí', avg_logprob: -.1 }] })],
  ['closes the connection', () => { throw new TypeError('fetch failed') }],
  ['hangs', () => { throw new DOMException('late', 'TimeoutError') }],
])('keeps what Qwen wrote when Whisper %s', async (why, answer) => {
  const { read, reply, recover } = connected()
  reply.mockImplementation(async () => answer())
  for (const track of ['me', 'them'] as const) {
    expect((await read(slice(track, 6))).map(l => l.text)).toEqual(['No puedo.'])
  }
  expect(reply).toHaveBeenCalledTimes(2)
  expect(recover.mock.calls).toEqual(why === 'hangs' ? [['timeout', 'http://127.0.0.1:1'], ['timeout', 'http://127.0.0.1:1']] : [])
})

it('keeps what Qwen wrote, without pausing the meeting, when Whisper does not start', async () => {
  const whisper = createWhisperServer({ binary: '/usr/bin/false', model: '/models/large', backoffMs: [0, 0, 0] })
  dispose.push(whisper.kill)
  const { read, reply, recover } = connected({ url: () => whisper.url() })
  for (let i = 0; i < 4; i++) for (const track of ['me', 'them'] as const) {
    expect((await read(slice(track, 6))).map(l => l.text)).toEqual(['No puedo.'])
  }
  expect(reply).not.toHaveBeenCalled()
  expect(recover).not.toHaveBeenCalled()
})

it.each([
  'Subtítulos realizados por la comunidad de Amara.org', '¡Gracias por ver el video!',
])('a line Whisper learned from subtitles never replaces what someone said, nor keeps a short noise: %s', async line => {
  const { read, says, whisperWrites } = connected()
  says('Le subimos la dosis a veinte.', -.6)
  whisperWrites(line)
  expect((await read(slice('me', 6))).map(l => l.text)).toEqual(['Le subimos la dosis a veinte.'])
  says('Ajá.', -.6)
  whisperWrites('Gracias.')
  expect((await read({ ...slice('them'), clearMs: 200 })).map(l => l.text)).toEqual([])
})

it('where Whisper hears nothing, a doubtful short reply stays and a doubtful long reading goes', async () => {
  const { read, says, whisperWrites } = connected()
  says('Ajá.', -.6)
  whisperWrites()
  expect((await read(slice('them'))).map(l => l.text)).toEqual(['Ajá.'])
  expect(await read(slice('them', 6))).toEqual([])
})

it('a Whisper that can not start again does not pause the meeting Qwen is reading', async () => {
  vi.stubEnv('ESCRIBA_WORKERS_DIR', '/missing')
  dispose.push(() => vi.unstubAllEnvs())
  const whisper = medicalSpeech({ qwen3Paths: paths, backup: () => ready, wantWhisper() {} }, { server: vi.fn() }).server(ready.model)
  await expect(whisper.url()).rejects.toThrow()
  const gaveUp = vi.fn()
  expect(await recoverer(whisper, { gaveUp })('timeout', 'http://127.0.0.1:1')).toBe(true)
  expect(gaveUp).not.toHaveBeenCalled()
})

it.each(['me', 'them'] as const)('what Qwen read at once on %s is one line, with its stock phrases and however faint', async track => {
  const { read, says } = connected()
  const said = 'Gracias. Nos vemos el jueves a la misma hora. ¿Te sirve?'
  says(said, -.02)
  expect(await read({ ...slice(track, 6), clearMs: 100 })).toEqual([{ track, startMs: 500, endMs: 6500, text: said }])
})

it('does not ask Whisper about a chunk without speech', async () => {
  const { read, infer, reply } = connected({ speech: [] })
  expect(await read(slice('them', 6))).toEqual([])
  expect(infer).not.toHaveBeenCalled()
  expect(reply).not.toHaveBeenCalled()
})

it('asks Whisper to read what Qwen cut short for repeating itself, however sure it was', async () => {
  const { read, infer } = connected()
  infer.mockResolvedValue({ ...result, pieces: Array(12).fill('no'), text: 'no'.repeat(12), logprobs: Array(12).fill(-.01), looped: true })
  expect((await read(slice('me', 6)))[0].text).toBe('La segunda lectura.')
})

it('keeps each language of a doubtful chunk with two, which Whisper would write in one', async () => {
  const { read, infer, reply } = connected({ speech: [{ start: 0, end: 80_000 }, { start: 96_000, end: 176_000 }] })
  const said = { es: 'No puedo ir hoy porque tengo que quedarme en casa.', en: 'I can not go today because I have to stay home.' }
  let sure = 0
  infer.mockImplementation(async ({ pcm, language, maxTokens }) => {
    const heard = [{ language: pcm[0] < .15 ? 'es' : 'en', probability: .99 }]
    if (maxTokens === 0) return { ...result, text: '', pieces: [], logprobs: [], heard }
    const text = said[language as 'es' | 'en'], pieces = text.split(/(?= )/)
    return { ...result, text, pieces, logprobs: pieces.map(() => language === heard[0].language ? sure : sure * 2), language, heard }
  })
  const chunk = slice('them', 11)
  chunk.samples.fill(.2, 88_000)
  for (sure of [-.05, -.9]) expect((await read(chunk)).map(l => l.text)).toEqual([said.es, said.en])
  expect(reply).not.toHaveBeenCalled()
})

it('without a language picked, Qwen reads from the first words and says in which language', async () => {
  const { read, infer, reply, onLanguage, set } = connected()
  set(undefined)
  infer.mockResolvedValue({ ...result, text: 'Hello.', pieces: ['Hello', '.'], logprobs: [-.05, -.05], language: 'en', heard: [{ language: 'en', probability: .99 }] })
  for (const track of ['me', 'them'] as const) expect((await read(slice(track, 1)))[0].text).toBe('Hello.')
  expect(reply).not.toHaveBeenCalled()
  expect(infer.mock.calls.every(([call]) => call.language !== 'es')).toBe(true)
  expect(onLanguage.mock.calls).toEqual([['me', 'english', 6, true], ['them', 'english', 6, true]])
})

it('rejects weak Whisper words on silence and recovers when Qwen fails twice, per track', async () => {
  const { read, infer, reply } = connected()
  reply.mockResolvedValueOnce(Response.json({ segments: [{ text: ' Invento.', start: 0, end: 1, no_speech_prob: .91, avg_logprob: -2 }] }))
  expect(await read(slice('them'))).toEqual([])
  infer.mockRejectedValueOnce(Error('offline')).mockRejectedValueOnce(Error('offline'))
  for (let i = 0; i < 3; i++) expect((await read(slice('me')))[0].text).toBe('La segunda lectura.')
  expect(infer).toHaveBeenCalledTimes(3)
  await read(slice('them', 2))
  expect(infer).toHaveBeenCalledTimes(4)
})

it('uses Qwen alone offline, then activates verified backups, without switching the active server', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'medical-backup-'))
  dispose.push(() => rmSync(dir, { recursive: true, force: true }))
  const deps = fakeDownloadDeps({ stepMs: 1 })
  const download = vi.spyOn(deps, 'download').mockRejectedValueOnce(Error('offline')).mockRejectedValueOnce(Error('offline'))
  const backup = whisperBackup(dir, loadCatalog({ bundled, licenses }), deps, 'FAKE')
  const seen: Array<Backup | undefined> = []
  backup.onReady(() => seen.push(backup.current()))
  const { routes } = medicalSpeech({ qwen3Paths: paths, backup: backup.current, wantWhisper: backup.start }, { server: vi.fn() })
  backup.start()
  await backup.idle()
  expect(routes.modelPath()).toBe(paths().model)
  expect(routes.parakeet()).toBeUndefined()
  routes.wantWhisper()
  routes.wantWhisper()
  await backup.idle()
  expect(download).toHaveBeenCalledTimes(4)
  // The small Whisper reads worse than Qwen: alone, it backs nothing.
  expect(seen).toEqual([undefined, { model: expect.stringContaining('turbo'), smaller: [expect.stringContaining('base')] }])
  expect(routes.modelPath()).toBe(seen[1]!.model)
  expect(routes.parakeet()).toEqual({ model: paths().model, lid: paths().model })
  expect(routes.smallerModels()).toEqual(seen[1]!.smaller)
})

it('hands slow CPU readings to Yogurt and forgets timings between meetings', () => {
  const server = qwenServer(async () => result, undefined, () => true)
  server.timed(16000, 2000)
  expect(server.tooSlow).toBe(false)
  server.timed(16000, 1500)
  expect(server.tooSlow).toBe(true)
  expect(server.cpuRtf).toBe(1.75)
  server.resetBudget()
  expect(server.tooSlow).toBe(false)
})
