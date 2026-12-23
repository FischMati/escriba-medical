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
import type { Qwen3TranscribeOpts } from '../../src/escriba/bridge'

const dispose: Array<() => void> = []
afterEach(() => { for (const fn of dispose.splice(0)) fn() })
const paths = () => ({ model: '/models/primary', mmproj: '/models/proj' })
const ready = { model: '/models/large', lid: '/models/base', smaller: ['/models/base'], full: true }
const slice = (track: 'me' | 'them', seconds = 1) => ({
  track, startMs: 500, samples: new Float32Array(seconds * 16000).fill(.1), clearMs: seconds * 900,
})
const result = { text: 'No puedo.', pieces: ['No', ' puedo', '.'], logprobs: [-.9, -.9, -.9], elapsedMs: 15, audioMs: 1000 }

function connected() {
  const infer = vi.fn(async (_: Qwen3TranscribeOpts) => result)
  const server = qwenServer(infer, async wav => ({ start: 0, end: (wav.length - 44) / 2 }))
  dispose.push(server.kill)
  const speech = medicalSpeech({ qwen3Paths: paths, backup: () => ready, wantWhisper() {} }, { server: () => server })
  const primary = speech.server(speech.routes.parakeet()!.model)
  const reply = vi.fn(async () => Response.json({
    segments: [{ start: 0, end: 1, text: 'La segunda lectura.', avg_logprob: -.1, no_speech_prob: .01 }],
  }))
  let language: string | undefined = 'es'
  const read = createTranscriber({
    url: async () => 'http://127.0.0.1:1', parakeet: { url: primary.url }, language: () => language,
    prompt: () => 'With Lucas.',
    fetchFn: async (url, init) => {
      expect((init!.body as FormData).has('prompt')).toBe(false)
      if (String(url).startsWith('http://127.0.0.1:1/')) return reply()
      return fetch(url, init)
    },
  })
  return { read, infer, reply, set: (lang: string) => { language = lang } }
}

it('retains real UTF-8 pieces and scores, rejecting missing or invalid metadata', () => {
  const tokens = qwenTokens({ ...result, text: 'Sí voy', pieces: ['Sí', ' ', 'voy'] }, 0, 1)
  expect(tokens.map(t => t.text).join('')).toBe('Sí voy')
  expect(tokens.map(t => t.logprob)).toEqual(result.logprobs)
  for (const logprobs of [undefined, [0], [0, NaN, 0], [0, .1, 0]]) {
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
  const seen: Backup[] = []
  backup.onReady(() => seen.push(backup.current()!))
  const { routes } = medicalSpeech({ qwen3Paths: paths, backup: backup.current, wantWhisper: backup.start }, { server: vi.fn() })
  backup.start()
  await backup.idle()
  expect(routes.modelPath()).toBe(paths().model)
  expect(routes.parakeet()).toBeUndefined()
  routes.wantWhisper()
  routes.wantWhisper()
  await backup.idle()
  expect(download).toHaveBeenCalledTimes(4)
  expect(seen.map(m => m.full)).toEqual([false, true])
  expect(routes.modelPath()).toBe(seen[1].model)
  expect(routes.parakeet()).toEqual({ model: paths().model, lid: seen[0].model })
  expect(routes.smallerModels()).toEqual([seen[0].model])
})

it('hands slow CPU readings to Yogurt and forgets timings between meetings', () => {
  const server = qwenServer(async () => '', undefined, () => true)
  server.timed(16000, 2000)
  expect(server.tooSlow).toBe(false)
  server.timed(16000, 1500)
  expect(server.tooSlow).toBe(true)
  expect(server.cpuRtf).toBe(1.75)
  server.resetBudget()
  expect(server.tooSlow).toBe(false)
})
