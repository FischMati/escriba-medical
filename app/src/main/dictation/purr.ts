import { readFileSync } from 'node:fs'
import { SILERO_FRAME_SAMPLES } from './speech'

const RATE = 16000
// These two 16 kHz intervals contain 98.96% of Purr's energy.
const BURSTS = [[10 * 16, 60 * 16], [130 * 16, 150 * 16]] as const
const PREFIX = BURSTS[1][1]
const MAX_START_DELAY = RATE
const DUCK_GAIN = 10 ** (-18 / 20)
const RAMP = 2 * 16
let reference: Float32Array | null | undefined

// Read the installed cue before matching it against the mic. A muted speaker or a skipped cue has no match.
function purrReference(): Float32Array | null {
  if (reference !== undefined) return reference
  reference = null
  try {
    const file = readFileSync('/System/Library/Sounds/Purr.aiff')
    if (file.toString('ascii', 8, 12) !== 'AIFF') return null
    let channels = 0, bytes = 0, rate = 0, data = 0
    for (let pos = 12; pos + 8 <= file.length;) {
      const kind = file.toString('ascii', pos, pos + 4), size = file.readUInt32BE(pos + 4)
      if (kind === 'COMM') {
        channels = file.readUInt16BE(pos + 8)
        bytes = file.readUInt16BE(pos + 14) / 8
        rate = file.readUInt32BE(pos + 18) * 2 ** (file.readUInt16BE(pos + 16) - 16383 - 31)
      } else if (kind === 'SSND') data = pos + 16 + file.readUInt32BE(pos + 8)
      pos += 8 + size + (size % 2)
    }
    if (!data || !channels || ![2, 3, 4].includes(bytes) || !(rate >= RATE && rate <= 192000)) return null
    const prefix = new Float32Array(PREFIX)
    for (let i = 0; i < prefix.length; i++) {
      const pos = data + Math.round(i * rate / RATE) * channels * bytes
      for (let c = 0; c < channels; c++) prefix[i] += file.readIntBE(pos + c * bytes, bytes)
      prefix[i] /= channels * 2 ** (bytes * 8 - 1)
    }
    reference = prefix
  } catch { /* Different or missing system sound. Silero still checks the recording. */ }
  return reference
}

// Search only near the start request. The mic can start late, and the helper can wait for a focus check.
export function findPurr(samples: Float32Array, expected: number, cue = purrReference()): number | undefined {
  const min = Math.max(-130 * 16, expected - 100 * 16)
  const max = Math.min(samples.length - PREFIX, expected + MAX_START_DELAY)
  if (min > max || !cue) return
  const correlation = (offset: number, start: number, end: number) => {
    let xy = 0, xx = 0, yy = 0
    for (let i = start; i < end; i += 4) {
      const x = samples[offset + i], y = cue[i]
      xy += x * y; xx += x * x; yy += y * y
    }
    return xx && yy ? xy / Math.sqrt(xx * yy) : 0
  }
  let best = 0, found: number | undefined
  for (let offset = min; offset <= max; offset++) {
    // If the mic missed the leading edge, require a clean match to the complete second burst.
    if (offset < 0) {
      const score = Math.abs(correlation(offset, 130 * 16, 150 * 16))
      if (score > Math.max(0.93, best)) { best = score; found = offset }
    } else {
      const score = correlation(offset, 0, 25 * 16)
      if (Math.abs(score) <= Math.max(0.8, best)) continue
      if (Math.sign(score) * correlation(offset, 40 * 16, 60 * 16) > 0.12) { best = Math.abs(score); found = offset }
    }
  }
  return found
}

/** Keep the remaining speech contiguous for Silero, even if a short word spans both bursts. */
export function outsidePurr(samples: Float32Array, onset: number): Float32Array {
  const boundary = (offset: number) => Math.max(0, Math.min(samples.length, onset + offset))
  const [[firstStart, firstEnd], [secondStart, secondEnd]] = BURSTS.map(([a, b]) => [boundary(a), boundary(b)])
  const excluded = firstEnd - firstStart + secondEnd - secondStart
  if (!excluded) return samples

  // Put the cue onset on a Silero frame boundary. An arbitrary mic start can otherwise turn the same echo into speech.
  const leading = (SILERO_FRAME_SAMPLES - onset % SILERO_FRAME_SAMPLES) % SILERO_FRAME_SAMPLES
  const speech = new Float32Array(leading + samples.length - excluded)
  speech.set(samples.subarray(0, firstStart), leading)
  speech.set(samples.subarray(firstEnd, secondStart), leading + firstStart)
  speech.set(samples.subarray(secondEnd), leading + secondEnd - excluded)
  return speech
}

/** Preserve the recognizer's timing. A 2 ms ramp avoids clipping the consonant under the cue. */
export function duckPurr(samples: Float32Array, onset: number) {
  for (const [from, to] of BURSTS) {
    const start = onset + from, end = onset + to
    for (let i = Math.max(0, start); i < Math.min(samples.length, end); i++) {
      const ramp = Math.min(1, (i - start + 1) / RAMP, (end - i) / RAMP)
      samples[i] *= 1 - ramp * (1 - DUCK_GAIN)
    }
  }
}
