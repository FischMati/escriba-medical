import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { RecordingPill } from '../src/renderer/src/components/RecordingPill'
import { Logo } from '../src/renderer/src/components/Logo'

it.each([false, true])('keeps the same mark, meter and timer mounted (expanded %s)', expanded => {
  const html = renderToStaticMarkup(createElement(RecordingPill, { time: '1:02:03', expanded, muted: true }, createElement('p', { role: 'status' }, 'Microphone unavailable')))
  expect(html).toContain(renderToStaticMarkup(createElement(Logo, { size: 24, className: 'text-white' })))
  expect(html).toContain('aria-label="Escriba Medical"')
  expect(html.match(/data-testid="logo"/g)).toHaveLength(1)
  expect(html).toContain('widget-time')
  expect(html).toContain('1:02:03')
  expect(html.indexOf('data-testid="logo"')).toBeLessThan(html.indexOf('data-testid="widget-wave"'))
  expect(html.indexOf('data-testid="widget-wave"')).toBeLessThan(html.indexOf('data-testid="widget-time"'))
  expect(html).not.toContain('padding-left')
  expect(html).toContain('aria-label="Recording"')
  expect(html).toContain('widget-mic-off')
  expect(html).toContain('widget-brand')
  expect(html).toContain('non-scaling-stroke')
  expect(html).toContain('<p role="status">Microphone unavailable</p>')
})

it('retains the caller interactions and accessible name', () => {
  const html = renderToStaticMarkup(createElement(RecordingPill, { time: '1:02:03', role: 'button', tabIndex: 0, 'aria-label': 'Recording review' }, createElement('button', null, 'Stop recording')))
  expect(html).toContain('1:02:03')
  expect(html).toContain('data-testid="logo"')
  expect(html).toContain('role="button"')
  expect(html).toContain('tabindex="0"')
  expect(html).toContain('aria-label="Recording review"')
  expect(html).toContain('<button>Stop recording</button>')
})

it('changes only state attributes when opening, preserving the mounted header structure', () => {
  const render = (expanded: boolean) => renderToStaticMarkup(createElement(RecordingPill, { time: '0:24', expanded, muted: true }))
  expect(render(false).replace('data-open="false"', 'data-open="true"')).toBe(render(true))
})
