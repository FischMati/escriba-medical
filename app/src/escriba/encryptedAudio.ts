import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { AUDIO_SCHEME, createAudioHandler, parseRange, trackFile, type AudioExt } from '../main/audio'
import { CLEAN_MIC } from '../main/asr/cleanMic'
import { loadEscribaBridge } from './bridge'
import { joinPrefix } from './captureStorage'

const TYPES: Record<string, string> = {
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
}

const TRACKS = ['me', 'them'] as const
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const STREAM_SLICE_BYTES = 256 * 1024

const notFound = () => new Response(null, { status: 404 })
const isEncrypted = (file: string) => file.endsWith('.enc')

/** Export only finished tracks from this meeting. Do not descend into original/ or staging folders. */
export async function vaultAudioForBackup(dir: string, path: string): Promise<boolean> {
  if (path === dir) return (await lstat(path)).isDirectory()
  const file = basename(path)
  if (dirname(path) !== dir || !/^(?:(?:me|them)\.(?:m4a|ogg|wav)|me-clean\.wav)\.enc$/.test(file)) return false
  const stat = await lstat(path)
  if (!stat.isFile()) return false
  // An extension alone does not make a leftover hard link safe to export.
  const meta = loadEscribaBridge().audioEncMeta(path)
  // ESCAUD01 in audio_crypto.rs has a 48-byte header and a 24-byte nonce plus 16-byte tag per chunk.
  const bytes = 48 + meta.plainSize + 40 * Math.ceil(meta.plainSize / meta.chunkSize)
  if (!file.endsWith('.' + meta.ext + '.enc') || stat.size !== bytes) throw new Error('El audio cifrado no coincide con su cabecera.')
  return true
}

/**
 * Busca primero `<track>.<ext>.enc` cifrado; cae a `<track>.<ext>` en plano (p. ej. fake mode o antes de cifrar).
 * Siempre mira también `wav`: un audio importado es `them.wav` en cualquier sistema.
 */
export function encryptedTrackFile(dir: string, track: string, exts: readonly AudioExt[]): string | null {
  const kinds: readonly AudioExt[] = exts.includes('wav') ? exts : [...exts, 'wav']
  for (const ext of kinds) {
    const enc = join(dir, `${track}.${ext}.enc`)
    if (existsSync(enc)) return enc
  }
  return trackFile(dir, track, kinds)
}

/** `hasRecordedAudio` de Yogurt, contando también las pistas ya cifradas. */
export function hasSessionAudio(dir: string): boolean {
  try { return readdirSync(dir).some(file => /^(me|them)(\.\d+)?\.(m4a|ogg|wav)(\.enc)?$/.test(file) && statSync(join(dir, file)).size > 0) }
  catch { return false }
}

/** Pista para reproducción: prioriza `me-clean.wav.enc` (mic sin eco), luego `me-clean.wav`, luego pista principal cifrada. */
export function encryptedPlaybackFile(dir: string, track: string, exts: readonly AudioExt[]): string | null {
  if (track === 'me') {
    const cleanEnc = join(dir, `${CLEAN_MIC}.enc`)
    if (existsSync(cleanEnc)) return cleanEnc
    const cleanPlain = join(dir, CLEAN_MIC)
    if (existsSync(cleanPlain)) return cleanPlain
  }
  return encryptedTrackFile(dir, track, exts)
}

/**
 * Envuelve un lector AsyncIterable<Float32Array> para pistas `.enc`: descifra a un archivo 0600
 * efímero al iniciar la iteración y lo elimina automáticamente al terminar o abortar. Si la app se cierra de golpe,
 * lo borra `discardAbandonedJoins` al volver a abrir: por eso la carpeta lleva el prefijo de las uniones.
 */
export function decryptedTrackIterable(
  file: string,
  openPlain: (plainPath: string) => AsyncIterable<Float32Array>,
): AsyncIterable<Float32Array> {
  if (!isEncrypted(file)) return openPlain(file)
  return {
    async *[Symbol.asyncIterator]() {
      const dir = mkdtempSync(join(tmpdir(), joinPrefix(dirname(dirname(file)))))
      try {
        const dest = join(dir, basename(file, '.enc'))
        await loadEscribaBridge().decryptAudioToFile(file, dest)
        yield* openPlain(dest)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
  }
}

/**
 * Handler del protocolo `yogurt-audio://<meetingId>/<track>` con descifrado en streaming al vuelo
 * para archivos `.enc` (seek O(1) sobre bloques de 64 KB, `206 Partial Content`, RAM acotada).
 * Si la pista está en plano (p. ej. fake mode en E2E), delega al handler original de Yogurt.
 */
export function createEncryptedAudioHandler(
  p: {
    dirOf: (id: string) => string
    known: (id: string) => boolean
    ready: (id: string) => Promise<void>
    exts: readonly AudioExt[]
  },
) {
  const plainFallback = createAudioHandler(p)
  return async (req: Request): Promise<Response> => {
    let url: URL
    try { url = new URL(req.url) } catch { return notFound() }
    const id = url.hostname, track = url.pathname.slice(1)
    if (url.protocol !== `${AUDIO_SCHEME}:` || !UUID.test(id) || !(TRACKS as readonly string[]).includes(track) || !p.known(id)) {
      return notFound()
    }
    try { await p.ready(id) } catch { return notFound() }
    if (!p.known(id)) return notFound()
    const file = encryptedPlaybackFile(p.dirOf(id), track, p.exts)
    if (!file) return notFound()
    if (!isEncrypted(file)) return plainFallback(req)

    const bridge = loadEscribaBridge()
    let meta: { plainSize: number; ext: string }
    try {
      meta = bridge.audioEncMeta(file)
    } catch {
      return notFound()
    }
    const size = meta.plainSize
    const type = TYPES[meta.ext] ?? 'application/octet-stream'
    const range = parseRange(req.headers.get('range'), size)
    if (range === 'bad') {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
    }
    const { start, end } = range ?? { start: 0, end: size - 1 }
    let cursor = start
    const body = size
      ? new ReadableStream<Uint8Array>({
          pull(controller) {
            if (cursor > end) {
              controller.close()
              return
            }
            const sliceEnd = Math.min(end, cursor + STREAM_SLICE_BYTES - 1)
            try {
              const buf = bridge.decryptAudioRange(file, cursor, sliceEnd)
              cursor = sliceEnd + 1
              controller.enqueue(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength))
            } catch (err) {
              controller.error(err)
            }
          },
        })
      : null

    const headers: Record<string, string> = {
      'Content-Type': type,
      'Accept-Ranges': 'bytes',
      'Content-Length': String(size ? end - start + 1 : 0),
    }
    if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`
    return new Response(body, { status: range ? 206 : 200, headers })
  }
}
