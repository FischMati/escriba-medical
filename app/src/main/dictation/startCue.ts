import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readWav } from '../asr/speedCheck'

const RATE = 16000
const FILE = 'dictation-start.wav'
let reference: Float32Array | null | undefined

/** Yogurt's start sound (resources/sounds, made by scripts/dictation-sounds.py): the file both helpers play */
function startCuePath(): string | undefined {
  return [
    process.resourcesPath && join(process.resourcesPath, 'sounds', FILE),
    join(__dirname, '../../resources/sounds', FILE),
    join(__dirname, '../../../resources/sounds', FILE),
  ].find((c): c is string => !!c && existsSync(c))
}

// The reference is the whole file at 16 kHz, so it includes the actual decay. A 16-bit WAV, its fmt chunk first.
function bundledStartCue(): Float32Array | null {
  if (reference !== undefined) return reference
  reference = null
  const path = startCuePath()
  if (!path) return null
  try {
    const file = readFileSync(path)
    const rate = file.toString('ascii', 12, 16) === 'fmt ' ? file.readUInt32LE(24) : 0
    if (rate < RATE || rate > 192000) return null
    const played = readWav(file)
    reference = Float32Array.from({ length: Math.ceil(played.length * RATE / rate) }, (_, i) => played[Math.floor(i * rate / RATE)])
  } catch { /* A missing or unreadable reference leaves the fallback matcher and speech gate available. */ }
  return reference
}

/** Purr's length: the Mac plays it when the start cue file is missing */
const PURR_MS = 760

/** How long the start cue plays: the file that plays, read whole (the helper waits for its end). */
export function startCueMs(cue = bundledStartCue()): number {
  return cue?.length ? Math.ceil(cue.length * 1000 / RATE) : PURR_MS
}

function findEcho(samples: Float32Array, expected: number, cue: Float32Array, span: number) {
  const min = Math.max(expected - RATE / 10, -cue.length), max = Math.min(expected + RATE, samples.length)
  let best = 0.85 ** 2, match: { onset: number; gain: number; score: number } | undefined
  for (let offset = min; offset <= max; offset++) {
    for (let part = 0; part < cue.length; part += span) {
      const from = Math.max(part, -offset), to = Math.min(part + span, cue.length, samples.length - offset)
      if (to - from < RATE / 8) continue
      let xy = 0, xx = 0, yy = 0, sum = 0, count = 0
      // Sparse probes locate the echo cheaply regardless of its speaker volume or polarity.
      for (let i = from; i < to; i += 61) {
        const x = samples[offset + i], y = cue[i]
        xy += x * y; xx += x * x; yy += y * y
        sum += x; count++
      }
      // A steady microphone level can resemble the cue's quiet fade-in.
      const varying = sum * sum < 0.9 * count * xx
      const score = varying && yy ? xy * xy / (xx * yy) : 0
      if (score > best) { best = score; match = { onset: offset, gain: xy / yy, score } }
    }
  }
  return match
}

/** Subtract the speaker echo across its actual duration, keeping simultaneous speech and its timing. */
export function removeStartCue(samples: Float32Array, expected: number, cue = bundledStartCue()): boolean {
  if (!cue?.length) return false
  // The whole cue, or a section of it when a word overlaps the rest: the best fit wins. A tone still fits a couple of
  // samples off, and a word over its tail can tip the whole cue's fit there, where a clean section fits exactly.
  let match
  for (const parts of [1, 2, 3]) {
    const fit = findEcho(samples, expected, cue, Math.ceil(cue.length / parts))
    if (fit && (!match || fit.score > match.score)) match = fit
  }
  if (!match) return false
  const { onset, gain } = match
  const from = Math.max(0, -onset), to = Math.min(cue.length, samples.length - onset)
  let xy = 0, yy = 0
  for (let i = from; i < to; i++) { xy += samples[onset + i] * cue[i]; yy += cue[i] * cue[i] }
  // Bound the estimated gain by the actual pickup so subtraction cannot amplify a quiet tail.
  const pickup = gain * Math.max(0, Math.min(1, xy / (gain * yy)))
  for (let i = from; i < to; i++) samples[onset + i] -= pickup * cue[i]
  return true
}
