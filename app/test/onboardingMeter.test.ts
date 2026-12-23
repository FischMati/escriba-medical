import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { LevelBars } from '../src/renderer/src/components/LevelBars'
import { RecordingPill } from '../src/renderer/src/components/RecordingPill'
import { WelcomeArt } from '../src/renderer/src/components/OnboardingArt'

it('holds a single meter frame on the welcome illustration and uses the live meter on the recorder', () => {
  const render = (illustration: boolean, expanded = false) => renderToStaticMarkup(createElement(RecordingPill, { time: '0:24', illustration, expanded }))
  const sample = render(true)
  expect(sample).toMatch(/<svg data-testid="widget-wave"/)
  // besides the logo, which Escriba draws with bars too
  expect(sample.replace(/<svg data-testid="logo"[\s\S]*?<\/svg>/, '').match(/<rect /g)).toHaveLength(5)
  expect(sample).not.toContain('non-scaling-stroke')
  expect(sample).toContain('data-testid="logo"')
  expect(sample).toContain('widget-time')
  expect(sample).toContain('width="15" height="16"')
  const live = renderToStaticMarkup(createElement(LevelBars, { height: 16, testId: 'widget-wave', className: 'text-[var(--pill-accent)]' }))
  expect(render(false)).toContain(live)
  expect(render(false)).toContain('data-testid="logo"')
  expect(render(false)).toContain('widget-time')
  const expanded = render(false, true)
  expect(expanded).toContain('data-testid="logo"')
  expect(expanded).toContain(live)
  expect(live.match(/non-scaling-stroke/g)).toHaveLength(5)
})

it('keeps the welcome pill in the static illustration layout, without native morph positioning', () => {
  const html = renderToStaticMarkup(createElement(WelcomeArt))
  expect(html).toContain(renderToStaticMarkup(createElement(RecordingPill, { illustration: true, time: '0:24' })))
  expect(html).not.toContain('widget-morph')
})
