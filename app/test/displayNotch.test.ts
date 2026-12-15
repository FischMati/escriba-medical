import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { app, powerMonitor, screen } from 'electron'
import { watchDisplayNotch } from '../src/main/displayNotch'
import { runHelper } from '../src/main/calendar'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: new EventEmitter(), powerMonitor: new EventEmitter(),
    screen: Object.assign(new EventEmitter(), { getAllDisplays: vi.fn() }),
  }
})
vi.mock('../src/main/calendar', () => ({ runHelper: vi.fn() }))

const events = screen as EventEmitter
const power = powerMonitor as EventEmitter
const measured = { displayId: 1, left: 663, right: 848, height: 32 }
const run = vi.mocked(runHelper)
function displays(width = 1512) {
  vi.mocked(screen.getAllDisplays).mockReturnValue([{
    id: 1, bounds: { width, height: 982 }, rotation: 0, scaleFactor: 2, internal: true,
  } as Electron.Display])
}
function metrics(...names: string[]) {
  events.emit('display-metrics-changed', {}, {}, names)
}
beforeEach(() => {
  vi.useFakeTimers()
  displays()
  run.mockReset().mockResolvedValue(measured)
})
afterEach(() => {
  app.emit('will-quit')
  events.removeAllListeners()
  power.removeAllListeners()
  vi.useRealTimers()
})

it('ignores 1443 repeated display updates and work-area changes over four minutes', async () => {
  const changed = vi.fn()
  watchDisplayNotch(changed)
  await vi.advanceTimersByTimeAsync(0)
  for (let i = 0; i < 1443; i++) {
    metrics(i % 2 ? 'workArea' : 'bounds')
    await vi.advanceTimersByTimeAsync(170)
  }
  await vi.advanceTimersByTimeAsync(6000)
  expect(run).toHaveBeenCalledTimes(1)
  expect(run).toHaveBeenCalledWith(['display-notch'])
  expect(changed.mock.calls).toEqual([[measured]])
})

it('coalesces a burst, reads the final geometry, and ignores unchanged results', async () => {
  const changed = vi.fn()
  watchDisplayNotch(changed)
  await vi.advanceTimersByTimeAsync(6000)
  for (let i = 0; i < 169; i++) {
    displays(1600 + i)
    metrics('bounds', 'scaleFactor')
    await vi.advanceTimersByTimeAsync(10)
  }
  expect(run).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(6000)
  expect(run).toHaveBeenCalledTimes(2)
  expect(changed).toHaveBeenCalledTimes(1)
})

it('bounds process starts even if geometry keeps changing for 12 seconds', async () => {
  watchDisplayNotch(vi.fn())
  for (let i = 0; i < 169; i++) {
    displays(1700 + i)
    metrics('bounds')
    await vi.advanceTimersByTimeAsync(71)
  }
  expect(run.mock.calls.length).toBeLessThanOrEqual(3)
  await vi.advanceTimersByTimeAsync(6000)
  expect(run.mock.calls.length).toBeLessThanOrEqual(4)
  expect(run.mock.calls.length).toBeGreaterThan(1)
})

it('serializes probes, rejects stale results and refreshes after disconnect, wake and reconnect', async () => {
  let finish!: (value: unknown) => void
  run.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const changed = vi.fn()
  watchDisplayNotch(changed)
  for (let i = 0; i < 100; i++) events.emit('display-removed')
  await vi.advanceTimersByTimeAsync(15_000)
  expect(run).toHaveBeenCalledTimes(1)
  run.mockRejectedValueOnce(new Error('display unavailable'))
  finish(measured)
  await vi.advanceTimersByTimeAsync(6000)
  expect(run).toHaveBeenCalledTimes(2)
  expect(changed.mock.calls).toEqual([[null]])
  power.emit('resume')
  await vi.advanceTimersByTimeAsync(6000)
  expect(changed).toHaveBeenLastCalledWith(measured)
  run.mockResolvedValueOnce({ ...measured, right: 662 })
  events.emit('display-added')
  await vi.advanceTimersByTimeAsync(6000)
  expect(changed).toHaveBeenLastCalledWith(null)
  expect(run).toHaveBeenCalledTimes(4)
})

it('discards a stale result during a resolution change and releases all listeners at quit', async () => {
  const changed = vi.fn()
  let finish!: (value: unknown) => void
  run.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  watchDisplayNotch(changed)
  displays(2000)
  metrics('bounds')
  finish({ ...measured, left: 123 })
  await vi.advanceTimersByTimeAsync(6000)
  expect(changed.mock.calls).toEqual([[measured]])
  for (let i = 0; i < 15; i++) power.emit('resume')
  app.emit('will-quit')
  expect(events.listenerCount('display-metrics-changed')).toBe(0)
  expect(events.listenerCount('display-added')).toBe(0)
  expect(events.listenerCount('display-removed')).toBe(0)
  expect(power.listenerCount('resume')).toBe(0)
  await vi.advanceTimersByTimeAsync(6000)
  expect(run).toHaveBeenCalledTimes(2)
})

it('does not publish or launch another helper after quitting during a probe', async () => {
  const changed = vi.fn()
  watchDisplayNotch(changed)
  power.emit('resume')
  app.emit('will-quit')
  await vi.advanceTimersByTimeAsync(6000)
  expect(changed).not.toHaveBeenCalled()
  expect(run).toHaveBeenCalledTimes(1)
})
