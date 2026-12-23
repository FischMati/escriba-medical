import { createElement } from 'react'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { LevelBars } from '../src/renderer/src/components/LevelBars'
import { RecordingPill } from '../src/renderer/src/components/RecordingPill'
import { WelcomeArt } from '../src/renderer/src/components/OnboardingArt'

it('holds a single meter frame on the welcome illustration and uses the live meter on the recorder', () => {
  const render = (illustration: boolean, expanded = false) => renderToStaticMarkup(createElement(RecordingPill, { time: '0:24', illustration, expanded }))
  const sample = render(true)
  expect(sample).toMatch(/<svg data-testid="widget-wave"/)
  expect(sample.match(/<rect /g)).toHaveLength(5)
  expect([...sample.matchAll(/<rect[^>]*width="1.75" height="(\d+)"/g)].map(match => Number(match[1]))).toEqual([8, 10, 12, 10, 8])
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

it('rests both permission lanes at 3 by 7 px while keeping their speaking endpoints and reduced-motion pose', () => {
  const css = readFileSync(new URL('../src/renderer/src/setup.css', import.meta.url), 'utf8')
  expect(css).toContain('.ob-wave i { width:3px;height:22px;border-radius:3px;background:var(--control-pressed);transform:scaleY(calc(7 / 22)); }')
  expect(css).toContain('@keyframes ob-speech { from { transform:scaleY(calc(7 / 22)); } to { transform:scaleY(calc(.136364 + var(--peak) * .863636)); } }')
  expect(css).toContain('.ob-lane[data-active=true] .ob-wave i { background:var(--accent);transform:scaleY(calc(.136364 + var(--peak) * .65)); }')
  expect(css).toContain('animation:ob-speech var(--phrase-duration) var(--phrase) var(--lag) infinite;')
})

it('keeps the welcome pill in the static illustration layout, without native morph positioning', () => {
  const html = renderToStaticMarkup(createElement(WelcomeArt))
  expect(html).toContain(renderToStaticMarkup(createElement(RecordingPill, { illustration: true, time: '0:24' })))
  expect(html).not.toContain('widget-morph')
})
