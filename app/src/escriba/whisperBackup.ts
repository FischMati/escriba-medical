import type { Catalog, CatalogAsr } from '@yogurt/picker'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { ensureFile, fileNameFor, isVerified, type DownloadDeps } from '../main/downloader'

// The same local Turbo weights used in the Medical recognition tests.
export const turbo: CatalogAsr = {
  id: 'whisper-large-v3-turbo-q8_0', name: 'Whisper Turbo (Q8_0)', license: 'MIT',
  url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q8_0.bin',
  sha256: '317eb69c11673c9de1e1f0d459b253999804ec71ac4c23c17ecf5fbe24e259a1',
  sizeGB: 0.875, bytes: 874188075, minMemGB: 8,
}
export function backupCatalog(catalog: Catalog) {
  const base = catalog.asr.find(model => model.id === 'whisper-base-q5_1')
  if (!base) throw new Error('Missing bundled Whisper base')
  return [base, turbo] as const
}

export type Backup = { model: string; lid: string; smaller: string[]; full: boolean }

// Never make recording depend on a network connection. Once Qwen is
// ready, download the backup independently and reuse verified files.
export function whisperBackup(dir: string, catalog: Catalog, download: DownloadDeps, sha?: string) {
  const [base, large] = backupCatalog(catalog)
  const downloads = new Map<string, number>()
  const listeners = new Set<() => void>()
  const verified = new Map<string, string>()
  let pending: Promise<void> | undefined
  function file(item: CatalogAsr) {
    const path = verified.get(item.id)
    return path && existsSync(path) ? path : undefined
  }
  function current(): Backup | undefined {
    const small = file(base), big = file(large)
    const model = big ?? small
    if (!model) return
    return { model, lid: small ?? model, smaller: big && small ? [small] : [], full: !!big }
  }
  async function prepare() {
    for (const item of [base, large]) {
      if (file(item)) continue
      const fileName = fileNameFor(item.url), path = join(dir, fileName)
      const sha256 = sha ?? item.sha256
      try {
        if (!isVerified(dir, fileName, sha256)) {
          downloads.set(path, 0)
          await ensureFile({ ...item, dir, fileName, sha256, onProgress: p => downloads.set(path, p.fraction) }, download)
        }
        verified.set(item.id, path)
        for (const notify of listeners) notify()
      } catch {
        console.warn('ASR', item.name, 'no está disponible. Se conserva el reconocimiento local.')
      } finally { downloads.delete(path) }
    }
  }
  return {
    current, downloads,
    start() { pending ??= prepare().finally(() => { pending = undefined }) },
    idle: async () => { await pending },
    onReady(cb: () => void) { listeners.add(cb); return () => { listeners.delete(cb) } },
  }
}
