import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ meeting: null as null | { id: string; title: string; eventId?: string | null }, paused: false, change: () => {}, recording: (_e: { t: string; code?: string }) => {}, language: () => {}, quit: () => {}, trays: [] as any[] }))
vi.mock('electron', () => ({
  app: { quit: vi.fn(), on: vi.fn((event: string, fn: () => void) => { if (event === 'will-quit') state.quit = fn }), getSystemLocale: vi.fn(() => 'en-US') },
  systemPreferences: { getUserDefault: vi.fn(() => false) },
  powerMonitor: { on: vi.fn(), off: vi.fn() },
  Menu: { buildFromTemplate: (items: unknown) => items },
  nativeTheme: { get shouldUseDarkColors() { return false }, on: vi.fn(), off: vi.fn() },
  nativeImage: { createFromPath: (path: string) => ({ path, setTemplateImage: vi.fn() }) },
  Tray: class {
    on = vi.fn()
    destroy = vi.fn()
    setContextMenu = vi.fn()
    setTitle = vi.fn()
    setToolTip = vi.fn()
    setImage = vi.fn()
    image: any
    constructor(image: any) { this.image = image; state.trays.push(this) }
  },
}))
vi.mock('../src/main/meeting', () => ({ activeMeeting: () => state.meeting, onMeetingChange: (fn: () => void) => { state.change = fn } }))
vi.mock('../src/main/capture', () => ({ recordingPaused: () => state.paused, onRecordingEvent: (fn: typeof state.recording) => { state.recording = fn } }))
const quitByUser = vi.hoisted(() => vi.fn())
vi.mock('../src/main/quitByUser', () => ({ quitByUser }))
vi.mock('../src/shared/i18n', async original => ({ ...await original<typeof import('../src/shared/i18n')>(), onLanguage: (fn: () => void) => { state.language = fn } }))
import { app, nativeTheme, powerMonitor, systemPreferences } from 'electron'
const basename = (p: string) => p.split(/[\\/]/).at(-1)
import { createTray } from '../src/main/tray'
import type { MicsView } from '../src/shared/types'

afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })
beforeEach(() => { vi.useFakeTimers(); state.trays = []; state.meeting = null; state.paused = false })
const actions = () => ({ open: vi.fn(), newNote: vi.fn(), stop: vi.fn(), pause: vi.fn(), ask: vi.fn(), settings: vi.fn(), openNote: vi.fn(), events: vi.fn(async () => [] as import('../src/main/calendar').CalEvent[]), event: vi.fn(async () => {}), recent: () => [], elapsed: () => 723000,
  mics: { read: vi.fn(async (): Promise<MicsView> => ({ devices: [], choice: null, using: null, defaultName: null })), setMic: vi.fn((_id: unknown) => true), onChange: vi.fn((_fn: () => void) => vi.fn()) },
})

it('polls calendars every five minutes, refreshes on change and wake, and stops polling at quit', async () => {
  const d = actions(), tray = createTray({ show: true, ...d })
  expect(d.events).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(299_999)
  expect(d.events).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(1)
  expect(d.events).toHaveBeenCalledTimes(2)
  await tray.refreshCalendar()
  expect(d.events).toHaveBeenCalledTimes(3)
  const [name, resume] = vi.mocked(powerMonitor.on).mock.lastCall!
  expect(name).toBe('resume')
  resume()
  expect(d.events).toHaveBeenCalledTimes(4)
  state.quit()
  await vi.advanceTimersByTimeAsync(300_000)
  expect(d.events).toHaveBeenCalledTimes(4)
})

it('builds native radio items and uses the shared setting for Auto and a device', async () => {
  const d = actions(), devices = [{ id: 'usb', name: 'USB microphone', isDefault: true }]
  let choice: string | null = null
  d.mics.read.mockImplementation(async () => ({ devices, choice, using: 'USB microphone', defaultName: 'USB microphone' }))
  d.mics.setMic.mockImplementation((id: unknown) => { choice = id as string | null; d.mics.onChange.mock.calls[0][0](); return true })
  const tray = createTray({ show: true, ...d })
  await tray.refreshMics()
  const menu = () => state.trays[0].setContextMenu.mock.lastCall[0].find((item: { label: string }) => item.label === 'Microphone').submenu
  expect(menu()[0]).toMatchObject({ label: 'Auto · USB microphone', type: 'radio', checked: true, enabled: true })
  menu()[1].click()
  await vi.waitFor(() => expect(menu()[1].checked).toBe(true))
  expect(d.mics.setMic).toHaveBeenLastCalledWith('usb')
  expect(menu()[0].checked).toBe(false)
  menu()[0].click()
  await vi.waitFor(() => expect(menu()[0].checked).toBe(true))
  expect(d.mics.setMic).toHaveBeenLastCalledWith(null)
  expect(d.newNote).not.toHaveBeenCalled()
  expect(d.stop).not.toHaveBeenCalled()
  const off = d.mics.onChange.mock.results[0].value
  state.quit()
  expect(off).toHaveBeenCalledOnce()
})

it.each(['darwin', 'win32', 'linux'])('%s refreshes devices when its menu opens and ignores stale microphone reads', async os => {
  const d = actions(), tray = createTray({ show: true, os, ...d })
  await tray.refreshMics()
  let finish!: (view: MicsView) => void
  d.mics.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const old = tray.refreshMics()
  d.mics.read.mockResolvedValue({ devices: [{ id: 'usb', name: 'USB microphone', isDefault: true }], choice: 'usb', using: 'USB microphone', defaultName: 'USB microphone' })
  const icon = state.trays[0]
  icon.on.mock.calls.find(([event]: [string]) => event === (os === 'darwin' ? 'mouse-down' : 'right-click'))[1]()
  const menu = () => icon.setContextMenu.mock.lastCall[0].find((item: { label: string }) => item.label === 'Microphone').submenu
  await vi.waitFor(() => expect(menu()).toHaveLength(2))
  finish({ devices: [], choice: null, using: null, defaultName: null }); await old
  expect(menu()[1]).toMatchObject({ label: 'USB microphone', checked: true })
  d.mics.read.mockResolvedValue({ devices: [], choice: null, using: null, defaultName: null })
  d.mics.onChange.mock.calls[0][0]()
  await vi.waitFor(() => expect(menu()).toHaveLength(1))
  expect(menu()[0]).toMatchObject({ label: 'Auto', checked: true })
})

it('keeps microphone failures from interrupting other tray actions', async () => {
  const d = actions(), warning = vi.spyOn(console, 'warn').mockImplementation(() => {}), error = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const tray = createTray({ show: true, ...d })
    await tray.refreshMics()
    d.mics.read.mockRejectedValue(new Error('Unavailable'))
    await tray.refreshMics()
    expect(warning).toHaveBeenCalled()
    d.mics.setMic.mockImplementation(() => { throw new Error('Read-only settings') })
    tray.click('mic:usb')
    expect(error).toHaveBeenCalled()
    tray.click('open')
    expect(d.open).toHaveBeenCalledOnce()
    await Promise.resolve()
  } finally { warning.mockRestore(); error.mockRestore() }
})

it('creates by default, destroys immediately, and recreates with the current recording state', () => {
  const tray = createTray({ show: true, ...actions() })
  expect(state.trays).toHaveLength(1)
  tray.setVisible(false)
  tray.setVisible(false)
  expect(state.trays[0].destroy).toHaveBeenCalledTimes(1)
  state.meeting = { id: 'm1', title: 'Standup' }
  state.change(); state.language(); state.recording({ t: 'paused' })
  expect(state.trays).toHaveLength(1)
  tray.setVisible(true)
  tray.setVisible(true)
  expect(state.trays).toHaveLength(2)
  expect(state.trays[1].setTitle).toHaveBeenLastCalledWith('', { fontType: 'monospacedDigit' })
  expect(state.trays[1].setContextMenu).toHaveBeenCalled()
})

it('steps aside during a call once, comes back with the current state, and never comes back when turned off in Settings', () => {
  const tray = createTray({ show: true, ...actions() })
  expect(tray.shown()).toBe(true)
  tray.stepAside(true); tray.stepAside(true)
  expect(state.trays[0].destroy).toHaveBeenCalledTimes(1)
  // closing the window then minimises it off a Mac, so Yogurt stays in reach
  expect(tray.shown()).toBe(false)
  // turned on in Settings meanwhile: still out of the way until the call ends
  tray.setVisible(true)
  state.meeting = { id: 'm1', title: 'Standup' }; state.change()
  expect(state.trays).toHaveLength(1)
  expect(tray.items()).toContain('Stop recording')
  tray.stepAside(false); tray.stepAside(false)
  expect(state.trays).toHaveLength(2)
  expect(state.trays[1].setTitle).toHaveBeenLastCalledWith('', { fontType: 'monospacedDigit' })
  expect(state.trays[1].setContextMenu).toHaveBeenCalled()
  expect(tray.shown()).toBe(true)
  // off in Settings during the next call: not put back after it
  tray.stepAside(true); tray.setVisible(false); tray.stepAside(false)
  expect(state.trays).toHaveLength(2)
  expect(tray.shown()).toBe(false)
})

it('Quit Escriba Medical is the person quitting, so an AI app won\'t start Yogurt again (#147)', () => {
  const tray = createTray({ show: true, ...actions() })
  tray.click('quit')
  expect(quitByUser).toHaveBeenCalledOnce()
  expect(app.quit).not.toHaveBeenCalled()
})

it('starts hidden and keeps menu hooks working during recording and pause', () => {
  const d = actions()
  const tray = createTray({ show: true, visible: false, ...d })
  expect(state.trays).toHaveLength(0)
  tray.click('open'); tray.click('new')
  expect(d.open).toHaveBeenCalledOnce(); expect(d.newNote).toHaveBeenCalledOnce()
  state.meeting = { id: 'm1', title: 'Standup' }; state.change()
  expect(tray.items()).toContain('Stop recording')
  tray.click('stop'); expect(d.stop).toHaveBeenCalledWith('m1')
  state.paused = true; state.recording({ t: 'paused' })
  expect(state.trays).toHaveLength(0)
  tray.setVisible(true)
  expect(state.trays[0].setTitle).toHaveBeenLastCalledWith('Paused', { fontType: 'monospacedDigit' })
  expect(state.trays[0].setToolTip).toHaveBeenLastCalledWith('Recording paused · 12:03')
})

it('never creates a native icon in background tests, even when toggled on', () => {
  const d = actions()
  const tray = createTray({ show: false, ...d })
  tray.setVisible(false); tray.setVisible(true)
  expect(state.trays).toHaveLength(0)
  expect(tray.items()).toContain('Open Escriba Medical')
  tray.click('open'); expect(d.open).toHaveBeenCalledOnce()
})

it('updates elapsed time in the tooltip each second and dispatches existing actions, including while hidden', async () => {
  const d = actions(), started = Date.now(), tray = createTray({ show: true, ...d, elapsed: () => Date.now() - started })
  state.meeting = { id: 'm1', title: 'Standup' }; state.change()
  state.trays[0].setTitle.mockClear(); state.trays[0].setToolTip.mockClear()
  vi.advanceTimersByTime(3000)
  expect(state.trays[0].setTitle).not.toHaveBeenCalled()
  expect(state.trays[0].setToolTip).toHaveBeenCalledTimes(3)
  expect(state.trays[0].setToolTip).toHaveBeenLastCalledWith('Escriba Medical is recording · 0:03')
  expect(tray.items()[0]).toBe('Recording · Standup · 0:03')
  tray.click('pause'); expect(d.pause).toHaveBeenLastCalledWith('m1', true)
  state.paused = true
  tray.click('pause'); expect(d.pause).toHaveBeenLastCalledWith('m1', false)
  tray.setVisible(false)
  tray.click('ask'); tray.click('settings'); tray.click('note:m1')
  expect(d.ask).toHaveBeenCalledOnce(); expect(d.settings).toHaveBeenCalledOnce(); expect(d.openNote).toHaveBeenCalledWith('m1')
  vi.advanceTimersByTime(3000)
  expect(state.trays).toHaveLength(1)
})

it('shows the recorded calendar event ahead of overlaps, falling back to another live event', async () => {
  const at = new Date(2026, 11, 11, 12, 52).getTime()
  vi.setSystemTime(at)
  const d = actions()
  const own = { id: 'copy', aliases: ['weekly'], title: 'Weekly sync', start: at - 52 * 60_000, end: at + 8 * 60_000,
    url: null, attendees: [{ name: 'Guest', email: null }] }
  const other = { ...own, id: 'other', aliases: [], title: 'Review', start: at - 60_000, url: 'https://example.com/call' }
  d.events.mockResolvedValue([other, own])
  const tray = createTray({ show: true, ...d })
  state.meeting = { id: 'note', title: 'Weekly sync', eventId: 'weekly' }; state.change()
  await tray.refreshCalendar()
  const icon = state.trays[0], title = () => icon.setTitle.mock.lastCall[0]
  expect(title()).toBe('Weekly sync · 8m left')
  expect(icon.setToolTip).toHaveBeenLastCalledWith('Escriba Medical is recording · 12:03')
  expect(tray.items()[0]).toBe('Recording · Weekly sync · 12:03')
  tray.setShowNextMeeting(false)
  expect(title()).toBe('')
  tray.setShowNextMeeting(true)
  expect(title()).toBe('Weekly sync · 8m left')
  for (const candidate of [{ ...own, start: at + 60_000 }, { ...own, end: at }, { ...own, declined: true }]) {
    d.events.mockResolvedValue([other, candidate]); await tray.refreshCalendar()
    expect(title()).toBe('Review · 8m left')
  }
  d.events.mockResolvedValue([other, own]); await tray.refreshCalendar()
  state.meeting.eventId = null; state.change()
  expect(title()).toBe('Review · 8m left')
  d.events.mockResolvedValue([]); await tray.refreshCalendar()
  expect(title()).toBe('')
  state.paused = true; state.recording({ t: 'paused' })
  expect(title()).toBe('Paused')
  expect(icon.setToolTip).toHaveBeenLastCalledWith('Recording paused · 12:03')
  expect(tray.items()[0]).toBe('Paused · Weekly sync · 12:03')
})

it('refreshes calendar targets without letting an older read overwrite a newer one', async () => {
  const d = actions()
  const now = Date.now(), event = { id: 'event', title: 'Next call', start: now, end: now + 3600000, url: 'https://example.com', attendees: [] }
  const tray = createTray({ show: false, ...d })
  let finish!: (events: typeof event[]) => void
  d.events.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const old = tray.refreshCalendar()
  d.events.mockResolvedValue([event]); await tray.refreshCalendar()
  finish([]); await old
  expect(tray.items().slice(0, 2)).toEqual(['Today', expect.stringContaining('Next call · ')])
  tray.click('next')
  expect(d.event).not.toHaveBeenCalled()
  tray.click('join')
  await vi.waitFor(() => expect(d.event).toHaveBeenCalledWith(event, true))
  state.meeting = { id: 'm1', title: 'Standup' }; state.change()
  tray.click('join'); expect(d.event).toHaveBeenCalledOnce()
})

it('records the event named in the menu and ignores a stale click after it disappears', async () => {
  const d = actions(), at = Date.now()
  const event = { id: 'review', title: 'Review', start: at, end: at + 3_600_000, url: null, attendees: [{ name: 'Guest', email: null }] }
  d.events.mockResolvedValue([event])
  const tray = createTray({ show: true, ...d })
  await tray.refreshCalendar()
  const menu = state.trays[0].setContextMenu.mock.lastCall[0] as { label?: string; submenu?: { label?: string; click(): void }[]; click(): void }[]
  const record = menu.flatMap(item => item.submenu ?? []).find(item => item.label === 'Record')!
  record.click()
  await vi.waitFor(() => expect(d.event).toHaveBeenCalledWith(event, false))
  expect(d.newNote).not.toHaveBeenCalled()

  d.events.mockResolvedValue([{ ...event, id: 'planning', title: 'Planning' }])
  await tray.refreshCalendar()
  record.click()
  await Promise.resolve()
  expect(d.event).toHaveBeenCalledTimes(1)
})

// The menu showed the event before it moved; Record starts it where it is now
it('records an event that moved after the menu showed it', async () => {
  const d = actions(), at = Date.now(), iso = (ms: number) => new Date(ms).toISOString().replace('.000', '')
  const before = { id: `E7:${iso(at)}`, items: ['E7'], title: 'Weekly sync', start: at, end: at + 1_800_000, url: null, attendees: [{ name: 'Guest', email: null }] }
  d.events.mockResolvedValue([before])
  const tray = createTray({ show: true, ...d })
  await tray.refreshCalendar()
  const record = (state.trays[0].setContextMenu.mock.lastCall[0] as { label?: string; submenu?: { label?: string; click(): void }[]; click(): void }[]).flatMap(item => item.submenu ?? []).find(item => item.label === 'Record')!
  const moved = { ...before, id: `E7:${iso(at + 1_800_000)}`, start: at + 1_800_000, end: at + 3_600_000 }
  d.events.mockResolvedValue([moved])
  record.click()
  await vi.waitFor(() => expect(d.event).toHaveBeenCalledWith(moved, false))
})

it('dispatches each later meeting submenu to its own event, including solo blocks, and revalidates before recording', async () => {
  const at = new Date(2026, 11, 8, 12).getTime()
  vi.setSystemTime(at)
  const d = actions()
  const first = { id: 'first', title: 'First', start: at + 60_000, end: at + 120_000, url: 'https://example.com/first', attendees: [] }
  const later = { ...first, id: 'later', title: 'Later', start: at + 3_600_000, end: at + 3_600_000 + 60_000, url: 'https://example.com/later' }
  const unlinked = { ...later, id: 'unlinked', title: 'Workshop', start: later.start + 60_000, end: later.end + 60_000, url: null, attendees: [] }
  d.events.mockResolvedValue([unlinked, later, first])
  const tray = createTray({ show: true, ...d })
  await tray.refreshCalendar()
  const menu = state.trays[0].setContextMenu.mock.lastCall[0] as { label: string; submenu?: { label: string; click(): void }[] }[]
  const laterActions = menu.find(i => i.label?.endsWith(' · Later'))!.submenu!
  expect(laterActions.map(i => i.label)).toEqual(['Join and record', 'Record'])
  laterActions[0].click()
  await vi.waitFor(() => expect(d.event).toHaveBeenLastCalledWith(later, true))
  laterActions[1].click()
  await vi.waitFor(() => expect(d.event).toHaveBeenLastCalledWith(later, false))
  const record = menu.find(i => i.label?.endsWith(' · Workshop'))!.submenu!
  expect(record.map(i => i.label)).toEqual(['Record'])
  record[0].click()
  await vi.waitFor(() => expect(d.event).toHaveBeenLastCalledWith(unlinked, false))
  expect(d.event).toHaveBeenCalledTimes(3)
  expect(d.newNote).not.toHaveBeenCalled()

  d.events.mockResolvedValue([{ ...later, declined: true }])
  laterActions[0].click(); await Promise.resolve()
  expect(d.event).toHaveBeenCalledTimes(3)
  d.events.mockResolvedValue([later])
  laterActions[1].click()
  state.meeting = { id: 'active', title: 'Notes' }
  await Promise.resolve()
  expect(d.event).toHaveBeenCalledTimes(3)
  state.meeting = null
  tray.setShowNextMeeting(false)
  laterActions[1].click(); await Promise.resolve()
  expect(d.event).toHaveBeenCalledTimes(3)
})

it('Windows and Linux: a colour icon that turns to the recording one, the time in the tooltip, and a click opens Yogurt', () => {
  const d = actions()
  const tray = createTray({ show: true, os: 'win32', ...d })
  const icon = state.trays[0]
  expect(basename(icon.image.path)).toBe('tray-color.png')
  expect(icon.image.setTemplateImage).not.toHaveBeenCalled()
  ;(icon.on.mock.calls.find((c: any[]) => c[0] === 'click')![1] as () => void)()
  expect(d.open).toHaveBeenCalledOnce()
  state.meeting = { id: 'm1', title: 'Standup' }; state.change()
  expect(basename(icon.setImage.mock.lastCall[0].path)).toBe('tray-recording.png')
  expect(icon.setTitle).not.toHaveBeenCalled()
  expect(icon.setToolTip).toHaveBeenLastCalledWith('● 12:03')
  vi.advanceTimersByTime(1000)
  expect(icon.setToolTip).toHaveBeenLastCalledWith('● 12:03')
  state.paused = true; state.recording({ t: 'paused' })
  expect(basename(icon.setImage.mock.lastCall[0].path)).toBe('tray-color.png')
  expect(tray.accelerators()).toEqual({ 'Settings…': 'Ctrl+,' })
})

it.each(['linux', 'win32'])('updates the visible %s icon on appearance and recording changes', os => {
  const theme = vi.mocked(nativeTheme)
  const appearance = vi.spyOn(theme, 'shouldUseDarkColors', 'get')
  appearance.mockReturnValue(true)
  try {
    const tray = createTray({ show: true, os, ...actions() })
    const icon = state.trays[0]
    const update = theme.on.mock.lastCall![1] as () => void
    expect(basename(icon.image.path)).toBe('tray-color-dark.png')
    state.meeting = { id: 'm1', title: 'Standup' }; state.change()
    expect(basename(icon.setImage.mock.lastCall[0].path)).toBe('tray-recording-dark.png')
    appearance.mockReturnValue(false); update()
    expect(basename(icon.setImage.mock.lastCall[0].path)).toBe('tray-recording.png')
    tray.setVisible(false)
    appearance.mockReturnValue(true); update()
    state.paused = true; tray.setVisible(true)
    expect(basename(state.trays[1].image.path)).toBe('tray-color-dark.png')
  } finally { appearance.mockRestore() }
})

it('Linux without a tray host (GNOME without its extension) says no icon is shown, so closing minimises', async () => {
  const tray = createTray({ show: true, os: 'linux', host: async () => false, ...actions() })
  expect(tray.shown()).toBe(true)
  await vi.waitFor(() => expect(tray.shown()).toBe(false))
  tray.setVisible(false)
  const mac = createTray({ show: true, ...actions() })
  expect(mac.shown()).toBe(true)
  mac.setVisible(false)
  expect(mac.shown()).toBe(false)
})

it('ticks on the wall minute, keeps the same native title between changes, and catches up on wake', async () => {
  const midnight = new Date(2026, 10, 10).getTime()
  vi.setSystemTime(midnight - 30_000)
  const d = actions()
  const event = { id: 'review', title: 'Weekly sync', start: midnight + 60_000, end: midnight + 120_000, attendees: [], url: 'https://example.com' }
  d.events.mockResolvedValue([event])
  const tray = createTray({ show: true, ...d })
  await tray.refreshCalendar()
  const writes = state.trays[0].setTitle
  const title = () => writes.mock.lastCall[0]
  expect(title()).toBe('Weekly sync · in 2 m')
  tray.click('next')
  expect(d.event).not.toHaveBeenCalled()
  writes.mockClear()
  await vi.advanceTimersByTimeAsync(29_999)
  expect(writes).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(title()).toBe('Weekly sync · in 1 m')
  await tray.refreshCalendar()
  expect(writes).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(title()).toBe('Weekly sync · 1m left')
  vi.setSystemTime(midnight + 3_600_000)
  const [name, resume] = vi.mocked(powerMonitor.on).mock.lastCall!
  expect(name).toBe('resume')
  resume()
  expect(title()).toBe('')
})

it.each(['darwin', 'linux', 'win32'])('%s applies the switch immediately and retains it across hiding or recreating the tray', async os => {
  const at = new Date(2026, 10, 9, 10).getTime()
  vi.setSystemTime(at)
  const d = actions()
  d.events.mockResolvedValue([{ id: 'sync', title: 'Weekly sync', start: at + 1_800_000, end: at + 3_600_000, attendees: [], url: 'https://example.com' }])
  const tray = createTray({ show: true, visible: false, showNextMeeting: false, os, ...d })
  await tray.refreshCalendar()
  expect(state.trays).toHaveLength(0)
  const text = () => state.trays.at(-1)[os === 'darwin' ? 'setTitle' : 'setToolTip'].mock.lastCall[0]
  tray.setVisible(true)
  const idle = text()
  expect(idle).not.toContain('Weekly sync')
  tray.setShowNextMeeting(true)
  expect(text()).toBe('Weekly sync · in 30 m')
  tray.setShowNextMeeting(false)
  expect(text()).toBe(idle)
  expect(tray.items().join(' ')).not.toContain('Weekly sync')
  tray.click('next'); tray.click('join')
  expect(d.event).not.toHaveBeenCalled()
  tray.setVisible(false)
  tray.setVisible(true)
  expect(text()).toBe(idle)
  tray.setShowNextMeeting(true)
  state.meeting = { id: 'recording', title: 'Notes' }; state.change()
  expect(text()).toBe(os === 'darwin' ? '' : os === 'linux' ? 'Escriba Medical is recording' : '● 12:03')
  tray.setShowNextMeeting(false)
  state.paused = true; state.recording({ t: 'paused' })
  const writes = state.trays.at(-1)[os === 'darwin' ? 'setTitle' : 'setToolTip']
  expect(text()).toBe('Paused')
  writes.mockClear()
  await vi.advanceTimersByTimeAsync(3000)
  expect(writes).not.toHaveBeenCalled()
  state.paused = false; state.recording({ t: 'paused' })
  expect(text()).toBe(os === 'darwin' ? '' : os === 'linux' ? 'Escriba Medical is recording' : '● 12:03')
  // Linux: the running recording writes nothing more each second, so an open menu isn't sent again and redrawn (#265)
  if (os === 'linux') { writes.mockClear(); await vi.advanceTimersByTimeAsync(3000); expect(writes).not.toHaveBeenCalled() }
  state.meeting = null; state.change()
  expect(text()).toBe(idle)
  tray.setShowNextMeeting(true)
  expect(text()).toBe('Weekly sync · in 30 m')
  d.events.mockResolvedValue([]); await tray.refreshCalendar()
  expect(text()).toBe(idle)
})

it('refreshes an off-minute meeting with the menu on the wall minute, never each second', async () => {
  const at = new Date(2026, 10, 9, 9).getTime()
  vi.setSystemTime(at)
  const d = actions()
  const review = { id: 'event', title: 'Review', start: at + 20_000, end: at + 80_000, attendees: [], url: 'https://example.com' }
  const tomorrow = new Date(2026, 10, 10, 11).getTime()
  d.events.mockResolvedValue([review, { ...review, id: 'event2', title: 'Sync', start: tomorrow, end: tomorrow + 60_000 }])
  const tray = createTray({ show: true, ...d })
  await tray.refreshCalendar()
  const icon = state.trays[0], text = () => icon.setTitle.mock.lastCall[0]
  expect(text()).toBe('Review · in 1 m')
  icon.setTitle.mockClear(); icon.setContextMenu.mockClear(); d.events.mockClear()
  await vi.advanceTimersByTimeAsync(59_999)
  expect(icon.setTitle).not.toHaveBeenCalled()
  expect(icon.setContextMenu).not.toHaveBeenCalled()
  expect(d.events).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(text()).toBe('Review · 1m left')
  expect(tray.items()[0]).toBe('Today')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(text()).toBe('Sync · Nov 10 11:00 AM')
  expect(tray.items().slice(0, 2)).toEqual(['Today', '9:00 AM · Review'])
})

it('changes from a date to a countdown at 24 hours on the shared minute tick', async () => {
  const at = new Date(2026, 10, 9, 9).getTime(), start = at + 86_400_000 + 15_000
  vi.setSystemTime(at)
  const d = actions()
  d.events.mockResolvedValue([{ id: 'review', title: 'Review', start, end: start + 60_000, attendees: [], url: 'https://example.com' }])
  const tray = createTray({ show: true, ...d })
  await tray.refreshCalendar()
  const text = () => state.trays[0].setTitle.mock.lastCall[0]
  expect(text()).toBe('Review · Nov 10 9:00 AM')
  await vi.advanceTimersByTimeAsync(59_999)
  expect(text()).toBe('Review · Nov 10 9:00 AM')
  await vi.advanceTimersByTimeAsync(1)
  expect(text()).toBe('Review · in 24 h')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(text()).toBe('Review · in 23 h 59 m')
})

it('uses the system region for a dated event and honors the Mac clock override', async () => {
  const at = new Date(2026, 10, 19, 10).getTime(), start = new Date(2026, 10, 20, 14, 30).getTime()
  vi.setSystemTime(at)
  const d = actions()
  d.events.mockResolvedValue([{ id: 'call', title: 'Sync', start, end: start + 60_000, attendees: [], url: 'https://example.com' }])
  const region = vi.mocked(app.getSystemLocale)
  region.mockReturnValue('en-GB')
  try {
    const tray = createTray({ show: true, ...d })
    await tray.refreshCalendar()
    const text = () => state.trays[0].setTitle.mock.lastCall[0]
    expect(text()).toBe('Sync · 20 Nov 14:30')
    if (process.platform === 'darwin') {
      vi.mocked(systemPreferences.getUserDefault).mockImplementation(key => key === 'AppleICUForce24HourTime')
      region.mockReturnValue('en-US')
      await tray.refreshCalendar()
      expect(text()).toBe('Sync · Nov 20 14:30')
    }
  } finally {
    region.mockReturnValue('en-US')
    vi.mocked(systemPreferences.getUserDefault).mockReset()
  }
})

it('keeps the recording warning available when the pill is hidden, through pause and until stop', () => {
  let pill = true
  const tray = createTray({ show: true, showNextMeeting: false, recordingIndicatorVisible: () => pill, ...actions() })
  state.meeting = { id: 'first', title: 'Review' }; state.change()
  const warning = 'Escriba Medical is falling behind. Some lines may be missing.'
  state.recording({ t: 'warn', code: 'falling-behind' })
  expect(tray.items()).not.toContain(warning)
  pill = false; tray.refresh()
  const menu = () => state.trays[0].setContextMenu.mock.lastCall[0] as { label: string; enabled: boolean }[]
  expect(menu()[1]).toMatchObject({ label: warning, enabled: false })
  for (const showNext of [true, false]) {
    tray.setShowNextMeeting(showNext)
    expect(tray.items()).toContain(warning)
    expect(state.trays[0].setTitle.mock.lastCall[0]).toBe('')
  }
  state.paused = true; state.recording({ t: 'paused' })
  expect(tray.items()).toContain(warning)
  state.paused = false; state.recording({ t: 'paused' })
  expect(tray.items()).toContain(warning)
  state.meeting = null; state.change()
  expect(tray.items()).not.toContain(warning)
  state.meeting = { id: 'first', title: 'Review' }; state.change()
  expect(tray.items()).not.toContain(warning)
  state.recording({ t: 'warn', code: 'falling-behind' })
  expect(menu()[1]).toMatchObject({ label: warning, enabled: false })
})

it.each(['darwin', 'win32', 'linux'])('%s hides names in the title or tooltip while keeping them in the idle, recording and paused menus', async os => {
  const d = actions(), at = Date.now()
  d.events.mockResolvedValue([{ id: 'review', title: 'Budget review', start: at + 30 * 60_000, end: at + 3_600_000, url: null, attendees: [{ name: 'Guest', email: null }] }])
  let hidden = true
  const tray = createTray({ show: true, os, ...d, namesHidden: () => hidden })
  await tray.refreshCalendar()
  const icon = state.trays[0]
  const text = () => icon[os === 'darwin' ? 'setTitle' : 'setToolTip'].mock.lastCall[0]
  expect(text()).toBe('in 30 m')
  expect(tray.items().some(label => label.includes('Budget review'))).toBe(true)
  state.meeting = { id: 'm1', title: 'Private planning' }; tray.refresh()
  expect(tray.items()).toContain('Recording · Private planning · 12:03')
  expect(tray.items()).toEqual(expect.arrayContaining(['Today', expect.stringContaining(' · Budget review')]))
  expect(text()).toBe(os === 'darwin' ? '' : os === 'win32' ? '● 12:03' : 'Escriba Medical is recording')
  state.paused = true; state.recording({ t: 'paused' })
  expect(tray.items()).toContain('Paused · Private planning · 12:03')
  expect(tray.items()).toEqual(expect.arrayContaining(['Today', expect.stringContaining(' · Budget review')]))
  expect(text()).toBe('Paused')
  hidden = false; tray.refresh()
  expect(tray.items()).toEqual(expect.arrayContaining(['Today', expect.stringContaining(' · Budget review')]))
  expect(text()).toBe('Paused')
  state.meeting = null
  tray.refresh()
  expect(text()).toBe('Budget review · in 30 m')
  hidden = true; tray.refresh()
  expect(text()).toBe('in 30 m')
  expect(tray.items().some(label => label.includes('Budget review'))).toBe(true)
})

it.each(['darwin', 'linux', 'win32'])('%s: while recording, today’s agenda stays read-only and refreshes remaining time without rebuilding each second', async os => {
  const at = (h: number, m: number, s = 0) => new Date(2026, 11, 8, h, m, s).getTime()
  vi.setSystemTime(at(10, 5, 10))
  const d = actions()
  const people = [{ name: 'Ana', email: null }]
  const standup = { id: 'standup', title: 'Standup', start: at(10, 0), end: at(10, 15), attendees: people, url: 'https://example.com/standup' }
  const offsite = { id: 'offsite', title: 'Offsite', start: at(9, 0), end: at(17, 0), attendees: people, url: null }
  const planning = { id: 'planning', title: 'Launch planning', start: at(10, 30), end: at(11, 0), attendees: people, url: 'https://example.com/planning' }
  d.events.mockResolvedValue([standup, offsite, planning])
  const tray = createTray({ show: true, os, ...d })
  state.meeting = { id: 'm1', title: 'Standup', eventId: 'standup' }; state.change()
  await tray.refreshCalendar()
  const icon = state.trays[0]
  const menu = () => (icon.setContextMenu.mock.lastCall[0] as { type?: string; label?: string; enabled?: boolean }[]).map(i => i.type === 'separator' ? '—' : i.label)
  const next = () => (icon.setContextMenu.mock.lastCall[0] as { label?: string; enabled?: boolean; click?: () => void }[]).find(i => i.label?.endsWith(' · Launch planning'))!
  expect(menu()).toEqual(['Recording · Standup · 12:03', 'Pause recording', 'Stop recording', '—', 'Today', '9:00 AM · Offsite · 6h 55m left', '10:00 AM · Standup · 10m left', '10:30 AM · Launch planning', '—', 'Ask Escriba Medical', 'Recent', 'Microphone', '—', 'Open Escriba Medical', 'Settings…', '—', 'Quit Escriba Medical'])
  expect(next().enabled).toBe(false)
  next().click?.()
  expect(d.event).not.toHaveBeenCalled(); expect(d.newNote).not.toHaveBeenCalled()
  // the running clock rewrites no menu; the minute's calendar check does, as for the rest of the menu
  icon.setContextMenu.mockClear()
  await vi.advanceTimersByTimeAsync(49_000)
  expect(icon.setContextMenu).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(menu().slice(4, 7)).toEqual(['Today', '9:00 AM · Offsite · 6h 54m left', '10:00 AM · Standup · 9m left'])
  expect(next().label).toBe('10:30 AM · Launch planning')
  // paused: still there
  state.paused = true; state.recording({ t: 'paused' })
  expect(menu().slice(0, 5)).toEqual(['Paused · Standup · 12:03', 'Resume recording', 'Stop recording', '—', 'Today'])
  expect(next().enabled).toBe(false)
  // later today, tomorrow, nothing
  d.events.mockResolvedValue([standup, { ...planning, start: at(13, 30), end: at(14, 0) }]); await tray.refreshCalendar()
  expect(next().label).toBe('1:30 PM · Launch planning')
  d.events.mockResolvedValue([standup, { ...planning, start: at(33, 30), end: at(34, 0) }]); await tray.refreshCalendar()
  expect(next()).toBeUndefined()
  expect(menu()).toContain('10:00 AM · Standup · 9m left')
  d.events.mockResolvedValue([standup, offsite]); await tray.refreshCalendar()
  expect(menu().slice(2, 4)).toEqual(['Stop recording', '—'])
  // the setting off: no next meeting while recording either
  d.events.mockResolvedValue([standup, planning]); await tray.refreshCalendar()
  expect(tray.items()).toContain('10:30 AM · Launch planning')
  tray.setShowNextMeeting(false)
  expect(tray.items().join(' ')).not.toContain('Launch planning')
})
