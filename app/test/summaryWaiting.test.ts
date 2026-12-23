import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it } from 'vitest'
import { setLanguage } from '../src/shared/i18n'
import { SummaryWaiting } from '../src/renderer/src/components/SummaryWaiting'

afterEach(() => setLanguage('en'))

it('announces summarizing once, with a decorative two-section outline', () => {
  const html = renderToStaticMarkup(createElement(SummaryWaiting))
  expect(html).toContain('data-testid="note-enhanced-waiting"')
  expect(html).toContain('aria-live="polite"')
  expect(html).toContain('class="summary-outline" aria-hidden="true"')
  expect(html.match(/summary-outline-heading/g)).toHaveLength(2)
  expect(html.match(/class="summary-outline-bullet"/g)).toHaveLength(4)
  expect(html.match(/Summarizing…/g)).toHaveLength(1)
  expect(html).toContain('sr-only')
  expect(html).not.toContain('Reading a long meeting')
})

it('uses the actual long-meeting part and localizes both labels', () => {
  expect(renderToStaticMarkup(createElement(SummaryWaiting, { part: { part: 2, of: 4 } })))
    .toContain('Summarizing… Part 2 of 4')
  setLanguage('fr')
  expect(renderToStaticMarkup(createElement(SummaryWaiting))).toContain('Résumé en cours…')
  const html = renderToStaticMarkup(createElement(SummaryWaiting, { part: { part: 2, of: 4 } }))
  expect(html).toContain('Résumé en cours… Partie 2 sur 4')
  expect(html.match(/Résumé en cours…/g)).toHaveLength(1)
})

it('announces the actual part without a visible label during a rewrite', () => {
  const reading = renderToStaticMarkup(createElement(SummaryWaiting, { outline: false, part: { part: 2, of: 4 } }))
  expect(reading).toContain('Summarizing… Part 2 of 4')
  expect(reading).toContain('aria-live="polite"')
  expect(reading).not.toContain('summary-outline')
  expect(reading).toContain('sr-only')
})

it('shows one quiet line while transcription and speaker identification finish', () => {
  const html = renderToStaticMarkup(createElement(SummaryWaiting, { transcribing: true }))
  expect(html).toContain('role="status"')
  expect(html).toContain('Summary starts after the transcript')
  expect(html).not.toContain('summary-outline')
  expect(html).not.toContain('summary-waiting')
  expect(html).not.toContain('Reading the transcript')
})
