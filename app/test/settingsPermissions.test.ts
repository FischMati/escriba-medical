import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { PermissionRow } from '../src/renderer/src/components/PermissionRow'
import { NextMeetingSetting } from '../src/renderer/src/screens/Settings'
import type { Access, PermissionKind } from '../src/shared/types'

const row = (kind: PermissionKind, status: Access) => renderToStaticMarkup(createElement(PermissionRow, { kind, status, onAsk() {} }))
const action = (html: string) => html.match(/<button\b[\s\S]*?<\/button>/)?.[0] ?? ''

describe('permission action hierarchy', () => {
  it('offers a primary Turn on without a redundant badge for permissions it can request', () => {
    for (const kind of ['mic', 'systemAudio', 'calendar', 'notifications'] as const) {
      const html = row(kind, 'unknown')
      expect(html).not.toContain('Not set up')
      expect(action(html)).toContain('primary')
      expect(action(html)).toContain('permission-ask')
      expect(action(html)).toContain('Turn on')
    }
  })
  it('keeps denied recording/calendar actions prominent but routes to Settings', () => {
    for (const kind of ['mic', 'systemAudio', 'calendar'] as const) {
      expect(action(row(kind, 'denied'))).toContain('primary')
      expect(action(row(kind, 'denied'))).toContain('permission-open')
      expect(action(row(kind, 'denied'))).toContain('Turn on')
    }
  })
  it('opens Settings for Accessibility and previously requested notifications without claiming access', () => {
    for (const [kind, status] of [['accessibility', 'unknown'], ['accessibility', 'denied'], ['notifications', 'asked'], ['notifications', 'denied']] as const) {
      const html = row(kind, status)
      expect(action(html)).toContain('primary')
      expect(action(html)).toContain('permission-open')
      expect(action(html)).toContain('Open System Settings')
      expect(action(html)).not.toContain('permission-ask')
      expect(html).not.toContain('>On<')
    }
  })
  it('shows On plus a secondary Manage once access is granted', () => {
    for (const kind of ['mic', 'systemAudio', 'calendar', 'notifications', 'accessibility'] as const) {
      const html = row(kind, 'granted')
      expect(html).toContain('>On<')
      expect(action(html)).toContain('Manage')
      expect(action(html)).toContain('permission-open')
      expect(action(html)).not.toContain('primary')
    }
  })
  it('does not offer an action the organization prohibits', () => {
    for (const kind of ['mic', 'systemAudio', 'calendar', 'notifications', 'accessibility'] as const) {
      expect(row(kind, 'restricted')).toContain('Managed by your organization')
      expect(action(row(kind, 'restricted'))).toBe('')
    }
  })
})

afterEach(() => { vi.unstubAllGlobals() })

it.each([
  ['darwin', 'Beside the Yogurt icon in the menu bar.'],
  ['win32', 'In the tooltip of the Yogurt icon in the notification area.'],
  ['linux', 'In the tooltip of the Yogurt icon in the tray.'],
])('shows the next meeting switch and its location only when the icon is visible on %s', (os, description) => {
  vi.stubGlobal('window', { yogurt: { os } })
  for (const visible of [false, true]) for (const on of [false, true]) {
    const html = renderToStaticMarkup(createElement(NextMeetingSetting, { visible, on, onChange() {} }))
    if (!visible) expect(html).toBe('')
    else {
      expect(html).toContain('for="settings-next-meeting"')
      expect(html).toContain('Show the next meeting')
      expect(action(html)).toContain('aria-describedby="next-meeting-description"')
      expect(html).toContain(`<p id="next-meeting-description" class="settings-description">${description}</p>`)
      expect(html).toContain(`id="settings-next-meeting" role="switch" aria-checked="${on}"`)
    }
  }
})
