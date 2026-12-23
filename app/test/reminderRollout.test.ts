import { afterEach, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hookPreferences } from '../src/main/preferences'
import { beginReminderOnboarding, loadSettings, updateSettings, type Settings } from '../src/main/settings'
import type { Access, PermissionStatus } from '../src/main/permissions'

const handlers = vi.hoisted(() => new Map<string, Function>())
vi.mock('electron', () => ({ app: { getPreferredSystemLanguages: () => ['en-US'] },
  ipcMain: { handle: (channel: string, fn: Function) => handlers.set(channel, fn) }, BrowserWindow: {}, nativeTheme: {} }))
const dirs: string[] = []
afterEach(() => { dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })); handlers.clear() })
const directory = () => { const dir = mkdtempSync(join(tmpdir(), 'yogurt-rollout-')); dirs.push(dir); return dir }
const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args)

function fixture(existing?: Settings) {
  const dir = directory(), file = join(dir, 'settings.json')
  if (existing) updateSettings(file, existing)
  beginReminderOnboarding(file)
  let connected = true, result: Access = 'granted'
  const status: PermissionStatus = { mic: 'unknown', systemAudio: 'unknown', calendar: 'granted', notifications: 'unknown', accessibility: 'unknown' }
  const permissions = {
    status: vi.fn(async () => ({ ...status })),
    request: vi.fn(async () => { status.notifications = result; return result }),
    openSettings: vi.fn(async () => {}),
  }
  const changed = vi.fn(), calendarConnected = vi.fn(async () => connected)
  const deps = { file, permissions, ask: true, calendarConnected, detectionChanged: changed,
    setLogin() {}, setTrayVisible() {}, setShowNextMeeting() {}, setDockVisible() {},
    loginOn: () => false, macName: () => '', relaunch: () => false }
  let prefs = hookPreferences(deps)
  return {
    file, status, permissions, changed, calendarConnected,
    calendar: (value: boolean) => { connected = value }, notificationResult: (value: Access) => { result = value },
    mode: () => prefs.read().meetingReminders,
    plan: () => invoke('onboarding:plan'), grant: () => invoke('permissions:request', 'notifications'), done: () => invoke('onboarding:done'),
    choose: (value: string) => invoke('settings:meeting-reminders', value),
    reopen: () => { beginReminderOnboarding(file); prefs = hookPreferences(deps) },
  }
}

it('marks only a profile with neither settings nor a notes database, before other startup writes', () => {
  const file = join(directory(), 'settings.json')
  expect(existsSync(file)).toBe(false)
  beginReminderOnboarding(file)
  expect(loadSettings(file)).toEqual({ reminderOnboarding: 'pending', tellSpeakersApart: true })
  updateSettings(file, { introSeen: true })
  beginReminderOnboarding(file)
  expect(loadSettings(file)).toEqual({ reminderOnboarding: 'pending', tellSpeakersApart: true, introSeen: true })
})

it.each(['empty', 'malformed', 'notes'] as const)('does not mistake an existing %s profile for a fresh install', existing => {
  const dir = directory(), file = join(dir, 'settings.json')
  if (existing === 'notes') writeFileSync(join(dir, 'yogurt.db'), 'fixture only')
  else writeFileSync(file, existing === 'empty' ? '{}' : '{broken')
  beginReminderOnboarding(file)
  expect(loadSettings(file).reminderOnboarding).toBeUndefined()
  if (existing === 'notes') expect(existsSync(file)).toBe(false)
})

it('enrolls a fresh install after notification consent with a connected calendar, and consumes the marker', async () => {
  const f = fixture()
  await f.plan(); await f.grant(); await f.done()
  expect(f.mode()).toBe('before-calendar')
  expect(loadSettings(f.file)).toEqual({ welcomed: true, meetingReminders: 'before-calendar', tellSpeakersApart: true })
  expect(f.changed).toHaveBeenCalledExactlyOnceWith(true)
  f.reopen(); await f.plan(); await f.done()
  expect(f.mode()).toBe('before-calendar')
  expect(f.changed).toHaveBeenCalledOnce()
})

it.each(['denied', 'unknown', 'asked', 'restricted'] as const)('keeps on-call when notification access is %s', async access => {
  const f = fixture(); f.notificationResult(access)
  await f.plan(); await f.grant(); await f.done()
  expect(f.mode()).toBe('on-call')
  expect(loadSettings(f.file).reminderOnboarding).toBeUndefined()
  expect(f.changed).not.toHaveBeenCalled()
})

it('skipping notifications does not enroll even if the OS already reports granted', async () => {
  const f = fixture(); f.status.notifications = 'granted'
  await f.plan(); await f.done()
  expect(f.mode()).toBe('on-call')
  expect(f.permissions.request).not.toHaveBeenCalled()
})

it('a calendar permission without a connected calendar keeps on-call, including a connection made after onboarding', async () => {
  const f = fixture(); f.calendar(false)
  await f.plan(); await f.grant(); await f.done()
  expect(f.mode()).toBe('on-call')
  f.calendar(true); await f.grant(); await f.done()
  expect(f.mode()).toBe('on-call')
})

it('counts a calendar linked during onboarding, including a platform without EventKit permission', async () => {
  const f = fixture(); f.calendar(false); f.status.calendar = 'unknown'
  await f.plan(); await f.grant()
  f.calendar(true); await f.done()
  expect(f.mode()).toBe('before-calendar')
})

it('checks the connection again if a calendar was removed during onboarding', async () => {
  const f = fixture()
  await f.plan(); await f.grant(); f.calendar(false); await f.done()
  expect(f.mode()).toBe('on-call')
})

it.each([{}, { welcomed: true }, { welcomed: false }, { detectMeetingsAutomatically: true },
  { detectMeetingsAutomatically: false }, { welcomed: true, detectMeetingsAutomatically: false },
  { welcomed: false, detectMeetingsAutomatically: false }, { meetingReminders: 'on-call' },
  { meetingReminders: 'off' }, { meetingReminders: 'before-calendar' }] satisfies Settings[])
('leaves an existing profile’s reminder choice unchanged: %j', async settings => {
  const f = fixture(settings), before = f.mode()
  await f.plan(); await f.grant(); await f.done()
  expect(f.mode()).toBe(before)
  expect(loadSettings(f.file).meetingReminders).toBe(settings.meetingReminders)
  expect(loadSettings(f.file).detectMeetingsAutomatically).toBe(settings.detectMeetingsAutomatically)
  expect(f.changed).not.toHaveBeenCalled()
})

it.each(['off', 'on-call', 'before-calendar'])('an explicit %s choice wins across an onboarding restart', async choice => {
  const f = fixture()
  await f.plan(); await f.grant(); await f.choose(choice)
  f.reopen(); await f.plan(); await f.grant(); await f.done()
  expect(f.mode()).toBe(choice)
})

it.each([true, false])('the legacy detection choice %s also cancels automatic enrollment', async on => {
  const f = fixture()
  await f.plan(); await f.grant(); invoke('settings:detect-meetings', on); await f.done()
  expect(f.mode()).toBe(on ? 'on-call' : 'off')
})

it.each(['off', 'on-call', 'before-calendar'])('a %s choice during a pending calendar read always wins', async choice => {
  const f = fixture()
  await f.plan(); await f.grant()
  let finish!: (connected: boolean) => void
  f.calendarConnected.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const done = f.done()
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
  await f.choose(choice); finish(true); await done
  expect(f.mode()).toBe(choice)
})

it('a later Settings choice wins after automatic enrollment', async () => {
  const f = fixture()
  await f.plan(); await f.grant(); await f.done(); await f.choose('off')
  expect(f.mode()).toBe('off')
  f.reopen(); await f.done()
  expect(f.mode()).toBe('off')
})

it('retains fresh-install consent through the permission restart flow', async () => {
  const f = fixture()
  await f.plan(); invoke('onboarding:intro-seen'); await f.grant()
  f.reopen(); await f.plan(); await f.done()
  expect(f.mode()).toBe('before-calendar')
})

it('does not turn a restart before Allow into notification consent', async () => {
  const f = fixture()
  await f.plan(); invoke('onboarding:intro-seen')
  f.reopen(); f.status.notifications = 'granted'; await f.plan(); await f.done()
  expect(f.mode()).toBe('on-call')
})

it('supports allowing notifications in System Settings during onboarding', async () => {
  const f = fixture(); f.status.notifications = 'denied'
  await f.plan(); await invoke('permissions:open', 'notifications')
  f.status.notifications = 'granted'; await f.done()
  expect(f.mode()).toBe('before-calendar')
})

it('does not count a notification request before onboarding starts', async () => {
  const f = fixture()
  await f.grant(); await f.plan(); await f.done()
  expect(f.mode()).toBe('on-call')
})

it.each(['permission', 'calendar'])('finishes safely on-call if the %s check fails', async kind => {
  const f = fixture()
  await f.plan(); await f.grant()
  if (kind === 'permission') f.permissions.status.mockRejectedValueOnce(Error('fixture permission failure'))
  else f.calendarConnected.mockRejectedValueOnce(Error('fixture calendar failure'))
  await f.done()
  expect(f.mode()).toBe('on-call')
  expect(loadSettings(f.file)).toEqual({ welcomed: true, tellSpeakersApart: true })
})


it.each([true, false])('consumes the fresh marker when a restarted onboarding has no screens left, consent=%s', async consent => {
  const f = fixture()
  await f.plan(); invoke('onboarding:intro-seen')
  if (consent) await f.grant()
  for (const kind of Object.keys(f.status) as Array<keyof PermissionStatus>) f.status[kind] = 'granted'
  f.reopen()
  expect(await f.plan()).toEqual({ intro: false, steps: [] })
  expect(f.mode()).toBe(consent ? 'before-calendar' : 'on-call')
  expect(loadSettings(f.file).welcomed).toBe(true)
  expect(loadSettings(f.file).reminderOnboarding).toBeUndefined()
})
