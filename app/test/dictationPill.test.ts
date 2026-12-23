import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import type { DictationView } from '../src/shared/dictation'
import { DictationPill } from '../src/renderer/src/windows/Dictation'

const pill = (view: DictationView) => renderToStaticMarkup(createElement(DictationPill, { view }))
const css = readFileSync(new URL('../src/renderer/src/styles.css', import.meta.url), 'utf8')
/** the states a pill rule (styles.css) leaves out: `.dictation-capsule:not([data-state=…],…) <rule>` */
const leftOut = (rule: string) => [...css.match(new RegExp(`^\\.dictation-capsule:not\\(([^)]*)\\) ${rule.replace(/[.*{}>]/g, '\\$&')}`, 'm'))![1]
  .matchAll(/data-state=(\w+)/g)].map(m => m[1]).sort()

it('shows the live wave while listening and clears the contents when hidden', () => {
  const html = pill({ state: 'listening' })
  expect(html).toContain('widget-pill dictation-capsule')
  expect(html).toContain('dictation-wave')
  expect(html).not.toContain('<path')
  expect(html.replace(/<[^>]*>/g, '')).toBe('')
  expect(pill({ state: 'hidden' })).toBe('')
})

// an empty black capsule while the start sound played, then the bars came in: it looked half drawn (12-09)
it('shows its bars at rest from the first frame while the start sound plays, the same as listening: it just doesn\'t say it listens yet', () => {
  const html = pill({ state: 'starting' })
  expect(html).toContain('widget-pill dictation-capsule')
  expect(html).toContain('data-state="starting"')
  expect(html).toContain('dictation-wave')
  expect(html).not.toContain('data-icon="LoaderCircle"')
  expect(html).not.toContain('aria-label')
  expect(html.replace(/<[^>]*>/g, '')).toBe('')
  // the bars are hidden, and fade, in every state but these two: none while it starts, none into listening
  expect(leftOut('.recording-wave { opacity:0; }')).toEqual(['listening', 'starting'])
  expect(leftOut('.dictation-meter > * { transition:opacity')).toEqual(['listening', 'starting'])
})

// a cold speech model: the spinner from the pill's first frame, not resting bars first, nor a fade in from nothing (12-09)
it('shows only the spinner while the speech model loads, at once: it fades in only over the bars it takes over from', () => {
  const html = pill({ state: 'loading' })
  expect(html).toContain('data-testid="dictation-loading"')
  expect(html).not.toContain('dictation-wave')
  expect(html).toContain('aria-label="Loading…"')
  expect(css).toContain('@starting-style { .dictation-meter:has(.recording-wave) [data-icon=LoaderCircle] { opacity:0; } }')
})

it('cross-fades the live meter to the reduced-motion-aware setup spinner through delivery', () => {
  for (const state of ['finishing', 'pasting'] as const) {
    const html = pill({ state })
    expect(html).toContain('widget-pill dictation-capsule')
    expect(html).toContain('dictation-wave')
    expect(html).toContain('data-icon="LoaderCircle"')
    expect(html.match(/<path\b/g)).toHaveLength(1)
    expect(html).toContain('animate-spin motion-reduce:animate-none')
    expect(html).toContain('aria-label="Finishing…"')
    expect(html.replace(/<[^>]*>/g, '')).toBe('')
  }
})

it.each([
  ['clipboard', 'Couldn’t copy. Try again.'],
  ['microphone-blocked', 'Allow microphone access to dictate.'],
  ['microphone-device', 'Check your microphone and try again.'],
  ['model', 'Finish speech model setup in Yogurt.'],
  ['read', "Couldn't hear that. Try again."],
] as const)('keeps the recovery message for %s', (problem, message) => {
  const html = pill({ state: 'error', problem, maxWidth: 320 })
  expect(html).toContain('max-width:320px')
  expect(html).toContain(message.replaceAll("'", '&#x27;'))
  expect(html.includes('<button')).toBe(problem === 'microphone-blocked' || problem === 'model')
  expect(html).not.toContain('data-icon="LoaderCircle"')
})
