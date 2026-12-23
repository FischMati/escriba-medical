import { describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pickAsr, validateCatalog, type Hardware } from '@yogurt/picker'
import bundledCatalog from '../../../catalog/catalog.json'
import licenses from '../../../catalog/licenses.json'
import { loadCatalog } from '../../src/main/catalog'
import { fakeDownloadDeps } from '../../src/main/fake'
import { createPipeline } from '../../src/main/yogurt/pipeline'
import { loadAec3 } from '../../src/main/yogurt/aec3'
import { createCleanMic } from '../../src/main/yogurt/cleanMic'
import { respell } from '../../src/main/vocab'
import { createTranscriber } from '../../src/main/yogurt/transcribe'
import { qwenServer } from '../../src/escriba/qwenServer'
import { loadEscribaBridge } from '../../src/escriba/bridge'
import {
  createQwen3Asr,
  type Qwen3Bridge,
} from '../../src/escriba/qwen3Asr'
import {
  createEscribaSetup,
  escribaCatalog,
  QWEN3_ASR_MODEL,
  QWEN3_MMPROJ_MODEL,
} from '../../src/escriba/qwen3Setup'

const MAC_16GB: Hardware = {
  os: 'darwin',
  arch: 'arm64',
  cpuModel: 'Apple M3',
  totalRamGB: 16,
  freeDiskGB: 120,
  gpu: { kind: 'unified', name: 'Apple M3', vramGB: 12 },
}

const WIN_16GB_CPU: Hardware = {
  os: 'win32',
  arch: 'x64',
  cpuModel: 'Intel Core i7',
  totalRamGB: 16,
  freeDiskGB: 120,
  gpu: { kind: 'none', name: '', vramGB: 0 },
  cores: 8,
}

describe('escribaCatalog y createEscribaSetup', () => {
  it('reemplaza Whisper/Parakeet/Voices por Qwen3-ASR + mmproj manteniendo validez de schema', () => {
    const base = loadCatalog({ bundled: bundledCatalog, licenses })
    const adapted = escribaCatalog(base)
    const validated = validateCatalog(adapted, licenses)
    expect(validated.ok).toBe(true)
    expect(adapted.parakeet).toBeUndefined()
    expect(adapted.voices).toBeUndefined()
    expect(adapted.asr.map((a) => a.id)).toEqual([QWEN3_ASR_MODEL.id, QWEN3_MMPROJ_MODEL.id])
    expect(pickAsr(MAC_16GB, adapted).model.id).toBe(QWEN3_ASR_MODEL.id)
    expect(pickAsr(WIN_16GB_CPU, adapted).model.id).toBe(QWEN3_ASR_MODEL.id)
    expect(pickAsr(WIN_16GB_CPU, adapted).fallback).toBeUndefined()
  })

  it('descarga ambos archivos Qwen3-ASR (Q8_0 + mmproj) sin speedCheck en Windows', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'escriba-setup-test-'))
    try {
      const base = loadCatalog({ bundled: bundledCatalog, licenses })
      const setup = createEscribaSetup({
        modelsDir: dir,
        getHardware: async () => WIN_16GB_CPU,
        getCatalog: async () => base,
        download: fakeDownloadDeps({ stepMs: 1, notesMs: 1 }),
        sha256Override: 'FAKE',
      })
      const phases: string[] = []
      setup.onState((s) => phases.push(s.phase))
      await setup.start()
      expect(setup.state.phase).toBe('ready')
      expect(phases).toContain('downloading')
      expect(phases.at(-1)).toBe('ready')
      const paths = setup.qwen3Paths()
      expect(paths?.model).toMatch(/Qwen3-ASR-1\.7B\.Q8_0\.gguf$/)
      expect(paths?.mmproj).toMatch(/Qwen3-ASR-1\.7B\.mmproj-Q8_0\.gguf$/)
      expect(setup.installed()?.parakeet).toBeUndefined()
      expect(setup.installed()?.asrAfterMeeting).toBeUndefined()
      await setup.idle()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('createQwen3Asr adapter', () => {
  it('deja a Yogurt filtrar eco del contexto, etiquetas y créditos', async () => {
    const prompt = 'With Farid and Matías. We talk about Clonazepam, Recoleta.'
    const says = (text: string) => ({ text, elapsedMs: 0, audioMs: 0 })
    const infer = vi.fn(async () => says(prompt))
    const server = qwenServer(infer, async () => [{ start: 0, end: 32000 }])
    const read = createTranscriber({ url: server.url, prompt: () => prompt, language: () => 'es' })
    const chunk = { track: 'me' as const, startMs: 0, samples: new Float32Array(32_000), clearMs: 800 }
    try {
      expect(await read(chunk)).toEqual([])
      infer.mockResolvedValueOnce(says('Farid: Hola, ¿cómo estás?'))
      expect((await read(chunk))[0].text).toBe('Hola, ¿cómo estás?')
      infer.mockResolvedValueOnce(says('Subtítulos realizados por la comunidad de Amara.org'))
      expect(await read(chunk)).toEqual([])
      infer.mockResolvedValue(says('Gracias'))
      expect(await read({ ...chunk, clearMs: 80 })).toEqual([])
      expect((await read(chunk))[0].text).toBe('Gracias')
      expect(infer).toHaveBeenCalledWith(expect.objectContaining({ prompt, language: 'es' }), expect.any(AbortSignal))
    } finally { server.kill() }
  })

  it('carga perezosamente con beforeLoad, serializa load, reporta idioma y descarga al terminar', async () => {
    let loaded = false
    let unblock!: () => void
    const loading = new Promise<void>(resolve => { unblock = resolve })
    const beforeLoad = vi.fn(async () => {})
    const detect = vi.fn(async () => [{ start: 0, end: 32000 }])
    const qwen3AsrLoad = vi.fn(async () => {
      await loading
      loaded = true
      return { model: 'Qwen3-ASR-1.7B.Q8_0.gguf', nCtx: 4096, info: 'metal', sandboxed: true, pid: 1234 }
    })
    const qwen3AsrTranscribe = vi.fn(async (opts) => ({
      text: opts.partial ? 'Hola doctor' : 'Hola doctor, me sentí mejor esta semana.',
      elapsedMs: 120,
      audioMs: Math.round(opts.pcm.length / 16),
    }))
    const qwen3AsrUnload = vi.fn(async () => {
      const was = loaded
      loaded = false
      return was
    })

    const fakeBridge: Qwen3Bridge = {
      bridgeInfo: () => ({ version: '0.1.0', sandboxExpected: true, sandboxUnavailable: null }),
      qwen3Hint: vi.fn(),
      qwen3AsrLoad,
      qwen3AsrTranscribe,
      qwen3AsrUnload,
      qwen3AsrStatus: () => ({ loaded, sandboxed: loaded ? true : null, pid: loaded ? 1234 : null, model: loaded ? 'Qwen3' : null }),
    }

    const asr = createQwen3Asr({
      paths: () => ({ model: '/tmp/qwen3.gguf', mmproj: '/tmp/mmproj.gguf' }),
      beforeLoad,
      detect,
      bridge: fakeBridge,
      workerPath: () => '/tmp/escriba-llm-worker',
    })

    const heard = vi.fn()
    const server = asr.server()
    const read = createTranscriber({ url: server.url, language: () => 'es', onLanguage: (_, ...args) => heard(...args) })
    const samples = new Float32Array(16_000 * 2)
    // Dos pistas concurrentes (`me` y `them`): deben compartir una única carga del worker.
    const pair = Promise.all([
      read({ track: 'me', startMs: 1000, samples, clearMs: 800 }),
      read({ track: 'them', startMs: 1200, samples, clearMs: 800 }),
    ])

    await vi.waitFor(() => expect(detect).toHaveBeenCalledTimes(2))
    unblock()
    const [meLines, themLines] = await pair
    server.kill()
    expect(beforeLoad).toHaveBeenCalledTimes(1)
    expect(qwen3AsrLoad).toHaveBeenCalledTimes(1)
    expect(meLines).toEqual([{ track: 'me', startMs: 1000, endMs: 3000, text: 'Hola doctor, me sentí mejor esta semana.' }])
    expect(themLines[0].track).toBe('them')
    expect(heard).toHaveBeenCalledWith('spanish', expect.any(Number), true)

    // No descarga mientras está ocupado; sí descarga cuando está idle.
    expect(await asr.unloadIfIdle(() => true)).toBe(false)
    expect(asr.status().loaded).toBe(true)
    expect(await asr.unloadIfIdle(() => false)).toBe(true)
    expect(qwen3AsrUnload).toHaveBeenCalledTimes(1)
    expect(asr.status().loaded).toBe(false)
  })
})

describe('escriba-bridge.node nativo (napi-rs)', () => {
  it('carga el addon nativo compilado y expone bridgeInfo + qwen3Hint', () => {
    const bridge = loadEscribaBridge()
    const info = bridge.bridgeInfo()
    expect(info.version).toBe('0.1.0')
    expect(typeof info.sandboxExpected).toBe('boolean')
    expect(bridge.qwen3Hint('Clonazepam, Recoleta', ['Farid', 'Matías'])).toBe('Clonazepam, Recoleta, Farid, Matías')
    expect(bridge.qwen3AsrStatus().loaded).toBe(false)
  })

  const liveModelsDir = process.env.ESCRIBA_LIVE_QWEN3_MODELS
  const hasLiveModels = !!liveModelsDir
    && existsSync(join(liveModelsDir, 'Qwen3-ASR-1.7B.Q8_0.gguf'))
    && existsSync(join(liveModelsDir, 'Qwen3-ASR-1.7B.mmproj-Q8_0.gguf'))

  it.skipIf(!hasLiveModels || process.platform !== 'darwin')(
    'corre pipeline completo dual-track (AEC3 + EchoDetector + cleanMic + respell + Qwen3-ASR en sandbox) y descarga worker al terminar',
    async () => {
      await loadAec3()
      const dir = mkdtempSync(join(tmpdir(), 'escriba-pipeline-live-'))
      const synth = (text: string, base: string): Float32Array => {
        const aiff = join(dir, `${base}.aiff`)
        const wav = join(dir, `${base}.wav`)
        execFileSync('say', ['-v', 'Paulina', '-o', aiff, text])
        execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEF32@16000', '-c', '1', aiff, wav])
        const buf = readFileSync(wav)
        let off = 12
        while (off + 8 <= buf.length) {
          const id = buf.toString('ascii', off, off + 4)
          const sz = buf.readUInt32LE(off + 4)
          if (id === 'data') {
            const slice = buf.subarray(off + 8, off + 8 + sz)
            const out = new Float32Array(slice.byteLength / 4)
            for (let i = 0; i < out.length; i++) out[i] = slice.readFloatLE(i * 4)
            return out
          }
          off += 8 + sz + (sz & 1)
        }
        throw new Error('WAV sin bloque data')
      }

      const asr = createQwen3Asr({
        paths: () => ({
          model: join(liveModelsDir!, 'Qwen3-ASR-1.7B.Q8_0.gguf'),
          mmproj: join(liveModelsDir!, 'Qwen3-ASR-1.7B.mmproj-Q8_0.gguf'),
        }),
      })
      const server = asr.server()

      try {
        const saved: Array<{ track: string; speaker: string | null; text: string }> = []
        const cleanMic = createCleanMic(dir)
        const pipe = createPipeline({
          meetingId: 'live-p1',
          transcribe: createTranscriber({ url: server.url, language: () => 'es', prompt: () => 'With Farid and Matías. We talk about Clonazepam.' }),
          save: (segs) => saved.push(...segs.map((s) => ({ track: s.track, speaker: s.speaker, text: s.text }))),
          emit: () => {},
          holdMs: 300,
          nameOf: () => 'Farid',
          respell: (t) => respell(t, { title: '', names: ['Farid', 'Matías'], companies: [], jargon: ['Clonazepam'] }),
          cleanMic: (ms, x) => cleanMic.push(ms, x),
        })

        const meAudio = synth('Hola Farid, esta semana bajé la dosis de clonazepam.', 'me')
        const themAudio = synth('Perfecto Matías, nos vemos el martes próximo.', 'them')
        const silence = new Float32Array(16_000 * 1.5)

        // Feed in 100 ms frames just like `yogurt-audio` capture does:
        const pushFrames = (track: 'me' | 'them', startMs: number, pcm: Float32Array) => {
          const step = 1600
          for (let i = 0; i < pcm.length; i += step) {
            pipe.push(track, startMs + Math.round(i / 16), pcm.subarray(i, Math.min(i + step, pcm.length)))
          }
        }
        // Track `me` talks at 0s, silence, then `them` talks at 6s, silence.
        pushFrames('me', 0, meAudio)
        pushFrames('me', Math.round(meAudio.length / 16), silence)
        pushFrames('them', 6000, themAudio)
        pushFrames('them', 6000 + Math.round(themAudio.length / 16), silence)

        await pipe.finish()
        cleanMic.finish({ echo: pipe.echoPresent(), ...pipe.span(), failed: false })

        expect(asr.status().loaded).toBe(true)
        expect(asr.status().sandboxed).toBe(true)
        const pid = asr.status().pid

        const meText = saved.filter((s) => s.track === 'me').map((s) => s.text).join(' ')
        const themSegs = saved.filter((s) => s.track === 'them')
        const themText = themSegs.map((s) => s.text).join(' ')

        expect(meText.toLowerCase()).toContain('clonazepam')
        expect(themText.toLowerCase()).toContain('martes')
        expect(themSegs[0]?.speaker).toBe('Farid')

        expect(await asr.unloadIfIdle(() => false)).toBe(true)
        expect(asr.status().loaded).toBe(false)
        if (pid) {
          let alive = true
          try { process.kill(pid, 0) } catch { alive = false }
          expect(alive).toBe(false)
        }
      } finally {
        server.kill()
        await asr.unload()
        rmSync(dir, { recursive: true, force: true })
      }
    },
    60_000,
  )
})

it('cancels during load without passing audio to Qwen, then releases the idle worker', async () => {
  let finishLoad!: () => void
  const loading = new Promise<void>(resolve => { finishLoad = resolve })
  const bridge: Qwen3Bridge = {
    bridgeInfo: vi.fn(), qwen3Hint: vi.fn(), qwen3AsrStatus: () => ({ loaded: true }),
    qwen3AsrLoad: vi.fn(async () => { await loading; return { model: 'local', nCtx: 4096, info: 'cpu', sandboxed: true, pid: 1 } }),
    qwen3AsrTranscribe: vi.fn(), qwen3AsrUnload: vi.fn(async () => true),
  }
  let endpointSignal: AbortSignal | undefined
  const asr = createQwen3Asr({ paths: () => ({ model: 'local', mmproj: 'local' }), bridge,
    workerPath: () => 'test-worker', detect: async (_, signal) => {
      endpointSignal = signal
      return [{ start: 0, end: 16000 }]
    } })
  const server = asr.server()
  const signal = new AbortController()
  const read = createTranscriber({ url: server.url, language: () => 'es', signal: signal.signal })
  try {
    const reading = read({ track: 'me', startMs: 0, samples: new Float32Array(16000) })
    await vi.waitFor(() => expect(bridge.qwen3AsrLoad).toHaveBeenCalledOnce())
    signal.abort()
    await expect(reading).rejects.toThrow()
    expect(await asr.unloadIfIdle(() => false)).toBe(false)
    await vi.waitFor(() => expect(endpointSignal?.aborted).toBe(true))
    finishLoad()
    await vi.waitFor(() => expect(bridge.qwen3AsrUnload).toHaveBeenCalledOnce())
    expect(bridge.qwen3AsrTranscribe).not.toHaveBeenCalled()
  } finally { server.kill(); finishLoad() }
})

it('does not resurrect the worker when the vault closes before the model starts loading', async () => {
  let unblock!: () => void
  const waiting = new Promise<void>(resolve => { unblock = resolve })
  const beforeLoad = vi.fn(() => waiting)
  const bridge: Qwen3Bridge = {
    bridgeInfo: vi.fn(), qwen3Hint: vi.fn(), qwen3AsrStatus: () => ({ loaded: false }),
    qwen3AsrLoad: vi.fn(), qwen3AsrTranscribe: vi.fn(), qwen3AsrUnload: vi.fn(async () => true),
  }
  let model = 'first'
  const asr = createQwen3Asr({ paths: () => ({ model, mmproj: 'local' }), beforeLoad, bridge,
    workerPath: () => 'test-worker', detect: async () => [{ start: 0, end: 16000 }] })
  const server = asr.server()
  const read = createTranscriber({ url: server.url, language: () => 'es' })
  const chunk = { track: 'me' as const, startMs: 0, samples: new Float32Array(16000) }
  try {
    const first = read(chunk)
    await vi.waitFor(() => expect(beforeLoad).toHaveBeenCalledOnce())
    model = 'second'
    await expect(read(chunk)).rejects.toThrow('500')
    await asr.unload()
    unblock()
    await expect(first).rejects.toThrow('500')
    expect(bridge.qwen3AsrLoad).not.toHaveBeenCalled()
    expect(bridge.qwen3AsrTranscribe).not.toHaveBeenCalled()
  } finally { unblock(); server.kill() }
})

it('starts the worker again and reads the same audio once more when it dies or hangs', async () => {
  let loaded = false
  const transcript = { text: 'Hola.', pieces: ['Hola', '.'], logprobs: [-.1, -.1], language: 'es', elapsedMs: 1, audioMs: 1000 }
  const bridge: Qwen3Bridge = {
    bridgeInfo: vi.fn(), qwen3Hint: vi.fn(), qwen3AsrStatus: () => ({ loaded }),
    qwen3AsrLoad: vi.fn(async () => { loaded = true; return { model: 'local', nCtx: 4096, info: 'gpu', sandboxed: true, pid: 1 } }),
    // the bridge closes a worker that failed
    qwen3AsrTranscribe: vi.fn(async () => { loaded = false; throw new Error('El worker Qwen3-ASR terminó durante la transcripción') }),
    qwen3AsrUnload: vi.fn(async () => true),
  }
  const asr = createQwen3Asr({ paths: () => ({ model: 'local', mmproj: 'local' }), bridge, workerPath: () => 'test-worker', detect: async () => [{ start: 0, end: 16000 }] })
  const server = asr.server()
  const read = createTranscriber({ url: server.url, language: () => 'es' })
  const chunk = { track: 'me' as const, startMs: 0, samples: new Float32Array(16000).fill(.1) }
  try {
    await expect(read(chunk)).rejects.toThrow('500')
    expect(bridge.qwen3AsrLoad).toHaveBeenCalledTimes(2)
    expect(bridge.qwen3AsrTranscribe).toHaveBeenCalledTimes(2)
    const dies = vi.mocked(bridge.qwen3AsrTranscribe).getMockImplementation()!
    vi.mocked(bridge.qwen3AsrTranscribe).mockImplementation(async () => transcript).mockImplementationOnce(dies)
    expect((await read(chunk)).map(line => line.text)).toEqual(['Hola.'])
    expect(bridge.qwen3AsrLoad).toHaveBeenCalledTimes(4)
  } finally { server.kill() }
})
