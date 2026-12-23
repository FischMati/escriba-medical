import { spawn } from 'node:child_process'
import { helperPath } from '../calendar'

/** The Mac helper's own times (epoch ms): it came up, asked to play, and first saw the sound playing */
export type SoundTimes = { up: number; play: number; heard?: number }

/** Keep successive cues from overlapping. Microphone capture runs independently. */
export function playDictationSound(cue: 'start' | 'done', signal: AbortSignal, started?: (at: number) => void, timed?: (t: SoundTimes) => void): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise(resolve => {
    const child = spawn(helperPath(), ['dictation-sound', cue], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, signal, timeout: 5000 })
    let said = ''
    child.stderr?.on('data', (chunk: Buffer) => { said += String(chunk) })
    if (started) child.once('spawn', () => { if (!signal.aborted) started(performance.timeOrigin + performance.now()) })
    child.on('error', () => { /* A missing or cancelled helper also emits close. */ })
    child.once('close', () => {
      const m = /^up (\d+) play (\d+)(?: heard (\d+))?$/m.exec(said)
      if (m) timed?.({ up: Number(m[1]), play: Number(m[2]), heard: m[3] ? Number(m[3]) : undefined })
      resolve()
    })
  })
}
