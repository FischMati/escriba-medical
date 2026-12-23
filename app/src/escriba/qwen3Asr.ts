import { loadEscribaBridge, workerBinaryPath, type EscribaNativeBridge, type Qwen3TranscribeOpts } from './bridge'
import type { Qwen3Paths } from './qwen3Setup'
import { qwenServer } from './qwenServer'

export type Qwen3Bridge = Pick<EscribaNativeBridge, 'qwen3AsrLoad' | 'qwen3AsrTranscribe' | 'qwen3AsrUnload'>

export type Qwen3AsrOptions = {
  /** Rutas verificadas de `Qwen3-ASR-1.7B.Q8_0.gguf` y su `mmproj`. */
  paths: () => Qwen3Paths | undefined
  /** Libera memoria del LLM de notas en equipos de <32 GB antes de cargar Qwen3-ASR. */
  beforeLoad?: () => Promise<void> | undefined
  /** Inyección para tests unitarios (si se omite, carga `escriba-bridge.node`). */
  bridge?: Qwen3Bridge
  detect?: Parameters<typeof qwenServer>[1]
}

export type Qwen3AsrController = {
  server: () => ReturnType<typeof qwenServer>
  /** Cierra el sidecar `escriba-llm-worker` para liberar ~2,5 GB antes del resumen en PCs de 16 GB. */
  unload: () => Promise<boolean>
  /** Descarga el sidecar solo si no hay sesiones activas ni transcripciones en curso. */
  unloadIfIdle: (busy: () => boolean) => Promise<boolean>
}

export function createQwen3Asr(opts: Qwen3AsrOptions): Qwen3AsrController {
  let bridge = opts.bridge
  const native = (): Qwen3Bridge => bridge ??= loadEscribaBridge()

  let loaded = false
  let loading: Promise<void> | undefined
  /** Cambia con cada descarga: lo que se pidió antes ya no se lee. */
  let generation = 0
  let inFlight = 0
  let cpuOnly = false
  /** Alguien quiso descargar mientras se leía. Al terminar se le vuelve a preguntar si sigue ocupado. */
  let pendingRelease: (() => boolean) | undefined

  async function load(paths: Qwen3Paths): Promise<void> {
    const version = generation
    await opts.beforeLoad?.()
    if (version !== generation) throw new Error('Qwen load cancelled')
    const ready = await native().qwen3AsrLoad({ workerPath: workerBinaryPath(), modelPath: paths.model, mmprojPath: paths.mmproj, gpu: true })
    if (version !== generation) {
      await native().qwen3AsrUnload()
      throw new Error('Qwen load cancelled')
    }
    loaded = true
    cpuOnly = !ready.gpu
    console.info('ESCRIBA ASR', `Qwen3-ASR cargado (${ready.model}, ${ready.info}, sandbox=${ready.sandboxed}, pid=${ready.pid ?? '?'})`)
  }

  async function ensureLoaded(): Promise<void> {
    const paths = opts.paths()
    if (!paths) throw new Error('Qwen3-ASR todavía no terminó de descargarse.')
    if (loaded) return
    loading ??= load(paths).finally(() => { loading = undefined })
    await loading
  }

  async function infer(input: Qwen3TranscribeOpts, signal: AbortSignal) {
    inFlight++
    const version = generation
    const check = () => {
      signal.throwIfAborted()
      if (version !== generation) throw new Error('Qwen load cancelled')
    }
    try {
      for (let tries = 1; ; tries++) {
        check()
        await ensureLoaded()
        check()
        try {
          return await native().qwen3AsrTranscribe(input)
        } catch (err) {
          // El puente ya cerró el proceso que falló o se colgó. Se lee otra vez con uno nuevo: al segundo fallo seguido de un
          // lado, Yogurt le deja a Whisper el resto de la reunión.
          loaded = false
          if (tries === 2) throw err
          console.warn('ESCRIBA ASR', 'Qwen3-ASR falló y se vuelve a cargar:', err instanceof Error ? err.message : err)
        }
      }
    } finally {
      inFlight--
      if (!inFlight && pendingRelease) {
        const busy = pendingRelease
        pendingRelease = undefined
        if (!busy()) await unload().catch(err => console.error('ASR unload failed', err))
      }
    }
  }

  async function unload(): Promise<boolean> {
    generation++
    loaded = false
    pendingRelease = undefined
    if (!bridge) return false
    const unloaded = await bridge.qwen3AsrUnload()
    if (unloaded) console.info('ESCRIBA ASR', 'escriba-llm-worker descargado (memoria liberada)')
    return unloaded
  }

  async function unloadIfIdle(busy: () => boolean): Promise<boolean> {
    if (busy()) return false
    if (inFlight > 0) { pendingRelease = busy; return false }
    return unload()
  }

  return { server: () => qwenServer(infer, opts.detect, () => cpuOnly), unload, unloadIfIdle }
}
