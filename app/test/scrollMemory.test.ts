import { afterEach, expect, it, vi } from 'vitest'
import { forgetScroll, rememberedScroll, rememberScrollPositions, useScrollMemory } from '../src/renderer/src/useScrollMemory'

const effects = vi.hoisted(() => [] as (() => void | (() => void))[])
vi.mock('react', () => ({ useRef: () => ({ current: null }), useLayoutEffect: (run: () => void | (() => void)) => effects.push(run) }))
afterEach(() => { effects.length = 0; forgetScroll('notes'); forgetScroll('transcript') })

it('lets only the active panel remember the shared page viewport and forgets an explicit tab reset', () => {
  const el = Object.assign(new EventTarget(), { clientHeight: 400, scrollTop: 120 }) as unknown as HTMLElement
  const shared = { current: el }
  expect(useScrollMemory('notes', true, shared)).toBe(shared)
  const cleanup = effects.pop()!()
  expect(el.scrollTop).toBe(0)
  expect(rememberedScroll('notes')).toBeUndefined() // Callers such as Agenda can still choose their first-visit default.
  el.scrollTop = 120
  el.dispatchEvent(new Event('scroll'))
  expect(rememberedScroll('notes')).toBe(120)
  useScrollMemory('transcript', false, shared)
  expect(effects.pop()!()).toBeUndefined()
  el.scrollTop = 240
  rememberScrollPositions()
  expect(rememberedScroll('notes')).toBe(240)
  expect(rememberedScroll('transcript')).toBeUndefined()
  cleanup?.()
  el.scrollTop = 0
  useScrollMemory('notes', true, shared)
  const restored = effects.pop()!()
  expect(el.scrollTop).toBe(240)
  restored?.()
  forgetScroll('notes')
  expect(rememberedScroll('notes')).toBeUndefined()
})

class Viewport extends EventTarget {
  clientHeight = 400
  scrollHeight = 2000
  private top = 0
  get scrollTop() { return this.top }
  set scrollTop(top: number) { this.top = Math.max(0, Math.min(top, this.scrollHeight - this.clientHeight)) }
}

it.each([false, true])('uses a smart first visit, then keeps the reading position across remounts (live=%s)', live => {
  const el = new Viewport(), shared = { current: el as unknown as HTMLElement }
  const mount = () => { useScrollMemory('transcript', true, shared, live); return effects.pop()!() }
  let cleanup = mount()
  expect(el.scrollTop).toBe(live ? 1600 : 0)
  el.scrollTop = 600; el.dispatchEvent(new Event('scroll'))
  cleanup?.()
  el.scrollTop = 0; el.scrollHeight = 2500
  cleanup = mount()
  expect(el.scrollTop).toBe(600)
  el.scrollTop = el.scrollHeight; rememberScrollPositions()
  cleanup?.()
  el.scrollTop = 0; el.scrollHeight = 3000
  cleanup = mount()
  expect(el.scrollTop).toBe(live ? 2600 : 2100)
  cleanup?.()
})

it('does not save a hidden shared panel or overwrite another tab while loading', () => {
  const el = new Viewport(), shared = { current: el as unknown as HTMLElement }
  el.scrollTop = 800
  useScrollMemory('transcript', false, shared, true)
  expect(effects.pop()!()).toBeUndefined()
  expect(el.scrollTop).toBe(800)
  expect(rememberedScroll('transcript')).toBeUndefined()
})
