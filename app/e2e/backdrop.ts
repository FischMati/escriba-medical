import type { ElectronApplication } from '@playwright/test'

export const closeBackdrop = (app: ElectronApplication, id: number) =>
  app.evaluate(async ({ BrowserWindow }, id) => {
    const window = BrowserWindow.fromId(id)
    if (!window) return
    // Deliver visibility changes before teardown; forced destruction can race the native hide event.
    window.hide()
    await new Promise<void>(resolve => setImmediate(resolve))
    if (window.isDestroyed()) return
    await new Promise<void>(resolve => {
      window.once('closed', () => resolve())
      window.close()
    })
  }, id)
