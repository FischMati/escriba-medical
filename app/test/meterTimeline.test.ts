import { afterEach, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { useEffect, useRef } from 'react'
import { silentSpeech, speechAt, speechBars, speechSample, type MeterPacket } from '../src/shared/speechWave'
import { LevelBars } from '../src/renderer/src/components/LevelBars'

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), useEffect: vi.fn(), useRef: vi.fn() }))
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks() })

it.each([14, 15, 16])('starts the %s px meter with five 1.75 by 4 px resting ticks', height => {
  const tree = LevelBars({ height, testId: 'meter' })
  const group = tree.props.children
  expect(group.props.strokeWidth).toBe(1.75)
  expect(group.props.strokeLinecap).toBe('round')
  expect(group.props.children).toHaveLength(5)
  for (const line of group.props.children) {
    const scale = Number(line.props.style.transform.slice(7, -1))
    expect(1.75 + scale * (height - 1.75)).toBe(4)
    expect(line.props.style.opacity).toBe(.45)
  }
})

it.each([14, 16])('provides the %s px reduced-motion marker before effects or media-change handlers run', height => {
  const tree = LevelBars({ height, testId: 'meter', stillBars: true })
  expect(tree.props['data-still-bars']).toBe(true)
  const scales = tree.props.children.props.children.map((line: any) => Number(line.props.style['--still-scale'].slice(7, -1)))
  expect(scales.map((scale: number) => 1.75 + scale * (height - 1.75))).toEqual([.35, .525, .7, .525, .35].map(value => 3 + value * (height - 3)))
  const css = readFileSync(new URL('../src/renderer/src/styles.css', import.meta.url), 'utf8')
  expect(css).toContain('@media (prefers-reduced-motion:reduce) { .recording-wave[data-still-bars=true] line { transform:var(--still-scale)!important;opacity:.835!important; } }')
  expect(LevelBars({ height, testId: 'meter' }).props['data-still-bars']).toBeUndefined()
})

it.each([
  { testId: 'widget-wave', restOpacity: undefined, expectedRest: .45 },
  { testId: 'note-wave', restOpacity: .7, expectedRest: .7 },
  { testId: 'opaque-meter', restOpacity: 1, expectedRest: 1 },
])('interpolates between level packets and settles at the resting opacity for $testId', ({ testId, restOpacity, expectedRest }) => {
  vi.useFakeTimers(); vi.setSystemTime(0)
  vi.stubGlobal('performance', { now: () => Date.now(), timeOrigin: 0 })
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  vi.stubGlobal('document', doc)
  let receive!: (p: MeterPacket) => void
  const media = Object.assign(new EventTarget(), { matches: false })
  vi.stubGlobal('window', { matchMedia: () => media, yogurt: { widget: { onLevel: (cb: typeof receive) => { receive = cb; return vi.fn() } } } })
  const bars = Array.from({ length: 5 }, () => ({
    style: { transform: '', opacity: '' },
    animate: vi.fn((_frames: Keyframe[], _timing: KeyframeAnimationOptions) => ({ startTime: 0, cancel: vi.fn() })),
  }))
  const svg = { querySelectorAll: () => bars, dataset: { live: '', level: '' } }
  vi.mocked(useRef).mockImplementation((value: unknown) => ({ current: value === null ? svg : value }) as never)
  LevelBars({ height: 16, testId, restOpacity })
  const cleanup = vi.mocked(useEffect).mock.calls[0][0]()
  expect(bars.every(bar => Number(bar.style.opacity) === expectedRest)).toBe(true)
  let anchor = silentSpeech
  const packet = () => { anchor = speechSample(anchor, { me: .7, them: 0 }, Date.now()); receive({ me: .7, them: 0, speech: anchor }) }
  packet()
  const line = bars[4]
  const ramp = line.animate.mock.calls[0][0]
  expect(ramp[0].opacity).toBe(expectedRest)
  expect(ramp.at(-1)!.opacity).toBe(1)
  const [frames, timing] = line.animate.mock.calls[1]
  expect(timing).toMatchObject({ delay: 300, duration: 900, iterations: Infinity })
  expect(line.animate.mock.results[1].value.startTime).toBe(0)
  // No renderer frame callback is delivered. Sample the submitted display timeline at 120 Hz.
  for (let bin = 0; bin < 12; bin++) {
    vi.advanceTimersByTime(100); packet()
    if (Date.now() < 300) continue
    for (let f = 0; f < 12; f++) {
      const t = Date.now() + f * 1000 / 120
      const index = ((t - 300) % 900) / 900 * (frames.length - 1)
      const scaleAt = (n: number) => Number(String(frames[n].transform).slice(7, -1))
      const a = Math.floor(index), b = Math.min(a + 1, frames.length - 1)
      const scale = scaleAt(a) + (scaleAt(b) - scaleAt(a)) * (index - a)
      const expected = 3 + 13 * speechBars(speechAt(anchor, t), false).heights[4]
      expect(Math.abs(1.75 + scale * (16 - 1.75) - expected)).toBeLessThan(.01)
    }
  }
  expect(line.animate).toHaveBeenCalledTimes(2) // steady packets do not restart travel
  vi.advanceTimersByTime(821)
  expect(svg.dataset).toMatchObject({ level: '0.00', live: '0' })
  expect(bars.every(bar => Number(bar.style.opacity) === expectedRest)).toBe(true)
  expect(line.animate.mock.results.every(result => result.value.cancel.mock.calls.length > 0)).toBe(true)
  media.matches = true; media.dispatchEvent(new Event('change')); packet()
  expect(svg.dataset.live).toBe('0')
  expect(line.animate.mock.calls.at(-1)![1].iterations).toBe(1)
  doc.visibilityState = 'hidden'; doc.dispatchEvent(new Event('visibilitychange'))
  expect(svg.dataset.live).toBe('0')
  if (typeof cleanup === 'function') cleanup()
  expect(vi.getTimerCount()).toBe(0)
})

// Model replacement compositing, including delayed effects and forwards fill, from the real submitted keyframes.
function meterTimeline({ height = 16, restOpacity = .45, reduced = false, stillBars = false, paused = false } = {}) {
  vi.useFakeTimers(); vi.setSystemTime(0)
  vi.stubGlobal('performance', { now: () => Date.now(), timeOrigin: 0 })
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }))
  let receive!: (packet: MeterPacket) => void
  const media = Object.assign(new EventTarget(), { matches: reduced })
  vi.stubGlobal('window', { matchMedia: () => media, yogurt: { widget: { onLevel: (cb: typeof receive) => { receive = cb; return () => {} } } } })
  type Frame = { transform: string; opacity: number }
  const bars = Array.from({ length: 5 }, () => {
    const effects: { frames: Frame[]; timing: KeyframeAnimationOptions; startTime: number; cancelled: boolean }[] = []
    const style = { transform: '', opacity: '' }
    return { style, animate(frames: Frame[], timing: KeyframeAnimationOptions) {
      const effect = { frames, timing, startTime: 0, cancelled: false }
      effects.push(effect)
      return Object.assign(effect, { cancel: () => { effect.cancelled = true } })
    }, read() {
      const fromScale = (value: string) => 1.75 + Number(value.slice(7, -1)) * (height - 1.75)
      let result = { height: fromScale(style.transform), opacity: Number(style.opacity) }
      for (const effect of effects) {
        const elapsed = Date.now() - effect.startTime - Number(effect.timing.delay ?? 0)
        if (effect.cancelled || elapsed < 0) continue
        const duration = Number(effect.timing.duration)
        const progress = effect.timing.iterations === Infinity ? elapsed % duration / duration : Math.min(1, elapsed / duration)
        const index = progress * (effect.frames.length - 1), a = Math.floor(index), b = Math.min(a + 1, effect.frames.length - 1)
        const start = effect.frames[a], end = effect.frames[b], mix = index - a
        result = { height: fromScale(start.transform) + (fromScale(end.transform) - fromScale(start.transform)) * mix,
          opacity: start.opacity + (end.opacity - start.opacity) * mix }
      }
      return result
    } }
  })
  const svg = { querySelectorAll: () => bars, dataset: { live: '', level: '' } }
  vi.mocked(useRef).mockImplementation((value: unknown) => ({ current: value === null ? svg : value }) as never)
  LevelBars({ height, restOpacity, stillBars, paused, testId: 'meter' })
  const cleanup = vi.mocked(useEffect).mock.calls[0][0]()
  return { receive: (speech: MeterPacket['speech']) => receive({ me: 0, them: 0, speech }),
    read: () => bars.map(bar => bar.read()), cleanup, svg }
}

it.each([
  { name: 'widget', height: 16, restOpacity: .45 },
  { name: 'note header', height: 14, restOpacity: .7 },
  { name: 'return indicator', height: 16, restOpacity: .45, stillBars: true },
  { name: 'reduced motion', height: 16, restOpacity: .45, reduced: true },
].flatMap(props => [0, 120].map(delay => ({ ...props, delay }))))('keeps displayed height and opacity continuous across the gate: $name, delay $delay ms', props => {
  const meter = meterTimeline(props)
  let source = silentSpeech
  const packets = Array.from({ length: 12 }, (_, i) => {
    // Cross the learned floor's opening/closing thresholds at the capture packet cadence.
    source = speechSample(source, { me: ((i % 2 ? -44.5 : -39.5) + 60) / 60, them: 0 }, i * 100, -50)
    return source
  })
  expect(packets.map(packet => packet.speaking)).toEqual(Array.from({ length: 12 }, (_, i) => i % 2 === 0))
  for (const packet of packets) setTimeout(() => meter.receive(packet), packet.at + props.delay)
  let previous = meter.read(), maxHeight = 0, maxOpacity = 0
  // Sample the submitted compositor timeline, not just the latest inline style.
  for (let frame = 1; frame <= 140; frame++) {
    vi.advanceTimersByTime(frame * 1000 / 60 - Date.now())
    const current = meter.read()
    current.forEach((bar, i) => {
      maxHeight = Math.max(maxHeight, Math.abs(bar.height - previous[i].height))
      maxOpacity = Math.max(maxOpacity, Math.abs(bar.opacity - previous[i].opacity))
    })
    previous = current
  }
  // Maximum smoothstep-envelope and wave velocity over one 60 Hz frame, with sampling tolerance.
  expect.soft(maxOpacity, 'opacity step between consecutive display frames').toBeLessThan((1 - props.restOpacity) * 1.5 / 300 * (1000 / 60) + .002)
  expect.soft(maxHeight, 'height step between consecutive display frames').toBeLessThan((props.height - 3) * .7 * (1.5 / 300 + .89 * Math.PI / 900) * (1000 / 60) + .02)
  for (const bar of meter.read()) { expect(bar.height).toBeCloseTo(4); expect(bar.opacity).toBeCloseTo(props.restOpacity) }
  if (typeof meter.cleanup === 'function') meter.cleanup()
  expect(vi.getTimerCount()).toBe(0)
})

it('lets a stale stream settle before restarting smoothly from rest', () => {
  const meter = meterTimeline()
  meter.receive(speechSample(silentSpeech, { me: .7, them: 0 }, 0))
  vi.advanceTimersByTime(2000)
  const before = meter.read()
  meter.receive({ at: 1880, drive: .8, phase: 700, speaking: true })
  expect(meter.read()).toEqual(before)
  vi.advanceTimersByTime(100)
  expect(meter.read()[0].opacity).toBeGreaterThan(.45)
  if (typeof meter.cleanup === 'function') meter.cleanup()
  expect(vi.getTimerCount()).toBe(0)
})

it.each([{ reduced: true }, { paused: true }])('preserves the still marker when %s', state => {
  const meter = meterTimeline({ ...state, stillBars: true })
  meter.receive(speechSample(silentSpeech, { me: .7, them: 0 }, 0))
  const marker = meter.read()
  expect(marker.map(bar => bar.opacity)).toEqual(Array(5).fill(.835))
  expect(marker.map(bar => bar.height)).toEqual([.35, .525, .7, .525, .35].map(value => 3 + value * 13))
  vi.advanceTimersByTime(2000)
  expect(meter.read()).toEqual(marker)
  expect(meter.svg.dataset.live).toBe('0')
  if (typeof meter.cleanup === 'function') meter.cleanup()
})
