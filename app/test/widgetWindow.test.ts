import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RecordingIndicator } from '../src/shared/types'
import type { DisplayNotch, WidgetLayout } from '../src/shared/widgetMorph'

type Display = Pick<Electron.Display, 'id' | 'bounds' | 'workArea'>

function display(id: number, x: number, y: number, width: number, height: number): Display {
  const bounds = { x, y, width, height }
  return { id, bounds, workArea: { ...bounds } }
}

const state = vi.hoisted(() => ({
  cursor: { x: 500, y: 400 },
  displayEvents: new Map<string, () => void>(),
  handlers: new Map<string, (...args: any[]) => unknown>(),
  start: null as null | ((meeting: any) => void),
  stop: null as null | ((meeting: any) => void),
  change: null as null | ((meeting: any) => void),
  recording: null as null | ((event: any) => void),
  windows: [] as any[],
  notifications: [] as any[],
  fake: false,
  stopPending: false,
  supported: true,
  finished: vi.fn<() => Promise<void>>(),
  displays: [] as Display[],
}))
function displayAt(x: number) {
  const distance = ({ bounds }: Display) => Math.max(bounds.x - x, x - (bounds.x + bounds.width - 1), 0)
  return state.displays.reduce((a, b) => distance(b) < distance(a) ? b : a)
}
vi.mock('electron', () => ({
  BrowserWindow: class {
    static getAllWindows() { return state.windows }
    bounds: any; options: any; dead = false; listeners = new Map<string, () => void>()
    webContents = Object.assign(new EventEmitter(), { send: vi.fn(), isLoadingMainFrame: vi.fn(() => false), setBackgroundThrottling: vi.fn() })
    constructor(options: any) { this.options = options; this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height }; state.windows.push(this) }
    getBounds() { return { ...this.bounds } }
    setBounds(bounds: any) { this.bounds = bounds }
    setAlwaysOnTop = vi.fn()
    setVisibleOnAllWorkspaces = vi.fn()
    // Electron keeps this flag through level and Space changes; only this call changes it
    hiddenInMissionControl = false
    setHiddenInMissionControl = vi.fn((hidden: boolean) => { this.hiddenInMissionControl = hidden })
    setIgnoreMouseEvents = vi.fn()
    isDestroyed() { return this.dead }
    isVisible() { return false }
    on(name: string, fn: () => void) { this.listeners.set(name, fn) }
    hide = vi.fn()
    showInactive() {}
    destroy() { this.dead = true; this.listeners.get('closed')?.() }
    close() { this.destroy() }
    loadFile() { return Promise.resolve() }
  },
  ipcMain: { on: state.handlers.set.bind(state.handlers), handle: state.handlers.set.bind(state.handlers) },
  Notification: class {
    static isSupported() { return state.supported }
    options: any
    show = vi.fn(); close = vi.fn(); on = vi.fn()
    constructor(options: any) { this.options = options; state.notifications.push(this) }
  },
  screen: {
    getCursorScreenPoint: () => state.cursor,
    on: (name: string, fn: () => void) => state.displayEvents.set(name, fn),
    removeListener: (name: string) => state.displayEvents.delete(name),
    getAllDisplays: () => state.displays,
    getDisplayNearestPoint: (p: { x: number }) => displayAt(p.x),
    getDisplayMatching: (b: { x: number; width: number }) => displayAt(b.x + b.width / 2),
  },
}))
vi.mock('../src/main/paths', () => ({ isFake: () => state.fake }))
vi.mock('../src/main/capture', () => ({ onRecordingEvent: (fn: (event: any) => void) => { state.recording = fn }, recordingFinished: () => state.finished() }))
vi.mock('../src/main/meeting', () => ({
  onMeetingStart: (fn: (meeting: any) => void) => { state.start = fn },
  onMeetingChange: (fn: (meeting: any) => void) => { state.change = fn }, onMeetingStop: (fn: (meeting: any) => void) => { state.stop = fn }, stopSavePending: () => state.stopPending,
}))

const send = (channel: string, ...args: unknown[]) => state.handlers.get(channel)!({ sender: win.webContents }, ...args)
let win: any
const open = vi.fn()
const stop = vi.fn()
const onScreenChanged = vi.fn()
let indicator: RecordingIndicator
let notch: DisplayNotch | null
let foreground: boolean
let widget: ReturnType<typeof import('../src/main/widget').createWidget>
beforeEach(async () => {
  vi.useFakeTimers()
  state.cursor = { x: 500, y: 400 }
  state.displays = [display(1, 0, 0, 1200, 800), display(2, -1000, -200, 1000, 900)]
  vi.stubEnv('YOGURT_BACKGROUND', '0')
  vi.resetModules(); state.handlers.clear(); state.windows.length = 0
  state.notifications.length = 0; state.fake = false; state.stopPending = false; state.supported = true
  state.finished.mockReset().mockResolvedValue(); open.mockReset(); stop.mockReset(); onScreenChanged.mockReset()
  const { createWidget } = await import('../src/main/widget')
  indicator = 'pill'; notch = null; foreground = false
  widget = createWidget({ open, stop, foreground: () => foreground, platform: 'darwin', recordingIndicator: () => indicator, notch: () => notch, onScreenChanged })
  state.start!({ id: 'meeting', title: 'Review', startedAt: 0 })
  win = state.windows[0]
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllEnvs() })

describe('floating recorder placement', () => {
  it('uses one transparent, non-activating window with clicks initially passing through', () => {
    expect(state.windows).toHaveLength(1)
    expect(win.options).toMatchObject({ type: 'panel', transparent: true, frame: false, acceptFirstMouse: true, hasShadow: false, roundedCorners: false, focusable: false })
    expect(win.options.width).toBeGreaterThanOrEqual(340)
    expect(win.options.height).toBeGreaterThanOrEqual(446)
    expect(win.setIgnoreMouseEvents).toHaveBeenCalledWith(true, { forward: true })
    expect(widget.snapshot().bounds).toMatchObject({ width: 79, height: 42 })
  })
  it('uses a tool window on Windows without taking focus', async () => {
    const { createWidget } = await import('../src/main/widget')
    createWidget({ open, stop: vi.fn(), foreground: () => false, windowOs: 'win32', platform: 'win32' })
    state.start!({ id: 'meeting2', title: 'Review', startedAt: 0 })
    expect(state.windows.at(-1).options).toMatchObject({ type: 'toolbar', focusable: false, skipTaskbar: true })
  })
  it('on Linux, never takes keyboard focus: a notification window, not a tool window (#193)', async () => {
    const { createWidget } = await import('../src/main/widget')
    createWidget({ open, stop: vi.fn(), foreground: () => false, windowOs: 'linux', platform: 'linux' })
    state.start!({ id: 'meeting2', title: 'Review', startedAt: 0 })
    expect(state.windows.at(-1).options).toMatchObject({ type: 'notification', focusable: false, skipTaskbar: true })
  })
  it('on Linux, hides a stopped pill and destroys it only once the next recording has its own', async () => {
    // X11: Electron crashes on a window destroyed while the X server still answers about its size (a quick stop)
    const { createWidget } = await import('../src/main/widget')
    const linux = createWidget({ open, stop: vi.fn(), foreground: () => false, platform: 'linux' })
    state.start!({ id: 'first', title: 'Review', startedAt: 0 })
    const first = state.windows.at(-1)
    state.stop!({ id: 'first' })
    expect(first.dead).toBe(false)
    expect(first.hide).toHaveBeenCalled()
    expect(linux.snapshot().bounds).toBeNull()
    state.start!({ id: 'second', title: 'Next', startedAt: 1 })
    const second = state.windows.at(-1)
    expect(second).not.toBe(first)
    expect(first.dead).toBe(true)
    expect(second.dead).toBe(false)
    // the old window's closed event leaves the new one in place
    expect(linux.snapshot().bounds).not.toBeNull()
  })
  it('closes a loaded pill at once on macOS', () => {
    state.stop!({ id: 'meeting' })
    expect(win.dead).toBe(true)
  })
  it('a quick stop hides a still-loading pill and closes only that window when loading ends', () => {
    win.webContents.isLoadingMainFrame.mockReturnValue(true)
    state.stop!({ id: 'meeting' })
    expect(win.dead).toBe(false)
    expect(win.hide).toHaveBeenCalled()
    expect(widget.snapshot().bounds).toBeNull()

    state.start!({ id: 'next', title: 'Next meeting', startedAt: 1 })
    const next = state.windows.at(-1)
    send('widget:open')
    send('widget:stop')
    expect(open).not.toHaveBeenCalled()
    expect(stop).not.toHaveBeenCalled()
    win.webContents.emit('did-stop-loading')
    expect(win.dead).toBe(true)
    expect(next.dead).toBe(false)
    expect(widget.owns(next.webContents)).toBe(true)
  })
  it('moves the surface and pill together and remembers the pill for the next meeting', () => {
    const before = widget.snapshot().bounds!, frame = win.getBounds()
    send('widget:drag', -100, 10); send('widget:drag-end')
    const chosen = widget.snapshot().bounds!
    expect(chosen).toEqual({ ...before, x: before.x - 100, y: before.y + 10 })
    expect(win.getBounds()).toEqual({ ...frame, x: frame.x - 100, y: frame.y + 10 })
    send('widget:size', 118, 42)
    expect(widget.snapshot().bounds).toEqual({ ...chosen, x: chosen.x + chosen.width - 118, width: 118 })
    const resized = widget.snapshot().bounds
    state.stop!({ id: 'meeting' })
    state.start!({ id: 'next', title: 'Next meeting', startedAt: 1 })
    expect(widget.snapshot().bounds).toEqual(resized)
  })
  it.each([42, 180, 390, 446])('drags a %spt surface to every work area edge without moving it on release', async height => {
    const { widgetLayout } = await import('../src/shared/widgetMorph')
    const area = state.displays[0].workArea
    area.y = 24; area.height = 776
    state.displayEvents.get('display-metrics-changed')!()
    const before = widget.snapshot().bounds!, layout = widgetLayout(before, area)
    const surface = { ...(height === 42 ? layout.pill : layout.open), height, radius: 16 }
    send('widget:surface', surface)
    send('widget:pressed', true)
    const frame = win.getBounds()
    send('widget:drag', -100, 10)
    expect(win.getBounds()).toEqual({ ...frame, x: frame.x - 100, y: frame.y + 10 })
    expect(widget.snapshot().bounds).toEqual({ ...before, x: before.x - 100, y: before.y + 10 })
    let previous = { x: before.x - 100, y: before.y + 10 }
    const offset = { x: surface.x - layout.pill.x, y: surface.y - layout.pill.y }
    try {
      for (const target of [
        { x: 500, y: 24 }, { x: 0, y: 24 }, { x: 0, y: 800 - height },
        { x: 1200 - surface.width, y: 800 - height }, { x: 1200 - surface.width, y: 24 },
      ]) {
        const anchor = { x: target.x - offset.x, y: target.y - offset.y }
        send('widget:drag', anchor.x - previous.x, anchor.y - previous.y)
        const next = win.webContents.send.mock.calls.filter(([channel]: [string]) => channel === 'widget:layout').at(-1)[1]
        const visible = { ...surface, x: surface.x + next.pill.x - layout.pill.x, y: surface.y + next.pill.y - layout.pill.y }
        expect(next.bounds.x + visible.x).toBe(target.x)
        expect(next.bounds.y + visible.y).toBe(target.y)
        expect(win.getBounds().x).toBeGreaterThanOrEqual(0)
        expect(win.getBounds().y).toBeGreaterThanOrEqual(24)
        expect(win.getBounds().x + win.getBounds().width).toBeLessThanOrEqual(1200)
        expect(win.getBounds().y + win.getBounds().height).toBeLessThanOrEqual(800)
        send('widget:surface', visible)
        previous = anchor
      }
      const dropped = win.getBounds()
      send('widget:drag-end'); send('widget:pressed', false)
      expect(widget.snapshot().bounds).toEqual({ ...before, ...previous })
      if (height > 42) {
        send('widget:size', 134, 42)
        expect(win.getBounds()).toEqual(dropped)
        expect(widget.snapshot().bounds).toEqual({ ...before, ...previous, x: previous.x + before.width - 134, width: 134 })
      }
      else expect(win.getBounds()).toEqual(widgetLayout({ ...before, ...previous }, area).bounds)
      expect(state.windows).toHaveLength(1)
    } finally { area.y = 0; area.height = 800 }
  })
  it('defers row sizing while pressed and keeps the right edge fixed afterward', () => {
    const before = widget.snapshot().bounds!
    send('widget:pressed', true); send('widget:size', 134, 42)
    expect(widget.snapshot().bounds).toEqual(before)
    send('widget:pressed', false); send('widget:size', 134, 42)
    expect(widget.snapshot().bounds).toEqual({ ...before, x: before.x + before.width - 134, width: 134 })
  })
  it('accepts the new compact width even when the last reported surface was expanded', () => {
    const native = win.getBounds(), initial = widget.snapshot().bounds!
    const right = initial.x + initial.width
    send('widget:surface', { x: 8, y: 8, width: 340, height: 390, radius: 16 })
    for (const width of [79, 128, 79]) {
      send('widget:size', width, 42)
      expect(widget.snapshot().bounds).toEqual({ ...initial, width, x: right - width })
      expect(win.getBounds()).toEqual(native)
    }
  })
  it('restores the normal card after dragging during opening, dropping, closing and reopening', async () => {
    const { widgetLayout, widgetExpanded, WidgetIntent } = await import('../src/shared/widgetMorph')
    const intent = new WidgetIntent()
    intent.enter(0); expect(intent.tick(220)).toBe(true); intent.press()
    const frame = widgetLayout(widget.snapshot().bounds!, state.displays[0].workArea)
    const partial = { ...frame.open, x: frame.open.x + 100, width: 240, height: 180, radius: 16 }
    send('widget:surface', partial); send('widget:pressed', true)
    send('widget:drag', -frame.bounds.x - partial.x, -frame.bounds.y - partial.y)
    const latest = () => win.webContents.send.mock.calls.filter(([channel]: [string]) => channel === 'widget:layout').at(-1)[1]
    expect(widgetExpanded(latest(), false)).toMatchObject({ width: 340, height: 390 })
    send('widget:drag-end'); send('widget:pressed', false)
    intent.release(300, true)
    expect(intent.open).toBe(true)
    expect(widgetExpanded(latest(), false)).toMatchObject({ width: 340, height: 390 })
    // Finish closing, with an unchanged row width, then use the same target on reopen.
    intent.leave(1000); expect(intent.tick(1480)).toBe(false)
    send('widget:surface', { ...latest().pill, radius: 10 })
    send('widget:size', frame.pill.width, 42)
    intent.enter(1500); expect(intent.tick(1720)).toBe(true)
    expect(widgetExpanded(latest(), false)).toMatchObject({ width: 340, height: 390 })
    expect(latest().open.width).toBe(340)
    expect(Math.min(390, latest().open.height)).toBe(390)
    expect(latest().bounds.width).toBeGreaterThanOrEqual(340)
    expect(latest().bounds.height).toBeGreaterThanOrEqual(390)
  })
  it('crosses to a negative-coordinate display with successive small deltas', () => {
    const before = widget.snapshot().bounds!
    send('widget:drag', -before.x, 0)
    for (let n = 0; n < 45; n++) send('widget:drag', -4, -2)
    send('widget:drag-end')
    expect(widget.snapshot().bounds).toMatchObject({ x: -180, y: before.y - 90 })
    expect(win.getBounds().x).toBeGreaterThanOrEqual(-1000)
  })
  it('turns inward at both screen edges without changing the pill anchor', () => {
    send('widget:drag', 9999, 9999); send('widget:drag-end')
    expect(widget.snapshot().bounds).toEqual({ x: 1121, y: 758, width: 79, height: 42 })
    expect(win.getBounds().x + win.getBounds().width).toBe(1200)
    expect(win.getBounds().y + win.getBounds().height).toBe(800)
    send('widget:drag', -9999, -9999); send('widget:drag-end')
    expect(widget.snapshot().bounds).toEqual({ x: -1000, y: -200, width: 79, height: 42 })
    expect(win.getBounds()).toMatchObject({ x: -1000, y: -200 })
  })
  it('refits after display changes and removes its display listeners on stop', () => {
    send('widget:drag', 9999, 9999); send('widget:drag-end')
    const area = state.displays[0].workArea, height = area.height
    try {
      area.height = 300
      state.displayEvents.get('display-metrics-changed')!()
      expect(widget.snapshot().bounds!.y).toBe(258)
      expect(win.getBounds()).toMatchObject({ y: 0, height: 300 })
      state.stop!({ id: 'meeting' })
      expect(state.displayEvents.size).toBe(0)
    } finally { area.height = height }
  })
  it('rejects malformed sizing, hit regions and foreign senders', () => {
    const before = widget.snapshot().bounds
    for (const pair of [[NaN, 1], [1, Infinity], ['2', 3], [1, undefined]]) send('widget:drag', ...pair)
    for (const pair of [[NaN, 42], [601, 42], [0, 0], [118, 400]]) send('widget:size', ...pair)
    state.handlers.get('widget:drag')!({ sender: {} }, 20, 20)
    for (const shape of [null, {}, { x: 0, y: 0, width: 340, height: 400, radius: NaN }]) send('widget:surface', shape)
    expect(widget.snapshot().bounds).toEqual(before)
    expect(win.setIgnoreMouseEvents).toHaveBeenCalledTimes(1)
  })
  it('passes clicks outside the actual rounded surface and keeps pointer capture during a drag', () => {
    const b = win.getBounds(), surface = { x: 20, y: 20, width: 118, height: 42, radius: 10 }
    state.cursor = { x: b.x + 30, y: b.y + 35 }
    send('widget:surface', surface)
    expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false, { forward: true })
    state.cursor = { x: b.x + 20, y: b.y + 20 }
    vi.advanceTimersByTime(16)
    expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(true, { forward: true })
    send('widget:pressed', true)
    expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false, { forward: true })
    send('widget:pressed', false)
    expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(true, { forward: true })
    state.cursor = { x: b.x + 30, y: b.y + 35 }
    vi.advanceTimersByTime(16)
    expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false, { forward: true })
  })
  it('checks the pointer at frame rate only over the window, slowly elsewhere, and not at all while hidden', () => {
    const b = win.getBounds(), surface = { x: 20, y: 20, width: 118, height: 42, radius: 10 }
    state.cursor = { x: b.x - 400, y: b.y - 400 }
    send('widget:surface', surface)
    state.cursor = { x: b.x + 30, y: b.y + 35 }
    vi.advanceTimersByTime(16)
    expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(true, { forward: true })
    vi.advanceTimersByTime(250)
    expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false, { forward: true })
    state.recording!({ t: 'paused', meetingId: 'meeting', paused: true, at: 100 })
    expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(true, { forward: true })
    const calls = win.setIgnoreMouseEvents.mock.calls.length, sent = win.webContents.send.mock.calls.length
    vi.advanceTimersByTime(5000)
    expect(win.setIgnoreMouseEvents.mock.calls.length).toBe(calls)
    expect(win.webContents.send.mock.calls.length).toBe(sent)
  })
  it('keeps the window and anchor through warnings, pause and resume, and forwards live words there', () => {
    const chosen = widget.snapshot().bounds
    state.recording!({ t: 'warn', code: 'no-mic' })
    expect(widget.snapshot().view?.note?.code).toBe('no-mic')
    expect(state.windows).toHaveLength(1)
    state.recording!({ t: 'paused', meetingId: 'meeting', paused: true, at: 100 })
    expect(widget.snapshot().visible).toBe(false)
    expect(win.dead).toBe(false)
    state.recording!({ t: 'paused', meetingId: 'meeting', paused: false, at: 200 })
    expect(widget.snapshot().visible).toBe(true)
    expect(widget.snapshot().bounds).toEqual(chosen)
    widget.transcript('transcript:partial', { text: 'Actual incoming words' })
    expect(win.webContents.send).toHaveBeenCalledWith('transcript:partial', { text: 'Actual incoming words' })
    state.stop!({ id: 'meeting' })
    expect(win.dead).toBe(true)
  })
})

describe('finished meeting notifications', () => {
  const stopped = { id: 'meeting', title: 'Review', state: 'stopped', endedAt: 100 }
  const finish = () => { state.stop!(stopped); state.change!(stopped) }
  it('notifies once after the recording settles, closes the pill, and opens that note on click', async () => {
    let settle!: () => void
    state.finished.mockReturnValue(new Promise<void>((resolve) => { settle = resolve }))
    finish(); finish(); state.change!(stopped)
    expect(widget.snapshot()).toMatchObject({ visible: false, bounds: null, notice: null, view: { kind: 'captured' } })
    expect(win.dead).toBe(true)
    expect(state.notifications).toHaveLength(0)
    settle(); await Promise.resolve()
    expect(state.notifications).toHaveLength(1)
    const notice = state.notifications[0]
    expect(notice.options).toEqual({ title: 'Meeting captured', body: 'Review', silent: true })
    expect(notice.show).toHaveBeenCalledOnce()
    notice.on.mock.calls.find(([name]: [string]) => name === 'click')[1]()
    expect(open).toHaveBeenCalledWith('meeting')
    state.change!({ ...stopped, title: 'New title' })
    await Promise.resolve()
    expect(state.notifications).toHaveLength(1)
  })
  it('leaves out the title when names are hidden', async () => {
    vi.resetModules()
    const { createWidget } = await import('../src/main/widget')
    widget = createWidget({ open, stop: vi.fn(), foreground: () => false, namesHidden: () => true, platform: 'darwin' })
    state.start!({ id: 'meeting', title: 'Review', startedAt: 0 })
    finish(); await Promise.resolve()
    expect(state.notifications.map(notice => notice.options)).toEqual([{ title: 'Meeting captured', body: '', silent: true }])
  })
  it('skips the success banner when the person ended it from the pill, but keeps the in-app notice', async () => {
    send('widget:stop')
    finish(); await Promise.resolve()
    expect(widget.snapshot().notice).toMatchObject({ title: 'Meeting captured', body: 'Review' })
    expect(state.notifications).toHaveLength(0)
  })
  it('skips the success banner when Yogurt was in front, but still warns', async () => {
    vi.resetModules()
    const { createWidget } = await import('../src/main/widget')
    widget = createWidget({ open, stop: vi.fn(), foreground: () => true, platform: 'darwin' })
    state.start!({ id: 'meeting', title: 'Review', startedAt: 0 })
    finish(); await Promise.resolve()
    expect(widget.snapshot().notice).toMatchObject({ title: 'Meeting captured' })
    expect(state.notifications).toHaveLength(0)
    state.start!({ id: 'meeting', title: 'Review', startedAt: 0 })
    state.recording!({ t: 'gave-up' })
    finish(); await Promise.resolve()
    expect(state.notifications).toHaveLength(1)
  })
  it('uses the existing save warning and does not notify again when Retry succeeds', async () => {
    state.stopPending = true
    finish(); await Promise.resolve()
    expect(widget.snapshot().notice?.title).toBe('Recording stopped. Open Escriba Medical to finish saving.')
    expect(widget.snapshot().view?.note?.text).toBe('Recording stopped. Open Escriba Medical to finish saving.')
    state.stopPending = false; state.change!(stopped)
    await Promise.resolve()
    expect(state.notifications).toHaveLength(1)
    expect(widget.snapshot().visible).toBe(false)
    expect(widget.snapshot().view?.note).toBeNull()
  })
  it('uses the existing stopped warning after capture gives up, rather than claiming completion', async () => {
    state.recording!({ t: 'gave-up' })
    finish(); await Promise.resolve()
    expect(widget.snapshot().notice?.title).toBe('Recording stopped. Your notes are safe.')
    expect(state.notifications[0].options.title).not.toBe('Meeting captured')
  })
  it('notifies for each explicit recording session, including finishing a paused or resumed note', async () => {
    state.recording!({ t: 'paused', meetingId: 'meeting', paused: true, at: 50 })
    finish(); await Promise.resolve()
    expect(state.notifications).toHaveLength(1)
    state.start!({ id: 'meeting', title: 'Review', startedAt: 0, resume: { startedAt: 200, capturedMs: 50 } })
    finish(); await Promise.resolve()
    expect(state.notifications).toHaveLength(2)
  })
  it.each(['fake', 'background', 'unsupported'] as const)('does not deliver a native notification in %s mode', async (mode) => {
    if (mode === 'background') {
      vi.stubEnv('YOGURT_BACKGROUND', '1'); vi.resetModules()
      const { createWidget } = await import('../src/main/widget')
      widget = createWidget({ open, stop: vi.fn(), foreground: () => false, platform: 'darwin' })
      state.start!({ id: 'meeting', title: 'Review', startedAt: 0 })
    } else if (mode === 'fake') state.fake = true
    else state.supported = false
    finish(); await Promise.resolve()
    expect(widget.snapshot().notice).toMatchObject({ title: 'Meeting captured', body: 'Review' })
    expect(state.notifications).toHaveLength(0)
  })
  it('does not notify for startup/recovery changes without a recording started in this run', async () => {
    vi.resetModules()
    const { createWidget } = await import('../src/main/widget')
    widget = createWidget({ open, stop: vi.fn(), foreground: () => false, platform: 'darwin' })
    finish(); await Promise.resolve()
    expect(widget.snapshot().notice).toBeNull()
    expect(state.notifications).toHaveLength(0)
  })
})

describe('hidden, the recorder does no work (the audit: its 4/s clock and meter kept running behind the main window)', () => {
  it('is throttled like any hidden window while Yogurt is in front, and runs freely while it floats', async () => {
    let front = true
    const { createWidget } = await import('../src/main/widget')
    const w = createWidget({ open, stop: vi.fn(), foreground: () => front, platform: 'darwin' })
    state.start!({ id: 'meeting3', title: 'Review', startedAt: 0 })
    const win3 = state.windows.at(-1)
    send('widget:size', 79, 42)
    w.visibilityChanged()
    expect(win3.webContents.setBackgroundThrottling).toHaveBeenLastCalledWith(true)
    front = false
    w.visibilityChanged()
    expect(win3.webContents.setBackgroundThrottling).toHaveBeenLastCalledWith(false)
  })
})

it('hides an expanded pill immediately and keeps the note recording and warning active', () => {
  const show = vi.spyOn(win, 'showInactive')
  const hide = vi.spyOn(win, 'hide')
  send('widget:surface', { x: 0, y: 0, width: 310, height: 200, radius: 10 })
  expect(show).toHaveBeenCalled()
  show.mockClear()
  indicator = 'off'; widget.visibilityChanged()
  expect(hide).toHaveBeenCalled()
  state.recording!({ t: 'warn', code: 'falling-behind' })
  expect(widget.snapshot()).toMatchObject({ visible: false, view: { kind: 'recording', note: { text: 'Escriba Medical is falling behind. Some lines may be missing.' } } })
  expect(win.webContents.send).toHaveBeenCalledWith('widget:reset')
  expect(show).not.toHaveBeenCalled()
  expect(state.notifications).toHaveLength(0)
  indicator = 'pill'; widget.visibilityChanged()
  expect(widget.snapshot().visible).toBe(true)
  expect(show).toHaveBeenCalledOnce()
})

describe('on screen, for the menu bar’s timer (Y593: one live timer)', () => {
  it('a pill counts once painted, and not while paused, behind Yogurt, set to Off, or stopped; each change is reported once', () => {
    expect(widget.onScreen()).toBe(false) // shown, but its window waits for the first paint
    send('widget:surface', { x: 0, y: 0, width: 79, height: 42, radius: 10 })
    expect(widget.onScreen()).toBe(true)
    expect(onScreenChanged).toHaveBeenCalledTimes(1)
    widget.visibilityChanged()
    expect(onScreenChanged).toHaveBeenCalledTimes(1)
    state.recording!({ t: 'paused', meetingId: 'meeting', paused: true, at: 100 })
    expect(widget.onScreen()).toBe(false) // the pill hides while paused
    state.recording!({ t: 'paused', meetingId: 'meeting', paused: false, at: 200 })
    expect(widget.onScreen()).toBe(true)
    foreground = true; widget.visibilityChanged()
    expect(widget.onScreen()).toBe(false)
    foreground = false; indicator = 'off'; widget.visibilityChanged()
    expect(widget.onScreen()).toBe(false)
    indicator = 'pill'; widget.visibilityChanged()
    expect(widget.onScreen()).toBe(true)
    expect(onScreenChanged).toHaveBeenCalledTimes(5)
    state.stop!({ id: 'meeting' })
    expect(widget.onScreen()).toBe(false)
    expect(onScreenChanged).toHaveBeenCalledTimes(6)
  })
  it('clicking the pill to open the note takes it off screen at once', () => {
    send('widget:surface', { x: 0, y: 0, width: 79, height: 42, radius: 10 })
    onScreenChanged.mockClear()
    send('widget:open')
    expect(widget.onScreen()).toBe(false)
    expect(onScreenChanged).toHaveBeenCalledOnce()
  })
})

describe('the MacBook notch during a background recording', () => {
  const measured = { displayId: 1, left: 771, right: 956, height: 32 }
  const layout = () => send('widget:layout') as WidgetLayout
  let primary: Display, builtIn: Display, other: Display

  beforeEach(() => {
    state.stop!({ id: 'meeting' })
    primary = display(7, 0, 0, 2560, 1440)
    builtIn = display(1, -1728, 120, 1728, 1117)
    other = display(9, 2560, 0, 1920, 1080)
    state.displays = [primary, other, builtIn]
    indicator = 'notch'; notch = measured
    state.start!({ id: 'sample', title: 'Review', startedAt: Date.now() - 97_000 })
    win = state.windows.at(-1)
  })

  it.each([[1512, 663, 848, 32, 441], [1728, 771, 956, 32, 441], [2056, 918, 1138, 38, 476]])('anchors the wider panel to the camera on a %i pt built-in screen with an external primary', (screenWidth, left, right, height, width) => {
    builtIn.bounds = { ...builtIn.bounds, x: -screenWidth, width: screenWidth }
    builtIn.workArea = { ...builtIn.bounds }
    notch = { ...measured, left, right, height }; widget.visibilityChanged()
    const show = vi.spyOn(win, 'showInactive')
    send('widget:surface', { ...layout().pill, radius: 12, notch: true })
    expect(show).toHaveBeenCalledOnce()
    for (const x of [500, 3000, -500]) {
      state.cursor = { x, y: 400 }; widget.visibilityChanged()
      expect(win.getBounds().width).toBe(width)
      expect(layout().notch).toMatchObject({ x: 128, width: right - left, height })
      expect(win.getBounds().x + layout().notch!.x).toBe(builtIn.bounds.x + left)
      expect(widget.snapshot()).toMatchObject({ visible: true, bounds: { x: builtIn.bounds.x + left - 39, y: 120 } })
    }
    const frame = layout().bounds, expanded = { ...layout().open, radius: 28, notch: true }
    send('widget:surface', expanded)
    for (const [x, y, ignored] of [[1, 12, false], [-1, 12, true], [width - 1, 12, false], [width + 1, 12, true], [1, expanded.height - 1, true]] as const) {
      state.cursor = { x: frame.x + x, y: frame.y + y }; widget.visibilityChanged()
      expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(ignored, { forward: true })
    }
  })

  it('uses the pill when the lid closes and restores the notch when it opens during the same recording', () => {
    state.displays = [primary, other]
    state.displayEvents.get('display-removed')!()
    expect(layout().notch).toBeUndefined() // the helper still has its old measurement
    expect(widget.snapshot()).toMatchObject({ visible: true, view: { meetingId: 'sample', elapsedMs: 97_000 }, workArea: primary.workArea })
    notch = null; widget.visibilityChanged()
    state.recording!({ t: 'paused', meetingId: 'sample', paused: true, at: Date.now() })
    expect(widget.snapshot().visible).toBe(false)
    state.displays.push(builtIn)
    state.displayEvents.get('display-added')!()
    expect(layout().notch).toBeUndefined()
    notch = measured; widget.visibilityChanged()
    expect(layout().notch?.height).toBe(32)
    expect(widget.snapshot()).toMatchObject({ visible: true, view: { meetingId: 'sample', paused: true, elapsedMs: 97_000 }, workArea: builtIn.workArea })
  })

  it('is on screen for the menu bar while paused; with the lid closed the pill stands in and hides while paused', async () => {
    send('widget:surface', { ...layout().pill, radius: 12, notch: true })
    state.recording!({ t: 'paused', meetingId: 'sample', paused: true, at: Date.now() })
    expect(widget.onScreen()).toBe(true)
    state.displays = [primary, other]; notch = null
    state.displayEvents.get('display-removed')!()
    expect(widget.onScreen()).toBe(false)
    state.displays.push(builtIn); notch = measured
    state.displayEvents.get('display-added')!()
    send('widget:surface', { ...layout().pill, radius: 12, notch: true })
    expect(widget.onScreen()).toBe(true)
    // finishing after stop keeps the notch, then it closes
    state.recording!({ t: 'paused', meetingId: 'sample', paused: false, at: Date.now() })
    let finish!: () => void
    state.finished.mockReturnValue(new Promise<void>(resolve => { finish = resolve }))
    state.stop!({ id: 'sample' })
    onScreenChanged.mockClear()
    finish(); await Promise.resolve()
    expect(widget.onScreen()).toBe(false)
    expect(onScreenChanged).toHaveBeenCalledOnce()
  })

  it('follows the built-in screen when an external primary display disconnects and reconnects', () => {
    const cameraX = () => win.getBounds().x + layout().notch!.x
    state.displays = [display(1, 0, 0, 1728, 1117), other]
    state.displayEvents.get('display-removed')!()
    expect(cameraX()).toBe(measured.left)
    expect(win.getBounds().y).toBe(0)
    state.displays = [primary, builtIn, other]
    state.displayEvents.get('display-added')!()
    expect(cameraX()).toBe(builtIn.bounds.x + measured.left)
    expect(win.getBounds().y).toBe(builtIn.bounds.y)
    expect(widget.snapshot().view?.meetingId).toBe('sample')
  })

  it('shows the same panel when switching from Yogurt’s Space to another app’s Space', () => {
    expect(win.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    const frame = win.getBounds()
    foreground = true; widget.visibilityChanged()
    expect(widget.snapshot().visible).toBe(false)
    foreground = false; widget.visibilityChanged()
    expect(widget.snapshot()).toMatchObject({ visible: true, workArea: builtIn.workArea })
    expect(win.getBounds()).toEqual(frame)
  })

  it('stays out of Mission Control as the notch and as the pill, in the same window', () => {
    expect(win.setAlwaysOnTop).toHaveBeenLastCalledWith(true, 'status', 1)
    expect(win.hiddenInMissionControl).toBe(true)
    indicator = 'pill'; widget.visibilityChanged()
    expect(win.setAlwaysOnTop).toHaveBeenLastCalledWith(true, 'floating', 0)
    expect(win.hiddenInMissionControl).toBe(true)
    indicator = 'notch'; widget.visibilityChanged()
    expect(win.setAlwaysOnTop).toHaveBeenLastCalledWith(true, 'status', 1)
    expect(win.hiddenInMissionControl).toBe(true)
    expect(win.setHiddenInMissionControl).not.toHaveBeenCalledWith(false)
    expect(state.windows.at(-1)).toBe(win)
  })

  it('keeps the notch at the screen edge when a full-screen app hides and restores the menu bar', () => {
    expect(win.setAlwaysOnTop).toHaveBeenLastCalledWith(true, 'status', 1)
    expect(win.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, expect.objectContaining({ visibleOnFullScreen: true }))
    send('widget:surface', { ...layout().pill, radius: 12, notch: true })
    win.hide.mockClear()
    for (const menuHeight of [32, 0, 32]) {
      builtIn.workArea = { ...builtIn.bounds, y: builtIn.bounds.y + menuHeight, height: builtIn.bounds.height - menuHeight }
      state.displayEvents.get('display-metrics-changed')!()
      expect(win.getBounds().y).toBe(builtIn.bounds.y)
      expect(layout().notch?.height).toBe(measured.height)
      expect(widget.snapshot().visible).toBe(true)
    }
    expect(win.hide).not.toHaveBeenCalled()
  })

  it('keeps hit testing, mute, pause and finalization on the same recording', async () => {
    const shape = { ...layout().pill, radius: 12, notch: true }
    expect(shape.width).toBe(39 + 185 + 39)
    send('widget:surface', shape)
    expect(widget.snapshot().bounds?.width).toBe(shape.width)
    for (const [offset, ignored] of [[measured.left - 40, true], [measured.left - 38, false], [measured.right + 38, false], [measured.right + 40, true]] as const) {
      state.cursor = { x: builtIn.bounds.x + offset, y: builtIn.bounds.y + 8 }; widget.visibilityChanged()
      expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(ignored, { forward: true })
    }
    state.recording!({ t: 'mic-state', meetingId: 'sample', state: 'off' })
    state.recording!({ t: 'paused', meetingId: 'sample', paused: true, at: Date.now() })
    vi.advanceTimersByTime(1000)
    expect(widget.snapshot()).toMatchObject({ visible: true, view: { meetingId: 'sample', paused: true, micState: 'off', elapsedMs: 97_000 } })
    expect(win.webContents.send).toHaveBeenCalledWith('widget:state', expect.objectContaining({ paused: true, meetingId: 'sample', micState: 'off' }))
    state.recording!({ t: 'paused', meetingId: 'sample', paused: false, at: Date.now() })
    let finish!: () => void
    state.finished.mockReturnValue(new Promise<void>(resolve => { finish = resolve }))
    state.stop!({ id: 'sample' })
    expect(widget.snapshot()).toMatchObject({ visible: true, view: { kind: 'captured', elapsedMs: 97_000 } })
    finish(); await Promise.resolve()
    expect(widget.snapshot().visible).toBe(false)
    expect(win.dead).toBe(true)
  })
})
