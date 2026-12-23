import { isValidElement, type ReactNode, type ReactElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Enhanced } from '../src/renderer/src/screens/Note'
import { Editor } from '../src/renderer/src/components/Editor'
import { SummaryWaiting } from '../src/renderer/src/components/SummaryWaiting'
import { PageUndo } from '../src/renderer/src/pageUndo'
import { summaryPresentation } from '../src/renderer/src/summaryPresentation'
import type { NoteView } from '../src/shared/types'

const hooks = vi.hoisted(() => ({ values: [] as unknown[], refs: [] as { current: unknown }[],
  effects: [] as { deps: unknown[]; run: () => void | (() => void); cleanup?: () => void; pending: boolean }[],
  state: 0, ref: 0, effect: 0, dirty: false, reduced: false }))
vi.mock('react', async original => {
  const effect = (run: () => void | (() => void), deps: unknown[]) => {
    const i = hooks.effect++, old = hooks.effects[i]
    hooks.effects[i] = { deps, run, cleanup: old?.cleanup, pending: !old || deps.some((value, index) => value !== old.deps[index]) }
  }
  return { ...await original<typeof import('react')>(),
    useState: (initial: unknown) => {
      const i = hooks.state++
      if (!(i in hooks.values)) hooks.values[i] = typeof initial === 'function' ? initial() : initial
      return [hooks.values[i], (next: unknown) => {
        const value = typeof next === 'function' ? next(hooks.values[i]) : next
        if (!Object.is(value, hooks.values[i])) { hooks.values[i] = value; hooks.dirty = true }
      }]
    },
    useRef: (initial: unknown) => { const i = hooks.ref++; return hooks.refs[i] ?? (hooks.refs[i] = { current: initial }) },
    useEffect: effect, useLayoutEffect: effect,
  }
})
vi.mock('../src/renderer/src/motion', async original => ({ ...await original<typeof import('../src/renderer/src/motion')>(), useReducedMotion: () => hooks.reduced }))

const initial: NoteView = { meetingId: 'fictional-summary', mine: '', enhanced: null, status: 'idle', draft: '', edited: false, peopleChanged: false }
const pageUndo = { history: new PageUndo(), field: 'enhanced' as const, reveal: () => {} }
function render(notes: NoteView, presentation: Parameters<typeof Enhanced>[0]['presentation'] = summaryPresentation(notes)): ReactElement {
  let tree: ReactElement
  do {
    hooks.state = 0; hooks.ref = 0; hooks.effect = 0; hooks.dirty = false
    tree = Enhanced({ notes, presentation, pageUndo, onChange: () => {}, onBlur: () => {}, onRetry: () => {} })
    for (const effect of hooks.effects) if (effect.pending) { effect.pending = false; effect.cleanup?.(); effect.cleanup = effect.run() || undefined }
  } while (hooks.dirty)
  return tree
}
function find(node: ReactNode, type: typeof Editor | typeof SummaryWaiting): ReactElement<Record<string, unknown>> | undefined {
  if (Array.isArray(node)) return node.map(child => find(child, type)).find(Boolean)
  if (!isValidElement<Record<string, unknown>>(node)) return
  return node.type === type ? node : find(node.props.children as ReactNode, type)
}

beforeEach(() => {
  hooks.reduced = false
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  vi.stubGlobal('requestAnimationFrame', (fn: (now: number) => void) => setTimeout(() => fn(performance.now()), 16))
  vi.stubGlobal('cancelAnimationFrame', clearTimeout)
})
afterEach(() => {
  hooks.effects.forEach(effect => effect.cleanup?.())
  hooks.values = []; hooks.refs = []; hooks.effects = []
  vi.useRealTimers(); vi.unstubAllGlobals()
})

it.each([false, true])('keeps the outline until the retained smoother has visible text (waiting phase: %s)', waiting => {
  render(initial)
  vi.advanceTimersByTime(1000)
  if (waiting) render({ ...initial, status: 'waiting' })
  const writing: NoteView = { ...initial, status: 'writing', draft: '## Launch plan\n\n- Share the plan with the team.' }
  const first = render(writing)
  expect(find(first, SummaryWaiting)).toBeDefined()
  expect(find(first, Editor)).toBeUndefined()
  vi.advanceTimersByTime(64)
  const next = render(writing)
  expect(next.props).toMatchObject({ className: 'streaming', 'data-status': 'writing' })
  expect(find(next, Editor)?.props).toMatchObject({ streaming: true, editable: false })
  expect(find(next, Editor)?.props.markdown).toMatch(/^## L/)
  expect(find(next, SummaryWaiting)).toBeUndefined()
})

it.each(['## ', '- **', '<mine>'])('does not expose an empty writing editor for an unfinished Markdown prefix: %s', draft => {
  render(initial)
  const writing: NoteView = { ...initial, status: 'writing', draft }
  render(writing); vi.advanceTimersByTime(96)
  const tree = render(writing)
  expect(find(tree, SummaryWaiting)).toBeDefined()
  expect(find(tree, Editor)).toBeUndefined()
})

it.each(['## 会議', '## 🚀', '- **Ready', '<mine>Keep this'])('accepts actual visible content without waiting for a Latin word: %s', draft => {
  hooks.reduced = true
  render(initial)
  const tree = render({ ...initial, status: 'writing', draft })
  expect(find(tree, SummaryWaiting)).toBeUndefined()
  expect(find(tree, Editor)?.props).toMatchObject({ markdown: draft, streaming: true })
})

it.each(['done', 'stopped', 'failed'] as const)('shows the full saved summary on %s even before the smoother has drawn a frame', status => {
  render(initial)
  render({ ...initial, status: 'writing', draft: '## New draft' })
  const tree = render({ ...initial, status, enhanced: '## Exactly saved\n\nAll the saved words.' })
  expect(find(tree, Editor)?.props).toMatchObject({ markdown: '## Exactly saved\n\nAll the saved words.', streaming: false, editable: true })
  expect(find(tree, SummaryWaiting)).toBeUndefined()
})

it('keeps the old summary through the rewrite handoff and waits for the new stream separately', () => {
  render(initial)
  const first: NoteView = { ...initial, status: 'writing', draft: '## First summary' }
  render(first); vi.advanceTimersByTime(64)
  expect(find(render(first), Editor)?.props.streaming).toBe(true)
  const saved = { ...initial, status: 'done' as const, enhanced: 'Old summary' }
  render(saved)
  const writing = { ...saved, status: 'writing' as const, draft: '## Replacement' }
  expect(find(render(writing, 'handoff'), Editor)?.props).toMatchObject({ markdown: 'Old summary', streaming: false, editable: false })
  expect(find(render(writing, 'reset'), Editor)?.props.markdown).toBe('Old summary')
  expect(find(render(writing, 'streaming'), SummaryWaiting)).toBeDefined()
  vi.advanceTimersByTime(64)
  expect(find(render(writing, 'streaming'), Editor)?.props.streaming).toBe(true)
})
