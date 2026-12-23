import { afterEach, expect, it, vi } from 'vitest'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { Transcript } from '../src/renderer/src/components/Transcript'
import { forgetScroll, rememberScrollPositions } from '../src/renderer/src/useScrollMemory'
import type { Segment } from '../src/shared/types'

vi.mock('react', async original => ({ ...await original<typeof import('react')>(),
  useState: vi.fn(), useRef: vi.fn(), useMemo: vi.fn(), useCallback: (fn: unknown) => fn,
  useEffect: vi.fn(), useLayoutEffect: vi.fn(),
}))
vi.mock('../src/renderer/src/useLoadingState', () => ({ useLoadingState: () => 'ready' }))
vi.mock('../src/renderer/src/i18n', () => ({ useLanguage() {} }))
const disposers: (() => void)[] = []
afterEach(() => { disposers.splice(0).forEach(dispose => dispose()); forgetScroll('transcript/meeting'); vi.unstubAllGlobals(); vi.clearAllMocks() })

class Viewport extends EventTarget {
  clientHeight = 400
  scrollHeight = 2000
  private top = 0
  get scrollTop() { return this.top }
  set scrollTop(value: number) { this.top = Math.max(0, Math.min(value, this.scrollHeight - this.clientHeight)) }
  scrollTo({ top }: ScrollToOptions) { this.scrollTop = top!; this.dispatchEvent(new Event('scroll')) }
  querySelector() { return null }
}
function elements(node: ReactNode): ReactElement<any>[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!node || typeof node !== 'object' || !('props' in node)) return []
  const el = node as ReactElement<any>
  return [el, ...elements(el.props.children)]
}
function harness(recording = true, lineCount = 1) {
  const states: unknown[] = [], refs: { current: unknown }[] = [], memos: { value: unknown; deps?: readonly unknown[] }[] = []
  const effects: { deps?: readonly unknown[]; cleanup?: () => void }[] = []
  const el = new Viewport(), scroll = { current: el as unknown as HTMLElement }
  let dirty = false, tree: ReactNode, active = true, replacing = false
  const listeners = new Set<(line: Segment) => void>()
  const line = (startMs: number): Segment => ({ id: startMs, meetingId: 'meeting', track: 'them', speaker: null, startMs, endMs: startMs + 1000, text: `We reviewed item ${startMs}.` })
  const off = () => () => {}
  vi.stubGlobal('window', { matchMedia: () => ({ matches: true }), yogurt: {
    transcript: { get: async () => Array.from({ length: lineCount }, (_, i) => line(i * 1000)), draft: async () => [], onDraft: off, onSpeakers: off, onReplaced: off, onPartial: off,
      onSegment: (fn: (line: Segment) => void) => { listeners.add(fn); return () => listeners.delete(fn) } },
    audio: { tracks: async () => [], onDeleted: off }, meetings: { onChange: off },
  } })
  const changed = (deps?: readonly unknown[], old?: readonly unknown[]) => !deps || !old || deps.some((value, i) => value !== old[i])
  const render = async () => {
    let passes = 0
    do {
      if (++passes > 20) throw new Error('Render loop')
      dirty = false
      let state = 0, ref = 0, memo = 0
      vi.mocked(useState).mockImplementation((initial?: unknown): [unknown, (next: unknown) => void] => {
        const i = state++
        if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial
        return [states[i], next => { const value = typeof next === 'function' ? next(states[i]) : next; if (!Object.is(value, states[i])) { states[i] = value; dirty = true } }]
      })
      vi.mocked(useRef).mockImplementation(initial => refs[ref++] ??= { current: initial })
      vi.mocked(useMemo).mockImplementation((make, deps) => {
        const i = memo++
        if (!memos[i] || changed(deps, memos[i].deps)) memos[i] = { value: make(), deps }
        return memos[i].value
      })
      vi.mocked(useEffect).mockClear(); vi.mocked(useLayoutEffect).mockClear()
      tree = Transcript({ id: 'meeting', recording, active, replacing, processing: replacing, scroll, inline: true })
      const calls = [...vi.mocked(useLayoutEffect).mock.calls, ...vi.mocked(useEffect).mock.calls]
      const pending = calls.map(([run, deps], i) => ({ run, deps, i })).filter(({ deps, i }) => changed(deps, effects[i]?.deps))
      pending.forEach(({ i }) => effects[i]?.cleanup?.())
      pending.forEach(({ run, deps, i }) => { effects[i] = { deps, cleanup: run() || undefined } })
      for (let i = 0; i < 6; i++) await Promise.resolve()
    } while (dirty)
  }
  const unmount = () => effects.splice(0).forEach(effect => effect.cleanup?.())
  disposers.push(unmount)
  return { el, render, unmount, get: (id: string) => elements(tree).find(el => el.props['data-testid'] === id),
    activate: async (value: boolean) => { rememberScrollPositions(); active = value; await render() },
    replace: async () => { replacing = true; await render() },
    append: async (at: number) => { el.scrollHeight += 200; listeners.forEach(fn => fn(line(at))); await render() },
    read: (top: number) => { el.scrollTop = top; el.dispatchEvent(new Event('scroll')) },
  }
}

it('follows new live lines only at the bottom, restores reading, and lets Latest resume following', async () => {
  const h = harness(); await h.render()
  expect(h.el.scrollTop).toBe(1600)
  await h.append(1000); expect(h.el.scrollTop).toBe(1800)
  h.read(650); await h.append(2000); expect(h.el.scrollTop).toBe(650)
  expect(h.get('transcript-latest')).toBeDefined()
  await h.activate(false); h.el.scrollTop = 120
  await h.append(3000); expect(h.el.scrollTop).toBe(120)
  await h.activate(true); expect(h.el.scrollTop).toBe(650)
  h.get('transcript-latest')!.props.onClick(); await h.render()
  expect(h.el.scrollTop).toBe(2200)
  await h.activate(false); h.el.scrollTop = 0
  await h.append(4000); await h.activate(true)
  expect(h.el.scrollTop).toBe(2400)
  expect(h.get('transcript-latest')).toBeUndefined()
  rememberScrollPositions(); h.unmount()
  const back = harness(); back.el.scrollHeight = 3200; await back.render()
  expect(back.el.scrollTop).toBe(2800)
})

it('starts a past transcript at the top and restores it when the note is reopened', async () => {
  const h = harness(false); h.el.scrollTop = 800; await h.render()
  expect(h.el.scrollTop).toBe(0)
  h.read(720); rememberScrollPositions(); h.unmount()
  const back = harness(false); await back.render()
  expect(back.el.scrollTop).toBe(720)
})

it('resets a replacement only on its first visible visit, leaving other tabs alone', async () => {
  const h = harness(false); await h.render(); h.read(700)
  await h.activate(false); h.el.scrollTop = 350
  await h.replace(); expect(h.el.scrollTop).toBe(350)
  await h.activate(true); expect(h.el.scrollTop).toBe(0)
  h.read(500); await h.activate(false); h.el.scrollTop = 100
  await h.activate(true); expect(h.el.scrollTop).toBe(500)
})

it('keeps earlier live lines expanded when reopening a long transcript', async () => {
  const h = harness(true, 400); await h.render()
  expect(h.get('transcript-earlier')).toBeDefined()
  h.get('transcript-earlier')!.props.onClick(); await h.render()
  expect(h.get('transcript-earlier')).toBeUndefined()
  h.read(600); rememberScrollPositions(); h.unmount()
  const back = harness(true, 400); await back.render()
  expect(back.get('transcript-earlier')).toBeUndefined()
  expect(back.el.scrollTop).toBe(600)
})
