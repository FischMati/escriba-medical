import { execFile, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { helperPath } from '../calendar'

export type FnEvent = 'ready' | 'down' | 'up' | 'cancel' | 'permission' | 'unavailable'

/** AppleFnUsageType is zero for Do Nothing. An unset preference can depend on the keyboard. */
export function fnSystemAction(): Promise<boolean | null> {
  return new Promise(resolve => execFile('/usr/bin/defaults', ['read', 'com.apple.HIToolbox', 'AppleFnUsageType'],
    { timeout: 1200 }, (err, value) => resolve(!err && /^\d+$/.test(value.trim()) ? Number(value) !== 0 : null)))
}

/** a helper telling key edges a line at a time, until its stdin closes */
function watchKeys(args: string[], line: (line: string) => void, closed: (code: number | null) => void = () => {}): () => void {
  const child = spawn(helperPath(), args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
  const lines = createInterface({ input: child.stdout })
  let stopped = false
  lines.on('line', l => { if (!stopped) line(l) })
  child.on('error', () => { /* close also reports a failed spawn */ })
  child.once('close', code => { if (!stopped) closed(code) })
  return () => { stopped = true; lines.close(); child.stdin.end() }
}

/** key: fn, or a right-side modifier (right-shift, right-option, right-command, right-control), held alone */
export function watchFn(event: (edge: FnEvent) => void, key = 'fn'): () => void {
  return watchKeys(['fn-watch', key], line => {
    if (line === 'ready' || line === 'down' || line === 'up' || line === 'cancel') event(line)
  }, code => event(code === 2 ? 'permission' : 'unavailable'))
}

/**
 * Escape's key-downs while a dictation listens, seen but never taken: the app in front still gets the key. A Mac without
 * Accessibility for Yogurt tells none (the helper never asks for it), so the key just goes to the app.
 */
export function watchEscape(pressed: () => void): () => void {
  return watchKeys(['escape-watch'], line => { if (line === 'escape') pressed() })
}
