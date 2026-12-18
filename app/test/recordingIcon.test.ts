import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import type { RecordingIndicator } from '../src/shared/types'

const state = vi.hoisted(() => ({
  meeting: null as { id: string } | null, paused: false, change: () => {}, event: (_e: { t: string }) => {}, language: () => {},
  app: { isPackaged: false, dock: { setIcon: vi.fn() } },
  createImage: vi.fn((path: string) => ({ path, isEmpty: (): boolean => false })),
}))
vi.mock('electron', () => ({ app: state.app, nativeImage: { createFromPath: state.createImage } }))
vi.mock('../src/main/meeting', () => ({ activeMeeting: () => state.meeting, onMeetingChange: (fn: () => void) => { state.change = fn } }))
vi.mock('../src/main/capture', () => ({ recordingPaused: () => state.paused, onRecordingEvent: (fn: typeof state.event) => { state.event = fn } }))
vi.mock('../src/shared/i18n', async original => ({ ...await original<typeof import('../src/shared/i18n')>(), onLanguage: (fn: () => void) => { state.language = fn } }))
import { setLanguage, t } from '../src/shared/i18n'
import { hookRecordingIcon } from '../src/main/recordingIcon'

const window = () => ({ isDestroyed: vi.fn(() => false), setOverlayIcon: vi.fn() })
const basename = (path: string) => path.split(/[\\/]/).at(-1)
beforeEach(() => {
  vi.clearAllMocks()
  state.meeting = null; state.paused = false; state.app.isPackaged = false
  state.change = () => {}; state.event = () => {}; state.language = () => {}
})
afterEach(() => { vi.restoreAllMocks(); setLanguage('en') })

const hook = (os = 'darwin', indicator: () => RecordingIndicator = () => 'off', win?: ReturnType<typeof window>, show = true) =>
  hookRecordingIcon({ os, indicator, window: () => win as unknown as BrowserWindow | undefined, show })

it('sets B1 when a recording starts with Off and restores the app icon on stop', () => {
  hook()
  expect(state.app.dock.setIcon).not.toHaveBeenCalled()
  state.meeting = { id: 'meeting' }; state.change()
  expect(basename(state.app.dock.setIcon.mock.lastCall![0].path)).toBe('dock-recording.png')
  state.change() // Unrelated meeting metadata must not redraw the Dock.
  expect(state.app.dock.setIcon).toHaveBeenCalledTimes(1)
  state.meeting = null; state.change()
  expect(basename(state.app.dock.setIcon.mock.lastCall![0].path)).toBe('512x512.png')
})

it('clears on pause, restores on resume, and keeps the mark when only the microphone is muted', () => {
  state.meeting = { id: 'meeting' }
  hook()
  state.event({ t: 'mic-state' }); state.event({ t: 'level' })
  expect(state.app.dock.setIcon).toHaveBeenCalledTimes(1)
  state.paused = true; state.event({ t: 'paused' })
  expect(basename(state.app.dock.setIcon.mock.lastCall![0].path)).toBe('512x512.png')
  state.paused = false; state.event({ t: 'paused' })
  expect(basename(state.app.dock.setIcon.mock.lastCall![0].path)).toBe('dock-recording.png')
  expect(state.createImage).toHaveBeenCalledTimes(2)
})

it.each(['pill', 'notch'] as const)('follows indicator changes during an active recording and clears on %s', choice => {
  state.meeting = { id: 'meeting' }
  let indicator: RecordingIndicator = 'pill'
  const refresh = hook('darwin', () => indicator)
  indicator = 'notch'; refresh()
  expect(state.app.dock.setIcon).not.toHaveBeenCalled()
  indicator = 'off'; refresh()
  expect(basename(state.app.dock.setIcon.mock.lastCall![0].path)).toBe('dock-recording.png')
  indicator = choice; refresh()
  expect(basename(state.app.dock.setIcon.mock.lastCall![0].path)).toBe('512x512.png')
})

it('does not mark an already paused recording on startup', () => {
  state.meeting = { id: 'meeting' }; state.paused = true
  hook()
  expect(state.app.dock.setIcon).not.toHaveBeenCalled()
  state.paused = false; state.event({ t: 'paused' })
  expect(state.app.dock.setIcon).toHaveBeenCalledOnce()
})

it('uses the packaged assets for both recording and restoring the Dock icon', () => {
  const previous = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
  Object.defineProperty(process, 'resourcesPath', { value: '/yogurt/Resources', configurable: true })
  try {
    state.app.isPackaged = true; state.meeting = { id: 'meeting' }
    hook()
    expect(state.createImage).toHaveBeenLastCalledWith(expect.stringMatching(/Resources[\\/]dock-recording\.png$/))
    state.meeting = null; state.change()
    expect(state.createImage).toHaveBeenLastCalledWith(expect.stringMatching(/Resources[\\/]dock\.png$/))
  } finally {
    if (previous) Object.defineProperty(process, 'resourcesPath', previous)
    else Reflect.deleteProperty(process, 'resourcesPath')
  }
})

it('sets the Windows overlay with its accessible label and clears it on pause and stop', () => {
  const win = window()
  hook('win32', () => 'off', win)
  expect(win.setOverlayIcon).toHaveBeenLastCalledWith(null, '')
  state.meeting = { id: 'meeting' }; state.change()
  expect(basename(win.setOverlayIcon.mock.lastCall![0].path)).toBe('recording-overlay.png')
  expect(win.setOverlayIcon.mock.lastCall![1]).toBe('Escriba Medical is recording')
  state.paused = true; state.event({ t: 'paused' })
  expect(win.setOverlayIcon).toHaveBeenLastCalledWith(null, '')
  state.paused = false; state.event({ t: 'paused' })
  expect(win.setOverlayIcon.mock.lastCall![0]).not.toBeNull()
  state.meeting = null; state.change()
  expect(win.setOverlayIcon).toHaveBeenLastCalledWith(null, '')
  expect(state.app.dock.setIcon).not.toHaveBeenCalled()
})

it('restores the Windows overlay on window recreation/show and refreshes its translated label', () => {
  let win: ReturnType<typeof window> | undefined
  state.meeting = { id: 'meeting' }
  const refresh = hookRecordingIcon({ os: 'win32', show: true, indicator: () => 'off', window: () => win as unknown as BrowserWindow | undefined })
  win = window(); refresh()
  expect(win.setOverlayIcon.mock.lastCall![1]).toBe('Escriba Medical is recording')
  win.isDestroyed.mockReturnValue(true); refresh()
  expect(win.setOverlayIcon).toHaveBeenCalledOnce()
  win = window(); refresh(); refresh()
  expect(win.setOverlayIcon).toHaveBeenCalledTimes(2)
  setLanguage('fr'); state.language()
  expect(win.setOverlayIcon.mock.lastCall![1]).toBe(t('Yogurt is recording'))
  expect(win.setOverlayIcon.mock.lastCall![1]).not.toBe('Escriba Medical is recording')
  expect(state.createImage).toHaveBeenCalledOnce()
})

it('clears the Windows overlay when Pill is selected during a recording', () => {
  const win = window()
  state.meeting = { id: 'meeting' }
  let indicator: RecordingIndicator = 'off'
  const refresh = hook('win32', () => indicator, win)
  expect(win.setOverlayIcon.mock.lastCall![0]).not.toBeNull()
  indicator = 'pill'; refresh()
  expect(win.setOverlayIcon).toHaveBeenLastCalledWith(null, '')
})

it.each(['darwin', 'win32', 'linux'])('does not touch native icons in background mode on %s', os => {
  state.meeting = { id: 'meeting' }
  const win = window()
  hook(os, () => 'off', win, false)()
  state.change(); state.event({ t: 'paused' }); state.language()
  expect(state.createImage).not.toHaveBeenCalled()
  expect(win.setOverlayIcon).not.toHaveBeenCalled()
  expect(state.app.dock.setIcon).not.toHaveBeenCalled()
})

it('keeps Linux unchanged', () => {
  state.meeting = { id: 'meeting' }
  const win = window()
  hook('linux', () => 'off', win)()
  expect(state.createImage).not.toHaveBeenCalled()
  expect(win.setOverlayIcon).not.toHaveBeenCalled()
})

it('reports an unreadable icon without disturbing capture, then retries the update', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  state.createImage.mockReturnValueOnce({ path: 'missing', isEmpty: () => true })
  state.meeting = { id: 'meeting' }
  expect(() => hook()).not.toThrow()
  expect(console.error).toHaveBeenCalledWith('Recording icon update failed', expect.any(Error))
  expect(state.app.dock.setIcon).not.toHaveBeenCalled()
  state.change()
  expect(state.app.dock.setIcon).toHaveBeenCalledOnce()
})

it('retries a rejected native Dock update without caching the failed state', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  state.app.dock.setIcon.mockImplementationOnce(() => { throw new Error('Dock unavailable') })
  state.meeting = { id: 'meeting' }
  expect(() => hook()).not.toThrow()
  state.change()
  expect(state.app.dock.setIcon).toHaveBeenCalledTimes(2)
})
