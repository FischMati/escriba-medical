import { EventEmitter } from 'node:events'
import type { ElectronApplication } from '@playwright/test'
import { expect, it, vi } from 'vitest'
import { closeBackdrop } from '../e2e/backdrop'

function application(window: unknown) {
  return { evaluate: (fn: (electron: typeof import('electron'), id: number) => unknown, id: number) =>
    fn({ BrowserWindow: { fromId: () => window } } as unknown as typeof import('electron'), id),
  } as ElectronApplication
}

it('delivers backdrop visibility changes while it is alive, then waits for a normal close', async () => {
  let visible = true, visibilityPending = false, closed = false
  const window = Object.assign(new EventEmitter(), {
    isDestroyed: () => closed,
    hide: vi.fn(() => {
      visible = false; visibilityPending = true
      setImmediate(() => { expect(closed).toBe(false); visibilityPending = false })
    }),
    close: vi.fn(() => {
      expect(visible || visibilityPending).toBe(false)
      setImmediate(() => { closed = true; window.emit('closed') })
    }),
    destroy: vi.fn(() => { throw new Error('visibility callback used a destroyed window') }),
  })
  await closeBackdrop(application(window), 1)
  expect(window.hide).toHaveBeenCalledOnce()
  expect(window.close).toHaveBeenCalledOnce()
  expect(window.destroy).not.toHaveBeenCalled()
  expect(closed).toBe(true)
})

it('allows cleanup to be called again after the backdrop is gone', async () => {
  await closeBackdrop(application(null), 1)
})

it('does not hide a native cleanup error', async () => {
  const window = { isDestroyed: () => false, hide: () => { throw new Error('native hide failed') } }
  await expect(async () => closeBackdrop(application(window), 1)).rejects.toThrow('native hide failed')
})
