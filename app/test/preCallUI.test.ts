import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { MeetingReminderSetting } from '../src/renderer/src/components/MeetingReminderSetting'
import { PreparedRecording } from '../src/renderer/src/components/PreparedRecording'
import { PreCallStatus, preCallStatus } from '../src/renderer/src/escriba/PreCallStatus'
import { RecorderContext } from '../src/renderer/src/recorder'
import { LOCALES, setLanguage } from '../src/shared/i18n'
import { preCallCopy, type PreCallState } from '../src/shared/preCall'

const state: PreCallState = { meetingId: 'note', start: 180_000, phase: 'countdown', earlyStart: true }
// In production the prepared note publishes its props for the persistent button in Workspace.
vi.mock('../src/renderer/src/components/StartRecording', async original => {
  const actual = await original<typeof import('../src/renderer/src/components/StartRecording')>()
  return { ...actual, StartRecording: actual.RecordingButton }
})
afterEach(() => { setLanguage('en'); vi.useRealTimers() })
const render = (state: PreCallState | null) => renderToStaticMarkup(createElement(RecorderContext.Provider,
  { value: { view: null, recording: false, stop: () => false, stopped: undefined } },
  createElement(PreparedRecording, { state, starting: false, onStart() {}, onCancel() {} })))
  + (state ? renderToStaticMarkup(createElement(PreCallStatus, { state })) : '')

it('counts actual seconds without negative time or repeated screen reader announcements', () => {
  vi.useFakeTimers(); vi.setSystemTime(0)
  expect(preCallStatus(state, 0)).toBe('Meeting starts in 3m 0s')
  expect(preCallStatus(state, 1000)).toBe('Meeting starts in 2m 59s')
  expect(preCallStatus(state, 190_000)).toBe('Waiting for your call.')
  const html = render(state)
  expect(html).toContain('role="timer" aria-live="off"')
  expect(html).toContain('data-testid="recording-choices"')
  expect(html).toContain('aria-label="Starts in 3:00. Start now"')
})

it('keeps the normal prepared note action and makes early-start guidance truthful without Accessibility', () => {
  vi.useFakeTimers(); vi.setSystemTime(0)
  expect(render(null)).toContain('Start recording')
  expect(render(null)).not.toContain('pre-call-status')
  expect(render({ ...state, earlyStart: false })).toContain('Recording waits for a detected call.')
  expect(render({ ...state, earlyStart: false })).not.toContain('Recording can start early')
  expect(render({ ...state, phase: 'cancelled' })).not.toContain('Start now')
})

it.each(['notDetermined', 'denied', 'error'] as const)('keeps the calendar connection path available for %s', calendar => {
  const html = renderToStaticMarkup(createElement(MeetingReminderSetting, { value: 'before-calendar', calendar, onChange() {}, onConnect() {} }))
  expect(html).toContain('Connect calendar')
  expect(html).toContain('<label for=')
  expect(html).toContain('aria-describedby=')
  expect(html.match(/<option /g)).toHaveLength(3)
  expect(html).not.toContain('disabled')
})

it('renders localized setting and countdown text with intact accessible controls in every locale', () => {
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
