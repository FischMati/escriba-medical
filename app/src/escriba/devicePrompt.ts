import { execFile } from 'node:child_process'
import { dirname, join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { bridgeAddonPath } from './bridge'

export function devicePrompt(window?: BrowserWindow) {
  const win = process.platform === 'win32'
  if ((!win && process.platform !== 'darwin') || window?.isDestroyed()) return Promise.resolve(false)
  const helper = join(dirname(bridgeAddonPath()), win ? 'escriba-unlock.exe' : 'escriba-unlock')
  const args = [window ? 'verify' : 'available']
  if (win && window) args.push(window.getNativeWindowHandle().readBigUInt64LE().toString())
  return new Promise<boolean>(resolve => {
    execFile(helper, args, { windowsHide: true, timeout: window ? 60_000 : 6_000 }, error => {
      resolve(!error && !window?.isDestroyed())
    })
  })
}
