import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { AFTER_MEETING_RTF } from '@yogurt/picker'
import type { SpeedDeps, SpeedResult } from '../setup'
import { createWhisperServer, type WhisperServer } from './server'
import { createParakeetReader, createTranscriber } from './transcribe'

/**
 * Windows and Linux: how fast whisper reads speech on this computer, timed once at setup on a bundled clip with the app's
 * own launcher and request (same threads, VAD, beam 5, graphics with the fall back to the processor). Plain Node only
 * (scripts/speed-check-smoke.mjs runs it on CI).
 */

const CLIP = 'clip.wav'
/** the bundled clip (resources/speed, Windows and Linux builds only): John F. Kennedy, 15.4 s, 16 kHz mono */
export function speedClipPath(): string | undefined {
  const candidates = [
    process.resourcesPath && join(process.resourcesPath, 'speed', CLIP),
    join(__dirname, '../../resources/speed', CLIP),
    join(__dirname, '../../../resources/speed', CLIP),
    join(__dirname, '../../../../resources/speed', CLIP),
  ].filter((x): x is string => !!x)
  return candidates.find((c) => existsSync(c))
}

/** 16-bit PCM samples of a WAV file as floats */
export function readWav(buf: Buffer): Float32Array {
  let off = 12
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4), size = buf.readUInt32LE(off + 4)
    if (id === 'data') {
      const n = Math.floor(Math.min(size, buf.length - off - 8) / 2), out = new Float32Array(n)
      for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(off + 8 + i * 2) / 32768
      return out
    }
    off += 8 + size + (size % 2)
  }
  throw new Error('no data chunk')
}

type MeasureOpts = {
  binary: string; vadModel?: string; clip: string
  /** on the processor alone (-ng), never the graphics */
  cpu?: boolean
  /** for tests and the CI smoke: another launcher */
  server?: (model: string) => WhisperServer
  /** where the program's pid is kept while it is timed, so one left running by a quit is cleaned up later */
  pidFile?: string
}

/** the servers being timed right now: quitting takes them along */
const timing = new Set<WhisperServer>()
export function stopTiming() { for (const s of timing) s.kill(); timing.clear() }

/**
 * The realtime factor of one careful (beam 5) reading of the clip: time taken over its length. The first 3 s are read
 * once beforehand, so loading and the graphics' first-run work are not counted. A reading that takes longer than
 * AFTER_MEETING_RTF times the clip is stopped: null, too slow by far (up to that it can still read recordings after the
 * meeting, #107).
 */
export async function measureSpeed(model: string, o: MeasureOpts): Promise<{ rtf: number | null; gpuOff: boolean }> {
  const srv = o.server?.(model) ?? createWhisperServer({ binary: o.binary, model, pidFile: o.pidFile, vadModel: o.vadModel, gpuFallback: !o.cpu, cpuOnly: o.cpu, startTimeoutMs: 180_000, backoffMs: [0], checkGpu: (url) => hearsClip(url, readWav(readFileSync(o.clip)).subarray(0, 5 * 16000)) })
  const samples = readWav(readFileSync(o.clip))
  const clipMs = samples.length / 16
  timing.add(srv)
  try {
    // a server that dies loading on the graphics card is started once more on the processor (gpuFallback)
    await srv.url().catch(() => srv.url())
    const language = () => 'en'
    await createTranscriber({ url: () => srv.url(), language, timeoutMs: 120_000 })({ track: 'them', startMs: 0, samples: samples.subarray(0, 3 * 16000) })
    const read = createTranscriber({ url: () => srv.url(), language, timeoutMs: Math.round(clipMs * AFTER_MEETING_RTF) })
    const t0 = performance.now()
    try { await read({ track: 'them', startMs: 0, samples }) } catch (e) {
      if (e instanceof Error && e.name === 'TimeoutError') return { rtf: null, gpuOff: srv.cpuOnly }
      throw e
    }
    return { rtf: Math.round(((performance.now() - t0) / clipMs) * 1000) / 1000, gpuOff: srv.cpuOnly }
  } finally {
    timing.delete(srv)
    await srv.stop()
  }
}

/**
 * Parakeet's realtime factor, by the rules the whisper models are timed with: the same clip, the app's own launcher and
 * request, the same threads, the first 3 s read once beforehand, stopped at AFTER_MEETING_RTF times the clip (null).
 * Run the way meetings will run it: cpu on Windows and Linux (the processor alone), not on a Mac (Metal), where this
 * is the try that says Parakeet works here at all. A reading without the clip's words is null too: a Parakeet that
 * doesn't work here is never picked. Throws when the program won't start or stops answering.
 */
export async function measureParakeet(model: string, o: { binary: string; clip: string; cpu?: boolean; pidFile?: string; server?: (model: string) => WhisperServer }): Promise<number | null> {
  const srv = o.server?.(model) ?? createWhisperServer({ binary: o.binary, model, engine: 'parakeet', cpuOnly: !!o.cpu, pidFile: o.pidFile, startTimeoutMs: 180_000, backoffMs: [0] })
  const samples = readWav(readFileSync(o.clip))
  const clipMs = samples.length / 16
  timing.add(srv)
  try {
    await srv.url()
    await createParakeetReader({ url: () => srv.url(), timeoutMs: 120_000 })({ track: 'them', startMs: 0, samples: samples.subarray(0, 3 * 16000) })
    const read = createParakeetReader({ url: () => srv.url(), timeoutMs: Math.round(clipMs * AFTER_MEETING_RTF) })
    const t0 = performance.now()
    let heard = ''
    try { heard = (await read({ track: 'them', startMs: 0, samples })).text } catch (e) {
      if (e instanceof Error && e.name === 'TimeoutError') return null
      throw e
    }
    const rtf = Math.round(((performance.now() - t0) / clipMs) * 1000) / 1000
    if (heard.trim().split(/\s+/).filter(Boolean).length < 2) { console.warn('speed check: Parakeet heard no words in the clip'); return null }
    return rtf
  } finally {
    timing.delete(srv)
    await srv.stop()
  }
}

/**
 * Does whisper at this address hear the clip's words? Some graphics cards (#92 an Adreno, #76 a Radeon RX 9070 XT) load
 * whisper and answer every request with nothing, without an error: two words or more is hearing it.
 */
export async function hearsClip(url: string, samples: Float32Array, fetchFn?: typeof fetch): Promise<boolean> {
  const lines = await createTranscriber({ url: async () => url, language: () => 'en', timeoutMs: 60_000, ...(fetchFn ? { fetchFn } : {}) })({ track: 'them', startMs: 0, samples })
  return lines.map((l) => l.text).join(' ').trim().split(/\s+/).filter(Boolean).length >= 2
}

/** the first seconds of the speed clip, for checking a graphics card (none in a build without it) */
export function clipStart(seconds = 5): Float32Array | null {
  const clip = speedClipPath()
  if (!clip) return null
  try { return readWav(readFileSync(clip)).subarray(0, seconds * 16000) } catch { return null }
}

/** The speed check's result, kept in one small file in the profile */
export function speedStore(file: string): Pick<SpeedDeps, 'load' | 'save'> & { forget(): void } {
  return {
    load() { try { return JSON.parse(readFileSync(file, 'utf8')) as SpeedResult } catch { return undefined } },
    save(r) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file + '.tmp', JSON.stringify(r, null, 2)); renameSync(file + '.tmp', file) },
    /** the graphics stopped working for whisper after a check timed with them: time again on the next start */
    forget() {
      try { const r = JSON.parse(readFileSync(file, 'utf8')) as SpeedResult; if (!r.gpuOff) writeFileSync(file, JSON.stringify({ ...r, key: '' }, null, 2)) } catch { /* nothing stored */ }
    },
  }
}

/**
 * Fake mode: YOGURT_FAKE_RTF gives every model that time ("2"), or some of them ("whisper-small-q5_1=0.9,whisper-tiny-q5_1=0.2",
 * the rest 0.1); "slow" never finishes in time.
 */
/** Fake mode: Parakeet's time the same way ("parakeet-tdt-0.6b-v3-q8_0=0.8" for it alone) */
export const fakeParakeetMeasure = (env = process.env.YOGURT_FAKE_RTF ?? '', trouble = process.env.YOGURT_FAKE_PARAKEET) => async (path: string): Promise<number | null> => {
  // YOGURT_FAKE_PARAKEET=broken: parakeet-server will not start here; deaf: it runs and hears nothing
  if (trouble === 'broken') throw new Error('parakeet-server could not start (fake)')
  if (trouble === 'deaf') return null
  return (await fakeMeasure(env)(path)).rtf
}
/** Fake mode on a Mac: its try has no time to fail on (YOGURT_FAKE_RTF is about Windows and Linux), only the trouble above */
export const fakeParakeetTry = (trouble = process.env.YOGURT_FAKE_PARAKEET) => fakeParakeetMeasure('', trouble)

export function fakeMeasure(env = process.env.YOGURT_FAKE_RTF ?? ''): SpeedDeps['measure'] {
  return async (path) => {
    const parse = (v: string) => (v === 'slow' ? null : Number(v))
    if (env && !env.includes('=')) return { rtf: parse(env) }
    for (const part of env.split(',')) {
      const [id, v] = part.split('=')
      if (id && v && path.includes(id.replace(/^whisper-/, 'ggml-'))) return { rtf: parse(v) }
    }
    return { rtf: 0.1 }
  }
}
