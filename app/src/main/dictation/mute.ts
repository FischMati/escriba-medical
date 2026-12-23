import { spawn } from 'node:child_process'
import { audioHelperPath } from '../capture'

/** no "muting" this long after the helper starts: dictation goes on as with muting off */
export const MUTE_WAIT_MS = 1000
/**
 * After "muting", the speakers still play what they already had, into the mic, and the mic's packets are stamped a
 * little late. ponytail: fixed for built-in speakers; Bluetooth or AirPlay run longer, so if other apps still leak in
 * there, have the helper report its output's latency.
 */
export const SPEAKER_TAIL_MS = 150

/**
 * Every other app silent until the returned stop is called (yogurt-audio mute-others; Yogurt's own sounds still play).
 * The helper mutes only when System Audio Recording is already allowed and never asks; the mute ends with the helper.
 * It says "muting" once other apps are silent, and each problem on stderr. `ready` is called once: true when the mic no
 * longer hears other apps, false when they won't be muted (no permission, the helper failed, too slow, or stopped).
 * Too slow, the helper keeps going: other apps may still go quiet a moment later.
 */
export function muteOtherAudio(ready?: (muted: boolean) => void): () => void {
  const startedAt = Date.now()
  const child = spawn(audioHelperPath(), ['mute-others'], { stdio: ['pipe', 'pipe', 'pipe'] })
  let said = false
  const settle = (muted: boolean) => { if (said) return; said = true; clearTimeout(timer); ready?.(muted) }
  let timer = setTimeout(() => { console.warn('DICTATION mute-slow'); settle(false) }, MUTE_WAIT_MS)
  child.on('error', () => { console.warn('DICTATION mute-unavailable'); settle(false) })
  child.on('exit', () => settle(false))
  child.stdout?.on('data', (line: Buffer) => {
    console.info(`DICTATION ${String(line).trim()} after ${Date.now() - startedAt} ms`)
    if (said || !String(line).includes('muting')) return
    clearTimeout(timer)
    timer = setTimeout(() => settle(true), SPEAKER_TAIL_MS)
  })
  child.stderr?.on('data', (line: Buffer) => console.warn(`DICTATION ${String(line).trim()}`))
  return () => { settle(false); child.kill() }
}
