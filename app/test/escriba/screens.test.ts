import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { Logo } from '../../src/renderer/src/components/Logo'
import { RecordingPill } from '../../src/renderer/src/components/RecordingPill'
import { toClipboard, toMarkdownFile } from '../../src/shared/exportNotes'
import { setLanguage } from '../../src/shared/i18n'
import type { Meeting } from '../../src/shared/types'

afterEach(() => { setLanguage('en'); vi.unstubAllGlobals(); vi.resetModules() })

it.each([false, true])('the recorder carries the Medical mark next to its meter and timer (expanded %s)', expanded => {
  const pill = renderToStaticMarkup(createElement(RecordingPill, { time: '1:02:03', expanded, muted: true }, createElement('p', { role: 'status' }, 'Sin micrófono')))
  const mark = renderToStaticMarkup(createElement(Logo, { size: 24, className: 'text-white' }))
  expect(pill.split(mark)).toHaveLength(2)
  expect(mark).toContain('aria-label="Escriba Medical"')
  const at = ['data-testid="logo"', 'data-testid="widget-wave"', 'data-testid="widget-time"'].map(part => pill.indexOf(part))
  expect(at.every(i => i > 0)).toBe(true)
  expect(at).toEqual([...at].sort((a, b) => a - b))
  expect(pill).toContain('<p role="status">Sin micrófono</p>')
})

it('holds a single meter frame on the welcome illustration, besides the mark, which has bars too', () => {
  const still = renderToStaticMarkup(createElement(RecordingPill, { time: '0:24', illustration: true })).replace(/<svg data-testid="logo"[\s\S]*?<\/svg>/, '')
  expect([...still.matchAll(/<rect[^>]*height="(\d+)"/g)].map(bar => Number(bar[1]))).toEqual([8, 10, 12, 10, 8])
})

it('credits Escriba Medical, with its own page, wherever a session is copied or saved', () => {
  const page = 'fischmati.github.io/escriba-medical'
  const session: Meeting = { id: 's', title: 'Control anual', startedAt: new Date(2026, 9, 29, 10, 30).getTime(), endedAt: null, eventId: null, app: null, attendees: [], state: 'done', language: null, titleSource: 'user' }
  expect(toMarkdownFile(session, 'Nota', []).split('\n')[2]).toMatch(new RegExp(` · Recorded with \\[Escriba Medical\\]\\(https://${page.replaceAll('.', '\\.')}\\)$`))
  setLanguage('ja')
  const { text, html } = toClipboard('計画', true)
  expect(text).toBe(`計画\n\nEscriba Medical で録音 · ${page}`)
  expect(html).toContain(`href="https://${page}"`)
  expect(html).toContain(`>Escriba Medical</a> で録音 · ${page}`)
  expect(text + html).not.toMatch(/yogurt/i)
})

it.each([
  ['nothing turned on', { granola: false, mcp: false, companion: false, autoExport: false }, ['general', 'notifications', 'recording', 'connections', 'storage']],
  ['Granola on', { granola: true, mcp: false, companion: false, autoExport: false }, ['general', 'notifications', 'recording', 'connections', 'import', 'storage']],
])('Settings leaves out what a session could leave the vault through (%s)', async (_name, features, shown) => {
  vi.resetModules(); vi.stubGlobal('window', { escriba: { features } })
  const { settingsSections, isAppRoute } = await import('../../src/shared/routes')
  const { sectionFor } = await import('../../src/renderer/src/settingsSections')
  const { medicalFeature } = await import('../../src/escriba/sections')
  expect(settingsSections).toEqual(shown)
  // an old address opens General instead of a page that is not offered
  for (const hidden of ['dictation', 'shared-links', 'beta']) expect(sectionFor(hidden)).toBe('general')
  expect(isAppRoute('/settings/beta')).toBe(false)
  expect(medicalFeature('granola')).toBe(features.granola)
  expect(medicalFeature('mcp')).toBe(false)
})
