import { afterEach, expect, it, vi } from 'vitest'
import { Clock } from '../src/renderer/src/components/Icons'
import { NoteDate } from '../src/renderer/src/components/NoteDate'
import type { Meeting } from '../src/shared/types'
import { eventTimeRange } from '../src/shared/dates'
import { setLanguage } from '../src/shared/i18n'

// Exercise this component's hooks and effects without mounting a browser or its child components.
const h = vi.hoisted(() => ({ values: [] as any[], index: 0, dirty: false, pending: [] as any[], effects: new Map<number, any>(), details: undefined as any }))
vi.mock('../src/renderer/src/useNoteCalendar', () => ({ useNoteCalendar: () => ({ details: h.details, refresh: vi.fn() }) }))
vi.mock('react', async original => {
  const react = await original<typeof import('react')>()
  const effect = (run: () => unknown, deps?: unknown[]) => {
    const index = h.index++
    h.pending.push({ index, run, deps })
  }
  return { ...react,
    useState: (initial: any) => {
      const index = h.index++
      if (!(index in h.values)) h.values[index] = typeof initial === 'function' ? initial() : initial
      return [h.values[index], (value: any) => {
        const next = typeof value === 'function' ? value(h.values[index]) : value
        if (!Object.is(next, h.values[index])) { h.values[index] = next; h.dirty = true }
      }]
    },
    useRef: (initial: unknown) => { const index = h.index++; return h.values[index] ??= { current: initial } },
    useCallback: (fn: unknown) => fn,
    useEffect: effect, useLayoutEffect: effect,
  }
})
const at = +new Date(2026, 10, 10, 12, 24)
const event = { id: 'event', title: 'Planning', start: at, end: at + 1_800_000, attendees: [], url: null }
const linked = { id: 'note', title: 'Planning', startedAt: at, durationMs: 420_000, eventId: 'event', eventStartedAt: at, eventEndedAt: event.end } as Meeting
const unlinked = { ...linked, eventId: null, eventStartedAt: null, eventEndedAt: null }
function find(node: any, match: (node: any) => boolean): any {
  if (!node || typeof node !== 'object') return undefined
  if (match(node)) return node
  for (const child of [node.props?.children].flat(Infinity)) { const found = find(child, match); if (found) return found }
}
const byId = (tree: any, id: string) => find(tree, node => node.props?.['data-testid'] === id)
const picker = (tree: any) => find(tree, node => node.type?.name === 'EventPicker')
let eventsChanged: () => void
function setup(day: ReturnType<typeof vi.fn>, onClose = vi.fn()) {
  vi.useFakeTimers()
  vi.setSystemTime(at)
  vi.stubGlobal('requestAnimationFrame', vi.fn())
  vi.stubGlobal('window', { yogurt: { capabilities: { calendar: true }, calendar: { day, onChange: () => () => {}, onEventsChange: (cb: () => void) => { eventsChanged = cb; return () => {} } } }, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), addEventListener() {}, removeEventListener() {} })
  h.details = undefined
  function cardFor(m: Meeting) {
    const cardState = h.values
    h.values = ['pointer']; h.index = 0
    const card = (NoteDate({ m }) as any).props.children[1]
    h.values = cardState
    return card
  }
  expect(cardFor(unlinked).key).toBe(cardFor(linked).key)
  h.values = []; h.effects.clear()
  return (m: Meeting) => {
    const card = cardFor(m)
    let tree: any
    do { h.dirty = false; h.index = 0; h.pending = []; tree = card.type({ ...card.props, chip: { current: null }, onClose }) } while (h.dirty)
    for (const effect of h.pending) {
      const old = h.effects.get(effect.index)
      if (!old || !effect.deps || effect.deps.some((dep: unknown, i: number) => !Object.is(dep, old.deps?.[i]))) {
        old?.cleanup?.()
        h.effects.set(effect.index, { deps: effect.deps, cleanup: effect.run() })
      }
    }
    return tree
  }
}
afterEach(() => { for (const effect of h.effects.values()) effect.cleanup?.(); h.effects.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); setLanguage('en') })
it.each(['en', 'fr', 'de', 'ja'])('uses the same locale date and time for linked and recorded values in %s', locale => {
  setup(vi.fn())
  setLanguage(locale)
  const start = +new Date(2026, 11, 10, 16, 31), end = +new Date(2026, 11, 10, 16, 49)
  const day = new Intl.DateTimeFormat(locale, { weekday: 'short', month: 'short', day: 'numeric' }).format(start)
  if (locale === 'en') expect(day).toBe('Thu, Dec 10')
  const expected = `${day}, ${eventTimeRange(start, end)}`
  h.values = []; h.index = 0
  const linkedValue = NoteDate({ m: { ...linked, eventStartedAt: start, eventEndedAt: end } })
  expect(find(linkedValue, node => node.props?.className === 'note-date-chip-time').props.children).toEqual([', ', expected])
  h.values = []; h.index = 0
  const recordedValue = NoteDate({ m: { ...unlinked, startedAt: start, endedAt: end } })
  expect(find(recordedValue, node => node.props?.className === 'note-date-chip-name').props.children).toBe(expected)
})
it('shows the recorded date and wall-clock range after unlinking, including today', () => {
  setup(vi.fn())
  const recorded = { ...unlinked, endedAt: at + 1_080_000, durationMs: 420_000 }
  const name = (m: Meeting) => {
    h.values = []; h.index = 0
    return find(NoteDate({ m }), node => node.props?.className === 'note-date-chip-name').props.children
  }
  expect(name({ ...recorded, eventId: 'event', eventTitle: 'Planning', eventStartedAt: at - 86_400_000 })).toBe('Planning')
  expect(name(recorded)).toBe(`Tue, Nov 10, ${eventTimeRange(at, recorded.endedAt)}`)
  expect(name({ ...recorded, endedAt: null, state: 'recording' })).toBe(`Tue, Nov 10, ${eventTimeRange(at, null)}`)
  vi.setSystemTime(new Date(2027, 0, 1))
  expect(name(recorded)).toBe(`Tue, Nov 10, 2026, ${eventTimeRange(at, recorded.endedAt)}`)
})
it.each([0, 1])('opens the existing meeting picker from the whole value, click detail %s', detail => {
  setup(vi.fn())
  h.values = []; h.index = 0
  const chip = byId(NoteDate({ m: unlinked }), 'note-date')
  expect(chip.props['aria-expanded']).toBe(false)
  chip.props.onClick({ detail })
  h.index = 0
  const opened = NoteDate({ m: unlinked }) as any
  expect(byId(opened, 'note-date').props['aria-expanded']).toBe(true)
  expect(opened.props.children[1].props.m).toBe(unlinked)
  expect(h.values[0]).toBe(detail ? 'pointer' : 'keyboard')
})
it('refreshes unlinked event changes in place while keeping the available events', async () => {
  const value = { status: 'granted', events: [event] }
  const day = vi.fn().mockResolvedValue(value)
  const render = setup(day)
  render(unlinked); await Promise.resolve(); await Promise.resolve()
  expect(picker(render(unlinked)).props.result).toBe(value)
  let reply!: (value: unknown) => void
  day.mockImplementationOnce(() => new Promise(resolve => { reply = resolve }))
  eventsChanged()
  const pending = picker(render(unlinked))
  expect(day).toHaveBeenCalledTimes(2)
  expect(pending.props.result).toBe(value)
  expect(pending.props.loading).toBeNull()
  const updated = { ...value, events: [{ ...event, title: 'Updated meeting' }] }
  reply(updated); await Promise.resolve(); await Promise.resolve()
  expect(picker(render(unlinked)).props.result).toBe(updated)
})
it('keeps the card and cached results through unlink and selecting the event again without an extra step', async () => {
  const value = { status: 'granted', events: [event] }
  const day = vi.fn().mockResolvedValue(value)
  const render = setup(day)
  h.details = { result: value, colors: {} }
  let tree = render(linked)
  byId(tree, 'note-date-events-toggle').props.onClick({ detail: 1 })
  tree = render(linked)
  picker(tree).props.onLinking(true)
  picker(tree).props.onLinking(false)
  expect(byId(render(linked), 'note-date-events-toggle').props['aria-expanded']).toBe(true)
  tree = render(unlinked)
  expect(byId(tree, 'note-date-events-toggle')).toBeUndefined()
  expect(picker(tree).props.result).toBe(value)
  picker(tree).props.onLinking(true)
  picker(tree).props.onLinking(false)
  expect(picker(render(unlinked))).toBeDefined()
  tree = render(linked)
  expect(byId(tree, 'note-date-events-toggle').props['aria-expanded']).toBe(false)
  expect(picker(tree).props.result).toBe(value)
  expect(day).toHaveBeenCalledTimes(1)
  expect(find(tree, node => node.props?.className === 'loading-content')).toBeUndefined()
})
it.each([50, 99])('never inserts a loading placeholder for a %s ms read', async delay => {
  const day = vi.fn(() => new Promise(resolve => setTimeout(() => resolve({ status: 'granted', events: [event] }), delay)))
  const render = setup(day)
  expect(picker(render(unlinked)).props.loading).toBeNull()
  await vi.advanceTimersByTimeAsync(delay)
  expect(picker(render(unlinked)).props.loading).toBeNull()
  await vi.advanceTimersByTimeAsync(200)
  expect(picker(render(unlinked)).props.loading).toBeNull()
})
it('shows the delayed skeleton for a read that remains pending', async () => {
  const render = setup(vi.fn(() => new Promise(() => {})))
  render(unlinked)
  await vi.advanceTimersByTimeAsync(99)
  expect(picker(render(unlinked)).props.loading).toBeNull()
  await vi.advanceTimersByTimeAsync(1)
  expect(picker(render(unlinked)).props.loading?.props['data-loading-phase']).toBe('skeleton')
})
it('does not expose the previous ready phase as a loading flash when navigating to an uncached day', async () => {
  const day = vi.fn().mockResolvedValueOnce({ status: 'granted', events: [event] }).mockImplementation(() => new Promise(() => {}))
  const render = setup(day)
  render(unlinked)
  await Promise.resolve(); await Promise.resolve()
  render(unlinked)
  let tree = render(unlinked)
  byId(tree, 'note-date-next').props.onClick({ detail: 1 })
  tree = render(unlinked)
  const waitingPicker = picker(tree)
  expect(waitingPicker.props.result).toBeUndefined()
  expect(waitingPicker.props.loading).toBeNull()
  await vi.advanceTimersByTimeAsync(100)
  expect(picker(render(unlinked)).props.loading.props['data-loading-phase']).toBe('skeleton')
})

it('dismisses on Escape and restores the date chip for outside dismissal', () => {
  const close = vi.fn()
  const render = setup(vi.fn(() => new Promise(() => {})), close)
  const preventDefault = vi.fn(), stopPropagation = vi.fn()
  byId(render(unlinked), 'note-date-card').props.onKeyDown({ key: 'Escape', preventDefault, stopPropagation })
  expect(close).toHaveBeenCalledOnce()
  expect(preventDefault).toHaveBeenCalledOnce()
  expect(stopPropagation).toHaveBeenCalledOnce()
  h.values = ['pointer']; h.index = 0
  const tree = NoteDate({ m: unlinked }) as any
  const focus = vi.fn()
  tree.props.children[0].props.ref.current = { focus }
  tree.props.children[1].props.onClose(false)
  expect(h.values[0]).toBe(false)
  expect(focus).toHaveBeenCalledWith({ preventScroll: true })
})

it('toggles the linked actions and collapses them on Escape before dismissing the popover', () => {
  const close = vi.fn()
  const render = setup(vi.fn(() => new Promise(() => {})), close)
  let tree = render(linked)
  const focus = vi.fn()
  byId(tree, 'note-date-events-toggle').props.ref.current = { focus }
  byId(tree, 'note-date-events-toggle').props.onClick({ detail: 0 })
  tree = render(linked)
  expect(picker(tree).props.open).toBe(true)
  expect(picker(tree).props.keyboard).toBe(true)
  const escape = { key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() }
  byId(tree, 'note-date-card').props.onKeyDown(escape)
  tree = render(linked)
  expect(picker(tree).props.open).toBe(false)
  expect(focus).toHaveBeenCalledWith({ preventScroll: true })
  expect(close).not.toHaveBeenCalled()
  byId(tree, 'note-date-events-toggle').props.onClick({ detail: 1 })
  tree = render(linked)
  byId(tree, 'note-date-events-toggle').props.onClick({ detail: 1 })
  tree = render(linked)
  expect(picker(tree).props.open).toBe(false)
  byId(tree, 'note-date-card').props.onKeyDown(escape)
  expect(close).toHaveBeenCalledOnce()
})

it('fades late details into reserved space without changing the body view or refetching', () => {
  const day = vi.fn()
  const render = setup(day)
  const pending = render(linked)
  const body = (tree: any) => find(tree, node => node.type?.name === 'NoteDateBody')
  expect(find(pending, node => node.props?.className === 'note-date-actions')).toBeDefined()
  expect(find(pending, node => node.props?.className === 'note-date-color note-date-reveal').props['data-ready']).toBe(false)
  h.details = { result: { status: 'granted', events: [{ ...event, url: 'https://call.example/meeting', calendar: { id: 'work', name: 'Work' } }] }, colors: { work: '#438879' } }
  const ready = render(linked)
  expect(body(ready).props.view).toBe(body(pending).props.view)
  expect(find(ready, node => node.props?.className === 'note-date-actions')).toBeDefined()
  expect(find(ready, node => node.props?.className === 'note-date-color note-date-reveal').props).toMatchObject({ 'data-ready': true, style: { backgroundColor: '#438879' } })
  expect(find(ready, node => node.type === 'a').props.href).toBe('https://call.example/meeting')
  expect(day).not.toHaveBeenCalled()
})
it('removes the action row when a slow event has no call link, keeping the calendar line stable', () => {
  const render = setup(vi.fn())
  render(linked)
  h.details = { result: { status: 'granted', events: [event] }, colors: {} }
  const tree = render(linked)
  expect(find(tree, node => node.props?.className === 'note-date-actions')).toBeUndefined()
  expect(find(tree, node => node.props?.className === 'note-date-calendar note-date-reveal')).toBeDefined()
  expect(find(tree, node => node.type === 'a')).toBeUndefined()
})

// The event moved from 12:24 to 12:54 after the note was linked; deleted, it is unavailable as before
it('finds the linked event after it moved, with its current time and Join meeting; a deleted one is unavailable', () => {
  const iso = (ms: number) => new Date(ms).toISOString().replace('.000', '')
  const start = at + 1_800_000, moved = { ...event, id: `E7:${iso(start)}`, items: ['E7'], start, end: start + 1_800_000, url: 'https://zoom.us/j/1' }
  const was = { ...linked, eventId: `E7:${iso(at)}` }
  const render = setup(vi.fn())
  vi.setSystemTime(start - 60_000)
  const unavailable = (tree: any) => find(tree, node => node.props?.children === 'Calendar event unavailable')
  h.details = { result: { status: 'granted', events: [moved] }, colors: {} }
  let tree = render(was)
  expect(find(tree, node => node.type === 'a')?.props.href).toBe('https://zoom.us/j/1')
  expect(find(tree, node => node.props?.className === 'note-date-time')?.props.children).toBe(eventTimeRange(start, moved.end))
  expect(unavailable(tree)).toBeUndefined()
  h.details = { result: { status: 'granted', events: [] }, colors: {} }
  tree = render(was)
  expect(unavailable(tree)).toBeDefined()
  expect(find(tree, node => node.type === 'a')).toBeUndefined()
})

it('updates the open date card at both join boundaries without reserving a hidden row', async () => {
  const render = setup(vi.fn())
  vi.setSystemTime(at - 600_001)
  h.details = { result: { status: 'granted', events: [{ ...event, url: 'https://call.example/meeting' }] }, colors: {} }
  const action = () => find(render(linked), node => node.props?.className === 'note-date-actions')
  expect(action()).toBeUndefined()
  await vi.advanceTimersByTimeAsync(1)
  expect(action()).toBeDefined()
  await vi.advanceTimersByTimeAsync(event.end - (at - 600_000))
  expect(action()).toBeUndefined()
})

it('opens choices on the note day, browses another day and keeps empty days navigable', async () => {
  const nextDay = at + 86_400_000
  const other = { ...event, id: 'other', title: 'Review', start: nextDay, end: nextDay + 1_800_000 }
  const day = vi.fn(async (date: number) => ({ status: 'granted', events: date === at ? [event] : date === nextDay ? [other] : [] }))
  const render = setup(day)
  render(unlinked)
  await Promise.resolve(); await Promise.resolve()
  let tree = render(unlinked)
  expect(byId(tree, 'note-date-events-toggle')).toBeUndefined()
  expect(picker(tree).props.result.events).toEqual([event])
  byId(tree, 'note-date-next').props.onClick({ detail: 1 })
  render(unlinked)
  await Promise.resolve(); await Promise.resolve()
  tree = render(unlinked)
  expect(picker(tree).props.day).toBe(nextDay)
  expect(picker(tree).props.result.events).toEqual([other])
  expect(byId(tree, 'note-date-heading').props['aria-label']).toContain('November 11')
  byId(tree, 'note-date-next').props.onClick({ detail: 1 })
  render(unlinked)
  await Promise.resolve(); await Promise.resolve()
  tree = render(unlinked)
  expect(picker(tree).props.result.events).toEqual([])
  expect(byId(tree, 'note-date-previous')).toBeDefined()
  expect(byId(tree, 'note-date-next')).toBeDefined()
})

it('opens an uploaded note on its inferred start day and offers that day’s calendar events', async () => {
  const startedAt = +new Date(2026, 10, 15, 22, 30)
  const dayEvent = { ...event, start: +new Date(2026, 10, 15, 22), end: +new Date(2026, 10, 15, 23) }
  const result = { status: 'granted', events: [dayEvent] }, day = vi.fn().mockResolvedValue(result)
  const render = setup(day), imported = { ...unlinked, source: 'audio-file', startedAt }
  render(imported)
  await vi.advanceTimersByTimeAsync(0)
  const choices = picker(render(imported))
  expect(day).toHaveBeenCalledWith(startedAt, 'link-event')
  expect(choices.props.day).toBe(startedAt)
  expect(choices.props.result.events).toEqual([dayEvent])
})

it('identifies recording time with a neutral clock while linked events keep their calendar marker', () => {
  setup(vi.fn())
  const header = (m: Meeting) => {
    h.values = []; h.index = 0
    return byId(NoteDate({ m }), 'note-date')
  }
  expect(find(header(unlinked), node => node.type === Clock)?.props['aria-hidden']).toBe('true')
  expect(find(header(linked), node => node.type === Clock)).toBeUndefined()
  h.details = { result: { status: 'granted', events: [{ ...event, calendar: { id: 'work' } }] }, colors: { work: '#438879' } }
  const ready = header(linked)
  expect(find(ready, node => node.props?.className === 'note-date-chip-dot').props.style.backgroundColor).toBe('#438879')
  expect(find(ready, node => node.type === Clock)).toBeUndefined()
  expect(find(header(unlinked), node => node.type === Clock)).toBeDefined()
})
