import type { Catalog, CatalogAsr } from '@yogurt/picker'
import { copyFileSync, existsSync, linkSync, mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { ensureFile, fileNameFor, isVerified } from '../main/downloader'
import { friendly, SetupController, type SetupDeps } from '../main/setup'
import type { SetupState } from '../shared/types'
import { resolveLegacyModelsDir } from './legacyPaths'
import type { Backup, whisperBackup } from './whisperBackup'

/** Especificación exacta de Qwen3-ASR 1.7B Q8_0 + mmproj de Escriba (models/manifest.json). */
export const QWEN3_ASR_MODEL: CatalogAsr = {
  id: 'qwen3-asr-1.7b',
  name: 'Qwen3-ASR 1.7B (Q8_0)',
  license: 'Apache-2.0',
  url: 'https://huggingface.co/mradermacher/Qwen3-ASR-1.7B-GGUF/resolve/main/Qwen3-ASR-1.7B.Q8_0.gguf',
  sha256: '49eefdfad5b5b272220d150ca0cd2ca1734fe2e3651c412ea686e35299f4d7d7',
  sizeGB: 2.17,
  bytes: 2165035488,
  minMemGB: 8,
}

/**
 * Codificador de audio mmproj de Qwen3-ASR.
 * Se marca `lastResort: true` para que `pickAsr` siempre elija `QWEN3_ASR_MODEL` como modelo principal
 * y `models.ts` / `SetupController.smallerAsr` reconozcan y protejan este archivo como en uso.
 */
export const QWEN3_MMPROJ_MODEL: CatalogAsr = {
  id: 'qwen3-asr-1.7b-mmproj',
  name: 'Qwen3-ASR 1.7B (mmproj Q8_0)',
  license: 'Apache-2.0',
  url: 'https://huggingface.co/mradermacher/Qwen3-ASR-1.7B-GGUF/resolve/main/Qwen3-ASR-1.7B.mmproj-Q8_0.gguf',
  sha256: '780b5b48dfbc23c219cc9d3da9fdaccc7da567fa661b3724d19bda50fbcfc8c3',
  sizeGB: 0.36,
  bytes: 355709472,
  minMemGB: 8,
  lastResort: true,
}

const MMPROJ_SHARE = QWEN3_MMPROJ_MODEL.bytes / (QWEN3_ASR_MODEL.bytes + QWEN3_MMPROJ_MODEL.bytes)

/** Transforma el catálogo de Yogurt para usar solo Qwen3-ASR (sin Whisper, sin Parakeet, sin diarización `voices`). */
export function escribaCatalog(base: Catalog): Catalog {
  return {
    ...base,
    asr: [QWEN3_ASR_MODEL, QWEN3_MMPROJ_MODEL],
    parakeet: undefined,
    voices: undefined,
  }
}

/**
 * Reutiliza sin volver a descargar los archivos Qwen3-ASR 1.7B (~2.5 GB) ya presentes en una
 * instalación previa de Escriba (`com.fischmati.escriba/models`), enlazando o copiando hacia
 * `<modelsDir>/asr/` antes de que `ensureFile` verifique su SHA-256.
 */
function reuseLegacyQwen3Models(asrDir: string): void {
  const legacyDir = resolveLegacyModelsDir()
  if (!legacyDir) return
  for (const { url, bytes } of [QWEN3_ASR_MODEL, QWEN3_MMPROJ_MODEL]) {
    const file = fileNameFor(url), src = join(legacyDir, file), dst = join(asrDir, file)
    if (existsSync(dst) || !existsSync(src)) continue
    try {
      if (statSync(src).size !== bytes) continue
      mkdirSync(asrDir, { recursive: true })
      try { linkSync(src, dst) } catch { copyFileSync(src, dst) }
      console.info('ESCRIBA MODELS', `reutilizado ${file} desde instalación previa`)
    } catch {
      /* fallback a descarga normal */
    }
  }
}

export type Qwen3Paths = { model: string; mmproj: string }

/** Lo que Medical usa del asistente de Yogurt, el respaldo de Whisper y los archivos de Qwen. */
export type EscribaSetup = Pick<SetupController,
  'state' | 'onState' | 'start' | 'retry' | 'idle' | 'installed' | 'modelActivity' | 'onWhisper' | 'wantWhisper' |
  'notesPath' | 'notesModelLoaded' | 'onNotesModel' | 'onEmbedModel' | 'downloadUpgrade' | 'skipUpgrade' | 'removeUpgrade'
> & {
  backup(): Backup | undefined
  qwen3Paths(): Qwen3Paths | undefined
}

export type EscribaSetupDeps = Omit<SetupDeps, 'speed' | 'parakeet'> & { backup?: ReturnType<typeof whisperBackup> }

/**
 * Envuelve `SetupController` de Yogurt garantizando:
 * - El respaldo de Whisper se prepara aparte, sin bloquear la grabación.
 * - Descarga verificada por SHA-256 de ambos archivos de Qwen3-ASR (`Q8_0` + `mmproj`) en `<modelsDir>/asr/`.
 * - Progreso unificado y compatibilidad total con la gestión de modelos LLM/embeddings de Yogurt.
 */
export function createEscribaSetup({ backup, ...deps }: EscribaSetupDeps): EscribaSetup {
  const dir = join(deps.modelsDir, 'asr'), fileName = fileNameFor(QWEN3_MMPROJ_MODEL.url)
  const sha256 = deps.sha256Override ?? QWEN3_MMPROJ_MODEL.sha256
  const mmproj = join(dir, fileName)
  const inner = new SetupController({ ...deps, getCatalog: async () => escribaCatalog(await deps.getCatalog()) })

  /** Lo que se muestra mientras se busca el mmproj, o si falló. Después habla el asistente de Yogurt. */
  let own: SetupState | undefined
  /** La parte de la barra que ya llenó el mmproj: nada si estaba descargado. */
  let share = 0
  let busy = false
  const downloads = new Map<string, number>()
  const listeners = new Set<(s: SetupState) => void>()

  function state(): SetupState {
    if (own) return own
    const s = inner.state
    return s.phase === 'downloading' ? { ...s, fraction: share + s.fraction * (1 - share) } : s
  }
  function emit() {
    const s = state()
    for (const notify of listeners) notify(s)
  }
  function show(s: SetupState) {
    own = s
    emit()
  }

  inner.onState(s => {
    if (s.phase === 'ready') backup?.start()
    emit()
  })

  async function ensureMmproj(): Promise<void> {
    share = 0
    if (isVerified(dir, fileName, sha256)) return
    share = MMPROJ_SHARE
    downloads.set(mmproj, 0)
    show({ phase: 'downloading', fraction: 0 })
    let shown = -1
    const onProgress = ({ fraction }: { fraction: number }) => {
      downloads.set(mmproj, fraction)
      const percent = Math.floor(fraction * MMPROJ_SHARE * 100)
      if (percent === shown) return
      shown = percent
      show({ phase: 'downloading', fraction: fraction * MMPROJ_SHARE })
    }
    try {
      await ensureFile({ ...QWEN3_MMPROJ_MODEL, sha256, dir, fileName, onProgress }, deps.download)
    } finally { downloads.delete(mmproj) }
  }

  async function start(): Promise<void> {
    if (busy) return
    busy = true
    try {
      show({ phase: 'checking', fraction: 0 })
      if (!deps.sha256Override) reuseLegacyQwen3Models(dir)
      await ensureMmproj()
      own = undefined
      await inner.start()
    } catch (err) {
      console.error('escriba setup (mmproj) failed', err)
      show({ phase: 'error', fraction: 0, message: friendly(err) })
    } finally {
      busy = false
    }
  }

  return {
    get state() { return state() },
    onState(cb) {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    start,
    async retry() {
      if (own?.phase === 'error') return start()
      backup?.start()
      return inner.retry()
    },
    installed: () => inner.installed(),
    backup: () => backup?.current(),
    qwen3Paths() {
      const model = inner.installed()?.asr
      return model ? { model, mmproj } : undefined
    },
    modelActivity() {
      const yogurt = inner.modelActivity()
      return { downloads: new Map([...yogurt.downloads, ...downloads, ...(backup?.downloads ?? [])]), busy: yogurt.busy || busy }
    },
    notesPath: () => inner.notesPath(),
    notesModelLoaded: path => inner.notesModelLoaded(path),
    downloadUpgrade: () => inner.downloadUpgrade(),
    skipUpgrade: () => inner.skipUpgrade(),
    removeUpgrade: retire => inner.removeUpgrade(retire),
    onNotesModel: cb => inner.onNotesModel(cb),
    onEmbedModel: cb => inner.onEmbedModel(cb),
    onWhisper: cb => backup?.onReady(cb) ?? inner.onWhisper(cb),
    wantWhisper: () => backup?.start(),
    async idle() { await inner.idle(); await backup?.idle() },
  }
}
