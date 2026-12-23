import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hookPreferences } from '../src/main/preferences'
import { loadSettings, updateSettings } from '../src/main/settings'

const handlers = vi.hoisted(() => new Map<string, Function>())
vi.mock('electron', () => ({ app: { getPreferredSystemLanguages: () => ['en-US'] },
  ipcMain: { handle: (channel: string, fn: Function) => handlers.set(channel, fn) }, BrowserWindow: {}, nativeTheme: {} }))
let dir: string
afterEach(() => { rmSync(dir, { recursive: true, force: true }); handlers.clear() })

it('defaults to detection on, persists off across launches and only signals successful changes', () => {
  dir = mkdtempSync(join(tmpdir(), 'yogurt-prefs-'))
  const file = join(dir, 'settings.json')
  const deps = { file, permissions: {} as Parameters<typeof hookPreferences>[0]['permissions'], ask: false,
    setLogin: vi.fn(), setTrayVisible: vi.fn(), setShowNextMeeting: vi.fn(), setDockVisible: vi.fn(),
    loginOn: () => false, macName: () => '', relaunch: () => false }
  const changed = vi.fn()
  const { read } = hookPreferences({ ...deps, detectionChanged: changed })
  const set = (on: unknown) => handlers.get('settings:detect-meetings')!({}, on)
  expect(read().detectMeetingsAutomatically).toBe(true)
  set('false')
  set(true)
  expect(changed).not.toHaveBeenCalled()
  set(false)
  expect(changed).toHaveBeenCalledWith(false)
  expect(loadSettings(file)).toEqual({ detectMeetingsAutomatically: false })
  const reopened = hookPreferences({ ...deps, detectionChanged: changed })
  expect(reopened.read().detectMeetingsAutomatically).toBe(false)
  set(true)
  expect(changed.mock.calls).toEqual([[false], [true]])
  expect(loadSettings(file)).toEqual({})
})

it('migrates the boolean, validates timing values and keeps the old settings API working', () => {
  dir = mkdtempSync(join(tmpdir(), 'yogurt-prefs-'))
  const file = join(dir, 'settings.json')
  const deps = { file, permissions: {} as Parameters<typeof hookPreferences>[0]['permissions'], ask: false,
    setLogin: vi.fn(), setTrayVisible: vi.fn(), setShowNextMeeting: vi.fn(), setDockVisible: vi.fn(),
    loginOn: () => false, macName: () => '', relaunch: () => false }
  const prefs = hookPreferences(deps)
  expect(prefs.read()).toMatchObject({ liveTranscript: true, transcriptionTiming: 'live', summaryTiming: 'after-call' })
  updateSettings(file, { liveTranscript: false })
  expect(prefs.read()).toMatchObject({ liveTranscript: false, transcriptionTiming: 'after-call' })
  for (const value of [null, true, 'later', {}]) {
    expect(prefs.setTranscriptionTiming(value)).toBe(false)
    expect(prefs.setSummaryTiming(value)).toBe(false)
  }
  prefs.setTranscriptionTiming('manual');prefs.setSummaryTiming('manual')
  expect(hookPreferences(deps).read()).toMatchObject({ liveTranscript: false, transcriptionTiming: 'manual', summaryTiming: 'manual' })
  expect(loadSettings(file).liveTranscript).toBe(false)
  handlers.get('settings:live-transcript')!({}, true)
  expect(prefs.read()).toMatchObject({ liveTranscript: true, transcriptionTiming: 'live', summaryTiming: 'manual' })
  handlers.get('settings:live-transcript')!({}, false)
  expect(prefs.read().transcriptionTiming).toBe('after-call')
})

it('migrates detection without opting anyone into advance reminders and validates the new mode', async () => {
  dir = mkdtempSync(join(tmpdir(), 'yogurt-prefs-'))
  const file = join(dir, 'settings.json'), changed = vi.fn()
  const { read } = hookPreferences({ file, permissions: { request: vi.fn(async () => 'granted') } as unknown as Parameters<typeof hookPreferences>[0]['permissions'], ask: false,
    setLogin: vi.fn(), setTrayVisible: vi.fn(), setShowNextMeeting: vi.fn(), setDockVisible: vi.fn(), detectionChanged: changed,
    loginOn: () => false, macName: () => '', relaunch: () => false })
  expect(read().meetingReminders).toBe('on-call')
  updateSettings(file, { detectMeetingsAutomatically: false })
  expect(read().meetingReminders).toBe('off')
  const set = (value: unknown) => handlers.get('settings:meeting-reminders')!({}, value)
  for (const value of [true, null, {}, 'before', '']) set(value)
  expect(read().meetingReminders).toBe('off')
  expect(changed).not.toHaveBeenCalled()
  await set('before-calendar')
  expect(read()).toMatchObject({ meetingReminders: 'before-calendar', detectMeetingsAutomatically: true })
  expect(loadSettings(file).meetingReminders).toBe('before-calendar')
  set('on-call')
  expect(changed.mock.calls).toEqual([[true], [true]])
  set('off')
  expect(read()).toMatchObject({ meetingReminders: 'off', detectMeetingsAutomatically: false })
  handlers.get('settings:detect-meetings')!({}, true)
  expect(read().meetingReminders).toBe('on-call')
})

it('asks for notification permission when switching to advance reminders and still saves a denied choice', async () => {
  dir = mkdtempSync(join(tmpdir(), 'yogurt-prefs-'))
  const file = join(dir, 'settings.json'), request = vi.fn(async () => 'denied'), changed = vi.fn()
  const { read } = hookPreferences({ file, permissions: { request } as unknown as Parameters<typeof hookPreferences>[0]['permissions'], ask: false,
    setLogin: vi.fn(), setTrayVisible: vi.fn(), setShowNextMeeting: vi.fn(), setDockVisible: vi.fn(), detectionChanged: changed,
    loginOn: () => false, macName: () => '', relaunch: () => false })
  const set = (value: unknown) => handlers.get('settings:meeting-reminders')!({}, value)
  await set('invalid'); await set('off'); await set('on-call')
  expect(request).not.toHaveBeenCalled()
  const saving = set('before-calendar')
  expect(request).toHaveBeenCalledExactlyOnceWith('notifications')
  expect(read().meetingReminders).toBe('on-call')
  await saving
  expect(read().meetingReminders).toBe('before-calendar')
  await set('before-calendar')
  expect(request).toHaveBeenCalledOnce()
})

it.each(['off', 'on-call', 'legacy'] as const)('does not overwrite a later %s choice when a permission prompt finishes', async choice => {
  dir = mkdtempSync(join(tmpdir(), 'yogurt-prefs-'))
  let resolve!: (access: string) => void
  const request = () => new Promise<string>(done => { resolve = done })
  const { read } = hookPreferences({ file: join(dir, 'settings.json'), permissions: { request } as unknown as Parameters<typeof hookPreferences>[0]['permissions'], ask: false,
    setLogin: vi.fn(), setTrayVisible: vi.fn(), setShowNextMeeting: vi.fn(), setDockVisible: vi.fn(),
    loginOn: () => false, macName: () => '', relaunch: () => false })
  const set = (value: unknown) => handlers.get('settings:meeting-reminders')!({}, value)
  const waiting = set('before-calendar')
  if (choice === 'legacy') handlers.get('settings:detect-meetings')!({}, false)
  else await set(choice)
  resolve('granted'); await waiting
  expect(read().meetingReminders).toBe(choice === 'on-call' ? 'on-call' : 'off')
})

it.each(['darwin', 'win32', 'linux'])('defaults capture protection off and validates changes on %s', os => {
  dir = mkdtempSync(join(tmpdir(), 'yogurt-prefs-'))
  const file = join(dir, 'settings.json'), changed = vi.fn()
  const deps = { os, file, permissions: {} as Parameters<typeof hookPreferences>[0]['permissions'], ask: false,
    setLogin: vi.fn(), setTrayVisible: vi.fn(), setShowNextMeeting: vi.fn(), setDockVisible: vi.fn(),
    loginOn: () => false, macName: () => '', relaunch: () => false, hideWhenSharingChanged: changed }
  const { read } = hookPreferences(deps)
  const set = (on: unknown) => handlers.get('settings:hide-when-sharing')!({}, on)
  expect(read().hideWhenSharing).toBe(false)
  set('true')
  expect(changed).not.toHaveBeenCalled()
  set(true)
  if (os === 'linux') {
    expect(changed).not.toHaveBeenCalled()
    expect(loadSettings(file)).toEqual({})
    updateSettings(file, { hideWhenSharing: true })
    expect(read().hideWhenSharing).toBe(false)
    return
  }
  expect(changed).toHaveBeenCalledExactlyOnceWith(true)
  expect(loadSettings(file)).toEqual({ hideWhenSharing: true })
  expect(hookPreferences(deps).read().hideWhenSharing).toBe(true)
  set(false)
  expect(changed).toHaveBeenLastCalledWith(false)
  expect(loadSettings(file)).toEqual({})
})
