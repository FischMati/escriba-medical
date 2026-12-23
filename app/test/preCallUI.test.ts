import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MeetingReminderSetting } from '../src/renderer/src/components/MeetingReminderSetting'
import { SettingsSelect } from '../src/renderer/src/components/SettingsKit'
import { PreparedRecording } from '../src/renderer/src/components/PreparedRecording'
import { LOCALES, setLanguage } from '../src/shared/i18n'
import { preCallCopy, type PreCallState } from '../src/shared/preCall'

const state: PreCallState = { meetingId: 'note', start: 180_000, phase: 'countdown', earlyStart: true }
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), useContext: () => ({ view: null, recording: false }), useLayoutEffect: vi.fn() }))
vi.mock('../src/renderer/src/components/StartRecording', async original => {
  const actual = await original<typeof import('../src/renderer/src/components/StartRecording')>()
  return { ...actual, StartRecording: actual.RecordingButton }
})
vi.mock('react-dom', () => ({ createPortal: (children: unknown) => children }))
vi.mock('../src/renderer/src/components/SettingsKit', async original => {
  const actual = await original<typeof import('../src/renderer/src/components/SettingsKit')>()
  return { ...actual, SettingsSelect: vi.fn(actual.SettingsSelect) }
})
vi.mock('../src/renderer/src/components/TrashToast', () => ({ toasts: { add: vi.fn(), close: vi.fn() } }))
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(60_000); vi.stubGlobal('document', { getElementById: () => ({ nodeType: 1 }) }) })
afterEach(() => { setLanguage('en'); vi.useRealTimers(); vi.unstubAllGlobals() })
const render = (state: PreCallState | null, starting = false) => renderToStaticMarkup(createElement(PreparedRecording, { state, starting, onStart() {}, onCancel() {} }))

it.each(['countdown', 'waiting'] as const)('shows %s in the split button, with no separate cancellation X or status paragraph', phase => {
  const html = render({ ...state, phase })
  expect(html).not.toMatch(/pre-call-status|pre-call-copy|role="timer"|Meeting starts in|Waiting for your call|Recording can start early|Recording waits for/)
  expect(html).not.toContain('Cancel automatic recording')
  expect(html).toContain('Start now')
  expect(html).toContain('recording-split')
  expect(html).toContain(`More for “${phase === 'countdown' ? 'Starts in 2:00' : 'Starts with call'}”`)
})

it.each([
  ['en', 120_000, 'Starts in 2:00'], ['en', 10_000, 'Starts in 0:10'], ['en', 1, 'Starts in 0:01'],
  ['en', 0, 'Starts with call'], ['en', -1000, 'Starts with call'],
  ['de', 120_000, 'Startet in 2:00'], ['de', 10_000, 'Startet in 0:10'], ['de', 0, 'Startet mit Anruf'],
] as const)('renders the %s countdown with %s ms left as %s', (locale, remaining, label) => {
  setLanguage(locale)
  expect(render({ ...state, start: Date.now() + remaining })).toContain(`>${label}</span>`)
})

it('keeps the normal prepared note action without the duplicate microphone picker or early-start guidance', () => {
  expect(render(null)).toContain('Start recording')
  expect(render(null)).not.toContain('pre-call-status')
  expect(render({ ...state, earlyStart: false })).not.toContain('Recording waits for a detected call.')
  expect(render({ ...state, earlyStart: false })).not.toContain('Recording can start early')
  expect(render(state)).not.toContain('rec-mic-chip')
  expect(render({ ...state, phase: 'cancelled' })).not.toContain('Cancel automatic recording')
})

it('keeps a cancelled note quiet with a plain start action', () => {
  const html = render({ ...state, phase: 'cancelled' })
  expect(html).toContain('Start recording')
  expect(html).not.toMatch(/pre-call-status|pre-call-copy|Recording won’t|calendar event changed|role="status"/)
  expect(html).not.toContain('Cancel automatic recording')
})

it.each([
  ['en', 'changed', 'Calendar changed. Start manually.'],
  ['de', 'changed', 'Termin geändert. Manuell starten.'],
  ['en', 'failed', "Couldn't start automatically."],
  ['de', 'failed', 'Autostart fehlgeschlagen.'],
] as const)('keeps the %s %s manual action without an inline failure notice', (locale, phase, reason) => {
  setLanguage(locale)
  const html = render({ ...state, phase })
  const button = html.match(/<button[^>]*data-testid="note-start"[^>]*>[\s\S]*?<\/button>/)![0]
  const action = locale === 'en' ? 'Start recording' : 'Aufnahme starten'
  const encodedReason = reason.replaceAll("'", '&#x27;')
  expect(button).toContain(`>${action}</span>`)
  expect(button).toContain(`aria-label="${action}"`)
  expect(button).not.toContain('role="status"')
  expect(html).not.toContain(encodedReason)
  expect(html).not.toMatch(/pre-call-notice|pre-call-warning|role="status"/)
  expect(html).not.toMatch(/pre-call-copy|<p\b|disabled=""|Starts in|Starts with call/)
})

it('disables both parts of the split button while Starting', () => {
  const html = render(state, true)
  expect(html).toMatch(/data-testid="note-start"[^>]*disabled=""[^>]*aria-busy="true"/)
  expect(html).toMatch(/<button(?=[^>]*data-testid="recording-choices")(?=[^>]*disabled="")[^>]*>/)
  expect(html).toContain('Starting…')
})

it.each(['notDetermined', 'denied', 'error'] as const)('keeps the calendar connection path available for %s', calendar => {
  const onChange = vi.fn()
  const html = renderToStaticMarkup(createElement(MeetingReminderSetting, { value: 'before-calendar', calendar, onChange, onConnect() {} }))
  expect(html).toContain('Connect calendar')
  expect(html).toContain('<label for=')
  expect(html).toContain('aria-describedby=')
  expect(html).toContain('role="combobox"')
  const control = vi.mocked(SettingsSelect).mock.lastCall![0]
  expect(control.items.map(item => item.value)).toEqual(['off', 'on-call', 'before-calendar'])
  for (const item of control.items) {
    control.onValueChange(item.value)
    expect(onChange).toHaveBeenLastCalledWith(item.value)
  }
  expect(html).not.toContain('disabled')
})

it('renders localized settings and prepared actions with intact accessible controls in every locale', () => {
  vi.useFakeTimers(); vi.setSystemTime(0)
  for (const locale of LOCALES) {
    setLanguage(locale.id)
    const controls = render(state)
    const setting = renderToStaticMarkup(createElement(MeetingReminderSetting, { value: 'before-calendar', calendar: 'notDetermined', onChange() {}, onConnect() {} }))
    const notification = preCallCopy('Project planning')
    expect(notification.body).toContain('Project planning')
    expect(notification.body).not.toContain('{meeting}')
    expect(controls).not.toContain('{time}')
    expect(controls).toContain('aria-label=')
    if (locale.id !== 'en') {
      expect(controls).not.toContain('Meeting starts in')
      expect(setting).not.toContain('Remind, join and record')
      expect(notification.title).not.toBe('Join your meeting and record')
      expect(notification.body).not.toContain('recording will start automatically')
      expect(notification.button).not.toBe('Join and record')
    }
  }
})
