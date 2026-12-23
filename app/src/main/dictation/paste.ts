import { execFile } from 'node:child_process'
import { helperPath } from '../calendar'
import { isFake } from '../paths'

/** Push to talk: resolves once one of the shortcut's modifier keys is let go (yogurt-mac / yogurt-system held); at once without any */
export function untilReleased(keys: string, signal: AbortSignal, platform: string = process.platform): Promise<void> {
  if (isFake() || !keys || (platform !== 'darwin' && platform !== 'win32')) return Promise.resolve()
  return new Promise((resolve) => { execFile(helperPath(), ['held', keys], { timeout: 610_000, windowsHide: true, signal }, () => resolve()) })
}
