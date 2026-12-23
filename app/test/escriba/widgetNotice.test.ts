import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import type { Meeting } from '../../src/escriba/medicalStore'

type Listener = (meeting: Partial<Meeting>) => void
const seen = vi.hoisted(() => ({ start: (_: unknown) => {}, change: (_: unknown) => {}, stop: (_: unknown) => {}, notices: [] as unknown[] }))
vi.mock('electron', () => ({
  BrowserWindow: class {
    static getAllWindows() { return [] }
    webContents = Object.assign(new EventEmitter(), { send() {}, isLoadingMainFrame: () => false, setBackgroundThrottling() {} })
    getBounds() { return { x: 0, y: 0, width: 400, height: 400 } }
    setBounds() {} setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} setHiddenInMissionControl() {} setIgnoreMouseEvents() {}
    isDestroyed() { return false } isVisible() { return false } on() {} hide() {} showInactive() {} close() {} loadFile() { return Promise.resolve() }
  },
  ipcMain: { on() {}, handle() {} },
  Notification: class {
    static isSupported() { return true }
    constructor(options: unknown) { seen.notices.push(options) }
    show() {} close() {} on() {}
  },
  screen: Object.assign(new EventEmitter(), {
    getCursorScreenPoint: () => ({ x: 0, y: 0 }), getAllDisplays: () => [],
    getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1200, height: 800 } }),
    getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1200, height: 800 } }),
  }),
}))
vi.mock('../../src/main/paths', () => ({ isFake: () => false }))
vi.mock('../../src/main/capture', () => ({ onRecordingEvent() {}, recordingFinished: async () => {} }))
vi.mock('../../src/main/meeting', () => ({
  onMeetingStart: (fn: Listener) => { seen.start = fn as never }, onMeetingChange: (fn: Listener) => { seen.change = fn as never },
  onMeetingStop: (fn: Listener) => { seen.stop = fn as never }, stopSavePending: () => false,
}))
afterEach(() => { seen.notices.length = 0; vi.unstubAllEnvs() })

// A session's title can say who the patient is, and a notification stays on a locked screen.
it.each([[true, ''], [false, 'Ana, control anual']])('the notice that a recording ended leaves out its title when names are hidden (%s)', async (hidden, body) => {
  vi.stubEnv('YOGURT_BACKGROUND', '0'); vi.resetModules()
  const { createWidget } = await import('../../src/main/widget')
  createWidget({ open() {}, stop() {}, foreground: () => false, namesHidden: () => hidden, platform: 'darwin' })
  const session = { id: 's', title: 'Ana, control anual' }
  seen.start({ ...session, startedAt: 0 })
  const ended = { ...session, state: 'stopped', endedAt: 100 }
  seen.stop(ended); seen.change(ended)
  await vi.waitFor(() => expect(seen.notices).toEqual([{ title: 'Meeting captured', body, silent: true }]))
})
