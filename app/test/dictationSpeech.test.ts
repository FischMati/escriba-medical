import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { vadModelPath } from '../src/main/asr/server'
import { readWav } from '../src/main/asr/speedCheck'
import { duckPurr, findPurr, outsidePurr } from '../src/main/dictation/purr'
import { hasDictationSpeech } from '../src/main/dictation/speech'
import { removeStartCue, startCueMs } from '../src/main/dictation/startCue'

it('removes the full start cue without cutting the word spoken over it', () => {
  let seed = 713
  const cue = Float32Array.from({ length: 19512 }, (_, i) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return (seed / 2 ** 31 - 1) * (i < 4800 ? 0.02 : 0.2)
  })
  const words = readWav(readFileSync(join(__dirname, '../resources/speed/clip.wav')))
  const speech = new Float32Array(24000)
  speech.set(words.subarray(4800, 8000), 5400)
  const quiet = speech.slice()
  expect(removeStartCue(quiet, 0, cue)).toBe(false)
  expect(quiet).toEqual(speech)
  for (const onset of [517, -2400]) {
    const mic = speech.map((x, i) => x - 0.3 * (cue[i - onset] ?? 0))
    expect(removeStartCue(mic, onset - 400, cue)).toBe(true)
    expect(mic).toHaveLength(speech.length)
    expect(mic.reduce((max, x, i) => Math.max(max, Math.abs(x - speech[i])), 0)).toBeLessThan(0.003)
  }
})

it('holds the meter for as long as the start cue file plays, or for Purr when there is none', () => {
  expect(startCueMs(new Float32Array(16000 * 0.25))).toBe(250)
  expect(startCueMs(new Float32Array(14983))).toBe(937)
  expect(startCueMs(null)).toBe(760)
})

// the start sound ships with the app and both helpers play that file: the echo taken out is the same file
it('takes the bundled start sound out of the recording, and holds the meter for its length', () => {
  const file = readFileSync(join(__dirname, '../resources/sounds/dictation-start.wav'))
  const rate = file.readUInt32LE(24), played = readWav(file)
  expect(startCueMs()).toBe(Math.ceil(played.length * 1000 / rate))
  const cue = Float32Array.from({ length: Math.floor(played.length * 16000 / rate) }, (_, i) => played[Math.floor(i * rate / 16000)])
  const words = readWav(readFileSync(join(__dirname, '../resources/speed/clip.wav')))
  // a word that starts over the last 15 % of the cue
  const speech = new Float32Array(24000)
  speech.set(words.subarray(4800, 8000), 517 + Math.round(cue.length * 0.85))
  for (const onset of [517, -1200]) {
    const mic = speech.map((x, i) => x + 4 * (cue[i - onset] ?? 0))
    expect(removeStartCue(mic, onset - 400)).toBe(true)
    expect(mic.reduce((max, x, i) => Math.max(max, Math.abs(x - speech[i])), 0)).toBeLessThan(0.003)
  }
})

it('matches a delayed cue on the mic, including when capture missed its first burst', () => {
  let seed = 719
  const noise = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 31 - 1 }
  const cue = Float32Array.from({ length: 2400 }, noise)
  const mic = Float32Array.from({ length: 16000 }, () => 0.025 * noise())
  expect(findPurr(mic, 0, cue)).toBeUndefined()
  const onset = 5171
  for (let i = 0; i < cue.length; i++) mic[onset + i] -= 0.25 * cue[i]
  expect(findPurr(mic, 0, cue)).toBe(onset)
  expect(findPurr(mic.subarray(onset + 1297), -1297, cue)).toBe(-1297)
})

it('excludes exactly the two loud bursts from Silero and ducks them for ASR without moving any samples', () => {
  const mic = Float32Array.from({ length: 8000 }, (_, i) => (i + 1) / 8000)
  const before = mic.slice(), onset = 100
  const vad = outsidePurr(mic, onset)
  expect(vad.subarray(0, 412)).toEqual(new Float32Array(412))
  expect(vad.subarray(412)).toEqual(before.filter((_, i) => !(i >= 260 && i < 1060 || i >= 2180 && i < 2500)))
  expect(mic).toEqual(before)
  duckPurr(mic, onset)
  expect(mic.length).toBe(before.length)
  expect(mic.filter((sample, i) => sample !== before[i]).length).toBe(1120)
  for (const [start, end] of [[260, 1060], [2180, 2500]]) {
    expect(mic[start - 1]).toBe(before[start - 1])
    expect(mic[start] / before[start]).toBeGreaterThan(0.9)
    expect(mic[start + 32] / before[start + 32]).toBeCloseTo(10 ** (-18 / 20), 5)
    expect(mic[end - 1] / before[end - 1]).toBeGreaterThan(0.9)
    expect(mic[end]).toBe(before[end])
  }
})

it('clips a partially captured burst and leaves a later preview alone', () => {
  const mic = new Float32Array(4000).fill(1)
  expect(outsidePurr(mic, -140 * 16).subarray(192)).toHaveLength(mic.length - 160)
  duckPurr(mic, -140 * 16)
  expect(mic[0]).toBeCloseTo(10 ** (-18 / 20), 5)
  expect(mic[160]).toBe(1)
  expect(outsidePurr(mic, -3000)).toBe(mic)
  const tail = mic.slice()
  duckPurr(mic, -3000)
  expect(mic).toEqual(tail)
})

// Source-only CI omits the binary model. Native checkouts exercise the shipped weights with the public speed fixture.
it.skipIf(!vadModelPath())('Silero rejects silence and a click, and keeps a 200 ms word across both cue bursts', async () => {
  const signal = new AbortController().signal, quiet = new Float32Array(16000)
  expect(await hasDictationSpeech(quiet, signal)).toBe(false)
  quiet.fill(0.8, 4000, 4016)
  expect(await hasDictationSpeech(quiet, signal)).toBe(false)
  const words = readWav(readFileSync(join(__dirname, '../resources/speed/clip.wav')))
  const short = new Float32Array(16000)
  short.set(words.subarray(4800, 8000))
  expect(await hasDictationSpeech(short, signal)).toBe(true)
  for (const onset of [0, 256, 960]) {
    const delayed = new Float32Array(onset + short.length)
    delayed.set(short, onset)
    expect(await hasDictationSpeech(outsidePurr(delayed, onset), signal)).toBe(true)
  }
})

it('cancels the detector before opening the speech model', async () => {
  await expect(hasDictationSpeech(new Float32Array(16000), AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
})
