import { app, powerMonitor, screen } from 'electron'
import type { DisplayNotch } from '../shared/widgetMorph'
import { runHelper } from './calendar'

const SETTLE_MS = 350
const MAX_BURST_MS = 2000
const MIN_INTERVAL_MS = 5000

// The notch uses screen-local points. Moving a display, the Dock or a menu
// bar doesn't change it. Read the geometry once per burst, not per event.
function geometry() {
  return screen.getAllDisplays().map(d =>
    [d.id, d.internal, d.bounds.width, d.bounds.height, d.scaleFactor, d.rotation].join(':')
  ).sort().join('|')
}

function validNotch(result: unknown): DisplayNotch | null {
  const { displayId, left, right, height } = (result ?? {}) as Partial<DisplayNotch>
  return typeof displayId === 'number' && Number.isInteger(displayId) &&
    typeof left === 'number' && Number.isFinite(left) && left >= 0 &&
    typeof right === 'number' && Number.isFinite(right) && right > left &&
    typeof height === 'number' && Number.isFinite(height) && height > 0 ? { displayId, left, right, height } : null
}

export function watchDisplayNotch(changed: (notch: DisplayNotch | null) => void) {
  let stopped = false, running = false, force = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let pendingSince: number | undefined
  let nextAllowed = 0
  let measured: string | undefined
  let previous: DisplayNotch | null | undefined

  // One timer and one in-flight probe at most. A slow helper never causes
  // another process to start in parallel, even across sleep and wake.
  function schedule() {
    if (stopped) return
    const now = performance.now()
    pendingSince ??= now
    if (running) return
    if (timer) clearTimeout(timer)
    const due = Math.max(nextAllowed, Math.min(now + SETTLE_MS, pendingSince + MAX_BURST_MS))
    timer = setTimeout(probe, Math.max(0, due - now))
  }
  function refresh() { force = true; schedule() }
  function metrics(_event: unknown, _display: unknown, keys?: string[]) {
    if (keys?.length && keys.every(k => k === 'workArea')) return
    schedule()
  }
  async function probe() {
    timer = undefined
    pendingSince = undefined
    if (stopped) return
    const key = geometry()
    if (!force && measured === key) return
    force = false
    running = true
    nextAllowed = performance.now() + MIN_INTERVAL_MS
    try {
      const notch = validNotch(await runHelper(['display-notch']).catch(() => null))
      if (stopped) return
      if (force || key !== geometry()) {
        pendingSince ??= performance.now()
        return
      }
      measured = key
      if (previous !== undefined && previous?.displayId === notch?.displayId &&
          previous?.left === notch?.left && previous?.right === notch?.right && previous?.height === notch?.height) return
      previous = notch
      changed(notch)
    } finally {
      running = false
      if (pendingSince !== undefined) schedule()
    }
  }
  function stop() {
    stopped = true
    if (timer) clearTimeout(timer)
    screen.removeListener('display-added', refresh)
    screen.removeListener('display-removed', refresh)
    screen.removeListener('display-metrics-changed', metrics)
    powerMonitor.removeListener('resume', refresh)
    app.removeListener('will-quit', stop)
  }
  screen.on('display-added', refresh)
  screen.on('display-removed', refresh)
  screen.on('display-metrics-changed', metrics)
  powerMonitor.on('resume', refresh)
  app.once('will-quit', stop)
  void probe()
  return stop
}
