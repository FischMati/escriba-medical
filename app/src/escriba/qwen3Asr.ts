import { loadEscribaBridge, workerBinaryPath, type EscribaNativeBridge, type Qwen3Status, type Qwen3TranscribeOpts } from './bridge'
import type { Qwen3Paths } from './qwen3Setup'
import { qwenServer } from './qwenServer'

export type Qwen3Bridge = Pick<
  EscribaNativeBridge,
  'bridgeInfo' | 'qwen3Hint' | 'qwen3AsrLoad' | 'qwen3AsrTranscribe' | 'qwen3AsrUnload' | 'qwen3AsrStatus'
>

export type Qwen3AsrOptions = {
  /** Rutas verificadas de `Qwen3-ASR-1.7B.Q8_0.gguf` y su `mmproj`. */
  paths: () => Qwen3Paths | undefined
  /** Libera memoria del LLM de notas en equipos de <32 GB antes de cargar Qwen3-ASR. */
  beforeLoad?: () => Promise<void> | undefined
  /** Usar aceleración GPU (Metal en Mac, Vulkan en Windows). Por defecto `true`. */
  gpu?: () => boolean
  /** Inyección para tests unitarios (si se omite, carga `escriba-bridge.node`). */
  bridge?: Qwen3Bridge
  detect?: Parameters<typeof qwenServer>[1]
  /** Ruta explícita a `escriba-llm-worker` (opcional; por defecto `resources/bin/`). */
  workerPath?: () => string
}

export type Qwen3AsrController = {
  server: () => ReturnType<typeof qwenServer>
  /** Cierra el sidecar `escriba-llm-worker` para liberar ~2,5 GB antes del resumen en PCs de 16 GB. */
  unload: () => Promise<boolean>
  /** Descarga el sidecar solo si no hay sesiones activas ni transcripciones en curso. */
  unloadIfIdle: (busy: () => boolean) => Promise<boolean>
  /** Estado actual del worker aislado. */
  status: () => Qwen3Status
}

export function createQwen3Asr(opts: Qwen3AsrOptions): Qwen3AsrController {
  let native: Qwen3Bridge | undefined = opts.bridge
  const getBridge = (): Qwen3Bridge => {
    if (!native) native = loadEscribaBridge()
    return native
  }

  let loading: Promise<void> | undefined
  let loadedKey: string | undefined
  let loadingKey: string | undefined
  let generation = 0
  let inFlight = 0
  let cpuOnly = false
  let pendingRelease: (() => boolean) | undefined

  const ensureLoaded = async (): Promise<Qwen3Bridge> => {
    const paths = opts.paths()
    if (!paths) {
      throw new Error('Qwen3-ASR todavía no terminó de descargarse.')
    }
    const bridge = getBridge()
    const gpu = opts.gpu ? opts.gpu() : true
    const key = `${paths.model}|${paths.mmproj}|${gpu ? '1' : '0'}`
    if ((loading && loadingKey !== key) || (inFlight > 1 && loadedKey && loadedKey !== key)) {
      throw new Error('Qwen model changed during transcription')
    }
    if (loadedKey === key && (inFlight > 1 || bridge.qwen3AsrStatus().loaded)) {
      return bridge
    }
    if (!loading) {
      const version = generation
      loadingKey = key
      loading = (async () => {
        await opts.beforeLoad?.()
        if (version !== generation) throw new Error('Qwen load cancelled')
        const workerPath = opts.workerPath ? opts.workerPath() : workerBinaryPath()
        const ready = await bridge.qwen3AsrLoad({
          workerPath,
          modelPath: paths.model,
          mmprojPath: paths.mmproj,
          gpu,
        })
        if (version !== generation) {
          await bridge.qwen3AsrUnload()
          throw new Error('Qwen load cancelled')
        }
        cpuOnly = !(ready.gpu ?? gpu)
        loadedKey = key
        console.info(
          'ESCRIBA ASR',
          `Qwen3-ASR cargado (${ready.model}, ${ready.info}, sandbox=${ready.sandboxed}, pid=${ready.pid ?? '?'})`,
        )
      })().finally(() => {
        loadingKey = undefined
        loading = undefined
      })
    }
    await loading
    return bridge
  }

  const infer = async (input: Qwen3TranscribeOpts, signal: AbortSignal) => {
    inFlight++
    const version = generation
    let asked = false
    const check = () => {
      signal.throwIfAborted()
      if (version !== generation) throw new Error('Qwen load cancelled')
    }
    const attempt = async () => {
      check()
      const bridge = await ensureLoaded()
      check()
      asked = true
      return bridge.qwen3AsrTranscribe(input)
    }
    try {
      return await attempt().catch(err => {
        if (!signal.aborted) loadedKey = undefined
        if (!asked) throw err
        // El puente ya cerró el proceso que falló o se colgó. Se lee otra vez con uno nuevo: al segundo fallo seguido de un
        // lado, Yogurt le deja a Whisper el resto de la reunión.
        console.warn('ESCRIBA ASR', 'Qwen3-ASR falló y se vuelve a cargar:', err instanceof Error ? err.message : err)
        return attempt()
      })
    } finally {
      inFlight--
      if (!inFlight && pendingRelease) {
        const busy = pendingRelease
        pendingRelease = undefined
        if (!busy()) await unload().catch(err => console.error('ASR unload failed', err))
      }
    }
  }

  const unload = async (): Promise<boolean> => {
    generation++
    pendingRelease = undefined
    loadedKey = undefined
    if (!native) return false
    const unloaded = await native.qwen3AsrUnload()
    if (unloaded) {
      console.info('ESCRIBA ASR', 'escriba-llm-worker descargado (memoria liberada)')
    }
    return unloaded
  }

  const unloadIfIdle = async (busy: () => boolean): Promise<boolean> => {
    if (busy()) return false
    if (inFlight > 0) { pendingRelease = busy; return false }
    return unload()
  }

  const status = (): Qwen3Status => {
    if (!native) return { loaded: false, sandboxed: null, pid: null, model: null }
    return native.qwen3AsrStatus()
  }

  return { server: () => qwenServer(infer, opts.detect, () => cpuOnly), unload, unloadIfIdle, status }
}
