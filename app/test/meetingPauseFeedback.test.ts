import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { usePastNotes, PastCard } from '../src/renderer/src/screens/Home'
import { useRecordingControls } from '../src/renderer/src/useRecordingControls'
import { changeMeetingPause, readMeetingRows } from '../src/renderer/src/meetingRowMotion'
import { setLanguage, t, LOCALES } from '../src/shared/i18n'
import type { MeetingCard } from '../src/shared/types'
import { readFileSync } from 'node:fs'

const hooks = vi.hoisted(() => ({ values: [] as unknown[], refs: [] as { current: unknown }[], callbacks: [] as { value: unknown; deps: unknown[] }[], effects: [] as { run: () => void | (() => void); deps?: unknown[]; cleanup?: () => void; pending: boolean }[], state: 0, ref: 0, callback: 0, effect: 0, statuses: [] as boolean[] }))
vi.mock('react', async original => ({ ...await original<typeof import('react')>(),
  useState: (initial: unknown) => {
    const i = hooks.state++
    if (!(i in hooks.values)) hooks.values[i] = typeof initial === 'function' ? initial() : initial
    return [hooks.values[i], (next: unknown) => {
      hooks.values[i] = typeof next === 'function' ? next(hooks.values[i]) : next
      if (i === 0 && Array.isArray(hooks.values[i])) hooks.statuses.push(!!(hooks.values[i] as MeetingCard[])[0]?.paused)
    }]
  },
  useRef: (initial: unknown) => hooks.refs[hooks.ref++] ?? (hooks.refs[hooks.ref - 1] = { current: initial }),
  useCallback: (value: unknown, deps: unknown[]) => { const i = hooks.callback++, prev = hooks.callbacks[i]; if (!prev || deps.some((d, n) => d !== prev.deps[n])) hooks.callbacks[i] = { value, deps }; return hooks.callbacks[i].value },
  useEffect: (run: () => void | (() => void), deps?: unknown[]) => {
    const i = hooks.effect++, prev = hooks.effects[i]
    hooks.effects[i] = { run, deps, cleanup: prev?.cleanup, pending: !prev || !deps || deps.some((d, n) => d !== prev.deps?.[n]) }
  },
}))
const layout = vi.hoisted(() => ({ animate: () => {}, scroll: { current: null } }))
vi.mock('../src/renderer/src/meetingRowMotion', async original => ({ ...await original<typeof import('../src/renderer/src/meetingRowMotion')>(), useMeetingRowMotion: () => layout.animate }))
vi.mock('../src/renderer/src/useScrollMemory', () => ({ useScrollMemory: () => layout.scroll }))
let card: MeetingCard, changed: () => void
const cards = vi.fn(), setPaused = vi.fn()
const settle = async () => { for (let n = 0; n < 20; n++) await Promise.resolve() }
function render(enabled = true) {
  hooks.state = 0; hooks.ref = 0; hooks.callback = 0; hooks.effect = 0
  const past = usePastNotes(undefined, enabled)
  const control = useRecordingControls('meeting', true, !!past.cards?.[0]?.paused)
  for (const effect of hooks.effects) if (effect.pending) { effect.cleanup?.(); effect.cleanup = effect.run() || undefined; effect.pending = false }
  return { past, control }
}
beforeEach(async () => {
  vi.useFakeTimers(); vi.clearAllMocks()
  hooks.values = []; hooks.refs = []; hooks.callbacks = []; hooks.effects = []; hooks.statuses = []
  card = { id: 'meeting', title: 'Planning', state: 'recording', startedAt: 0, attendees: [] } as unknown as MeetingCard
  cards.mockImplementation(async () => [{ ...card }])
  setPaused.mockImplementation(async (_id, paused) => { card = { ...card, paused: paused || undefined }; changed(); return true })
  vi.stubGlobal('window', { yogurt: { meetings: { cards, setPaused, get: async () => card, onChange: (fn: () => void) => { changed = fn; return vi.fn() } }, folders: { onChange: () => vi.fn() } } })
  render(); await settle(); render()
})
afterEach(() => { hooks.effects.forEach(e => e.cleanup?.()); vi.useRealTimers(); vi.unstubAllGlobals(); setLanguage('en') })

it.each([false, true])('never renders the old status after a local action, through pending IPC and debounced refresh (paused=%s)', async paused => {
  if (paused) { card = { ...card, paused: true }; changed(); vi.advanceTimersByTime(150); await settle() }
  // A refresh begun before the click must not overwrite the optimistic status when it returns.
  let finishOld!: () => void
  cards.mockImplementationOnce(() => new Promise(resolve => { finishOld = () => resolve([{ ...card }]) }))
  render().past.retry()
  let confirm!: () => void
  setPaused.mockImplementationOnce((_id, next) => new Promise(resolve => { confirm = () => { card = { ...card, paused: next || undefined }; changed(); resolve(true) } }))
  hooks.statuses = []
  const action = render().control.togglePause()
  expect(render().past.cards?.[0]?.paused ?? false).toBe(!paused)
  expect(hooks.statuses).toEqual([!paused])
  await settle(); finishOld(); await settle()
  vi.advanceTimersByTime(150); await settle()
  expect(render().past.cards?.[0]?.paused ?? false).toBe(!paused)
  confirm(); await action; await settle()
  vi.advanceTimersByTime(150); await settle()
  expect(render().past.cards?.[0]?.paused ?? false).toBe(!paused)
  expect(hooks.statuses.every(value => value === !paused)).toBe(true)
})
it.each(['refused', 'rejected'])('rolls back a failed pause (%s), keeps feedback, and allows retry', async failure => {
  if (failure === 'refused') setPaused.mockResolvedValueOnce(false)
  else setPaused.mockRejectedValueOnce(new Error('unavailable'))
  const action = render().control.togglePause()
  expect(render().past.cards?.[0]?.paused).toBe(true)
  await action
  expect(render().past.cards?.[0]?.paused).toBeUndefined()
  expect(render().control.pauseFailed).toBe('pause')
  await render().control.togglePause()
  expect(render().past.cards?.[0]?.paused).toBe(true)
})
it('a newly opened list waits for a header pause instead of reading the old state', async () => {
  let confirm!: (ok: boolean) => void
  const action = changeMeetingPause('meeting', true, () => new Promise(resolve => { confirm = resolve }))
  const read = vi.fn(async () => [card])
  const incoming = readMeetingRows(read)
  await settle(); expect(read).not.toHaveBeenCalled()
  card = { ...card, paused: true }; confirm(true)
  await action; expect((await incoming)[0].paused).toBe(true)
})
it('does not revive a finished recording when a pending pause is refused', async () => {
  let confirm!: (ok: boolean) => void
  const action = changeMeetingPause('meeting', true, () => new Promise(resolve => { confirm = resolve }))
  await settle()
  // A stop may update the visible row before the pause reply arrives.
  hooks.values[0] = [{ ...card, state: 'stopped', paused: undefined }]
  confirm(false); await action
  expect(render().past.cards?.[0]).toMatchObject({ state: 'stopped', paused: undefined })
})
it('keeps both translated status widths in the same grid cell, exposing only the current label', () => {
  for (const locale of LOCALES) for (const paused of [false, true]) {
    setLanguage(locale.id)
    const html = renderToStaticMarkup(createElement(PastCard, { c: { ...card, paused: paused || undefined }, onOpen: () => {}, me: '', showFolders: false }))
    const escaped = (text: string) => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll("'", '&#x27;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    expect(html).toContain(`<span aria-hidden="${paused}">${escaped(t('Recording'))}</span><span aria-hidden="${!paused}">${escaped(t('Paused'))}</span>`)
  }
  const css = readFileSync(new URL('../src/renderer/src/workspace.css', import.meta.url), 'utf8')
  expect(css).toContain('.meeting-live-label { display:grid;text-align:start; }')
  expect(css).toContain('.meeting-live-label>span { grid-area:1/1; }')
  expect(css).toContain('.meeting-live-label>[aria-hidden=true] { visibility:hidden; }')
})
it('uses the same zero-delay 120ms opacity fade on entry, exit, focus and reduced motion', () => {
  const css = readFileSync(new URL('../src/renderer/src/workspace.css', import.meta.url), 'utf8')
  const rules = [...css.matchAll(/([^{}]*\.row-swap-(?:meta|actions)[^{}]*)\{([^{}]*)\}/g)]
  const transitions = rules.map(match => match[2].match(/transition:([^;]+)/)?.[1]).filter(Boolean)
  expect(transitions.length).toBeGreaterThanOrEqual(4)
  expect(transitions.every(value => value!.replace('!important', '') === 'opacity var(--dur-micro) var(--ease-out)')).toBe(true)
  expect(rules.every(match => !/transition-delay:(?!0ms)[^;]+/.test(match[2]))).toBe(true)
  expect(css).toContain('@media (prefers-reduced-motion:reduce) { .row-swap-meta,.row-swap-actions { transition:opacity var(--dur-micro) var(--ease-out)!important;transform:none!important; } }')
})

it('does not reload the meeting library behind a note, and resumes it on returning to Meetings', async () => {
  cards.mockClear()
  render(false)
  await settle()
  vi.advanceTimersByTime(1000)
  await settle()
  expect(cards).not.toHaveBeenCalled()
  render(true)
  await settle()
  expect(cards).toHaveBeenCalledOnce()
  expect(render().past.cards?.[0]?.id).toBe(card.id)
})
