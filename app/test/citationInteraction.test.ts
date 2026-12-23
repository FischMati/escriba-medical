import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { AnswerText } from '../src/renderer/src/components/AnswerText'
import type { Popover } from '@base-ui/react/popover'
import { useCitationIntent } from '../src/renderer/src/useCitationIntent'

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), useEffect: vi.fn(), useId: vi.fn(), useLayoutEffect: vi.fn(), useMemo: vi.fn(), useRef: vi.fn(), useState: vi.fn() }))
let cleanup: (() => void) | undefined
afterEach(() => { cleanup?.(); cleanup = undefined; vi.useRealTimers(); vi.clearAllMocks(); vi.unstubAllGlobals() })

function harness() {
  const states: unknown[] = [], refs: Array<{ current: unknown }> = []
  const effects: Array<() => void> = []
  let stateIndex = 0, refIndex = 0
  const trigger = { id: 'first', getAttribute: () => 'popup', matches: vi.fn(() => false), focus: vi.fn() }
  const popup = { contains: vi.fn(() => false), matches: vi.fn(() => false) }
  const doc = { activeElement: null as unknown, getElementById: (id: string) => id === 'first' ? trigger : id === 'popup' ? popup : null }
  vi.stubGlobal('document', doc)
  vi.mocked(useId).mockReturnValue('answer')
  vi.mocked(useLayoutEffect).mockImplementation(effect => { effects.push(effect) })
  vi.mocked(useMemo).mockImplementation(fn => fn())
  vi.mocked(useRef).mockImplementation(initial => refs[refIndex++] ?? (refs[refIndex - 1] = { current: initial }) as never)
  vi.mocked(useState).mockImplementation((initial?: unknown): [unknown, (next: unknown) => void] => {
    const i = stateIndex++
    if (!(i in states)) states[i] = initial
    return [states[i], next => { states[i] = next }]
  })
  const render = () => {
    stateIndex = 0; refIndex = 0; effects.length = 0
    return AnswerText({ md: 'A decision.', live: false, sources: [], onSource: vi.fn() }) as ReactElement<Popover.Root.Props>
  }
  const change = (next: boolean, reason: Popover.Root.ChangeEventReason, id = 'first') => {
    const cancel = vi.fn()
    render().props.onOpenChange!(next, { reason, trigger: { id }, event: { detail: 1 }, cancel } as unknown as Popover.Root.ChangeEventDetails)
    return { open: render().props.open, triggerId: render().props.triggerId, cancel }
  }
  const close = vi.fn(), unmount = vi.fn()
  const commit = () => {
    const root = render()
    close.mockImplementation(() => root.props.onOpenChange!(false, { reason: 'imperative-action', cancel: vi.fn() } as unknown as Popover.Root.ChangeEventDetails))
    root.props.actionsRef!.current = { close, unmount }
    effects.forEach(effect => effect())
    return render().props
  }
  return { change, commit, close, unmount, doc, popup, trigger }
}

it('pins even a patient click on a hover preview, ignores hover exits, and toggles on the next press', () => {
  const h = harness()
  expect(h.change(true, 'trigger-hover').open).toBe(true)
  const press = h.change(false, 'trigger-press')
  expect(press.cancel).toHaveBeenCalledOnce()
  expect(press.open).toBe(true)
  expect(h.change(false, 'trigger-hover').open).toBe(true)
  expect(h.change(false, 'focus-out').open).toBe(true)
  expect(h.change(false, 'trigger-press').open).toBe(false)
})

it.each(['escape-key', 'outside-press'] as const)('%s dismisses a pinned citation', reason => {
  const h = harness()
  h.change(true, 'trigger-press')
  expect(h.change(false, reason).open).toBe(false)
  expect(h.change(true, 'trigger-hover', 'second').triggerId).toBe('second')
})

it('does not let another hover replace a pinned source, but another press can', () => {
  const h = harness()
  h.change(true, 'trigger-press')
  expect(h.change(true, 'trigger-hover', 'second').triggerId).toBe('first')
  expect(h.change(true, 'trigger-press', 'second').triggerId).toBe('second')
})

it('keeps a hovered preview open while the trigger or popup has focus', () => {
  const h = harness()
  h.change(true, 'trigger-hover')
  h.doc.activeElement = h.trigger
  expect(h.change(false, 'trigger-hover').open).toBe(true)
  h.doc.activeElement = null; h.popup.contains.mockReturnValue(true)
  expect(h.change(false, 'trigger-hover').open).toBe(true)
  h.popup.contains.mockReturnValue(false)
  expect(h.change(false, 'trigger-hover').open).toBe(false)
})

it('focus leaving a hovered popup does not close it until the pointer leaves too', () => {
  const h = harness()
  h.change(true, 'trigger-hover'); h.popup.matches.mockReturnValue(true)
  expect(h.change(false, 'focus-out').open).toBe(true)
  h.popup.matches.mockReturnValue(false)
  expect(h.change(false, 'focus-out').open).toBe(false)
})

it('closes through the popover API when a streamed citation removes its pinned trigger', () => {
  const h = harness()
  h.change(true, 'trigger-press')
  h.doc.getElementById = () => null
  expect(h.commit().open).toBe(false)
  expect(h.close).toHaveBeenCalledOnce()
  expect(h.commit().triggerId).toBe(null)
  expect(h.unmount).toHaveBeenCalledOnce()
  expect(h.change(true, 'trigger-hover', 'second').open).toBe(true)
})

// Supply geometry and hit targets; the real hook and hover timers handle every path.
function pointerHarness() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const listeners = new Map<string, (event: any) => void>()
  const elements = new Map<string, Target>()
  let pointer: Target | null = null, selected = false
  const rect = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom, width: right - left, height: bottom - top })
  class Target {
    dataset: Record<string, string> = { intentOwner: 'answer' }
    isConnected = true
    ownerDocument = doc
    children: Target[] = []
    box = rect(0, 0, 0, 0)
    classList = { contains: (name: string) => this.classes.includes(name) }
    constructor(public id: string, public classes: string[] = [], public parent: Target | null = null) { elements.set(id, this); parent?.children.push(this) }
    contains(target: Target | null): boolean { return !!target && (target === this || this.children.some(child => child.contains(target))) }
    closest(selector: string): Target | null { return this.classes.includes(selector.slice(1)) ? this : this.parent?.closest(selector) ?? null }
    matches(selector: string) { return selector === ':hover' ? this.contains(pointer) : doc.activeElement === this }
    getAttribute() { return state.triggerId === this.id ? 'card' : null }
    getBoundingClientRect() { return this.box }
    querySelectorAll(selector: string): Target[] { return this === card ? [visible] : this.children.filter(child => child.classes.includes(selector.slice(1))) }
  }
  const doc = {
    activeElement: null as Target | null,
    getElementById: (id: string) => elements.get(id) ?? null,
    querySelectorAll: () => [...elements.values()].filter(e => e.classes.includes('citation-passage')),
    getSelection: () => ({ isCollapsed: !selected, rangeCount: 1, getRangeAt: () => ({ intersectsNode: () => selected }) }),
    addEventListener: (name: string, handler: (event: any) => void) => listeners.set(name, handler),
    removeEventListener: (name: string) => listeners.delete(name),
  }
  vi.stubGlobal('document', doc); vi.stubGlobal('Element', Target); vi.stubGlobal('Node', Target)
  const claim = new Target('claim', ['citation-passage', 'citation-claim'])
  const text = new Target('text', [], claim)
  const chips = [1, 2].map(n => { const chip = new Target(`chip-${n}`, ['citation-passage', 'citation-chip'], claim); chip.dataset.sourceNumber = String(n); return chip })
  const face = new Target('face', [], chips[1])
  const card = new Target('card'), visible = new Target('visible'), outside = new Target('outside')
  visible.dataset.citationNumber = '1'
  claim.box = rect(683, 386, 1127, 425)
  chips[0].box = rect(727, 403, 751, 427); chips[1].box = rect(751, 403, 775, 427)
  card.box = rect(705, 433, 1105, 610)
  const close = vi.fn(() => { state.open = false })
  const show = vi.fn((id: string, pin: boolean) => { state.open = true; state.triggerId = id; state.pinned = pin ? id : null; visible.dataset.citationNumber = elements.get(id)?.dataset.sourceNumber ?? '1' })
  const state = { owner: 'answer', enabled: true, open: false, pinned: null as string | null, triggerId: null as string | null, show, close }
  vi.mocked(useRef).mockImplementation(initial => ({ current: initial }) as never)
  vi.mocked(useEffect).mockImplementation(effect => { cleanup = effect() || undefined })
  const intent = useCitationIntent(state)
  const event = (type: string, target: Target, extra = {}) => listeners.get(type)?.({ target, buttons: 0, clientX: 741, clientY: 398, ...extra })
  const move = (target: Target, x = 741, y = 398) => { pointer = target; event('pointermove', target, { clientX: x, clientY: y }) }
  return { claim, text, chips, face, card, outside, move, event, state, show, close, intent, doc, select: () => { selected = true; event('selectionchange', text) } }
}

it('ignores pass-through, restarts canceled intent, and still yields to selection, scrolling and pins', () => {
  const h = pointerHarness()
  h.move(h.text); vi.advanceTimersByTime(300); h.move(h.outside, 40, 1080); vi.advanceTimersByTime(1000)
  expect(h.state.open).toBe(false)
  h.move(h.text); vi.advanceTimersByTime(200)
  h.event('pointerdown', h.text, { buttons: 1 }); h.event('pointerup', h.text)
  h.move(h.text); vi.advanceTimersByTime(600); expect(h.state.open).toBe(true)
  h.event('wheel', h.outside); expect(h.state.open).toBe(false)
  vi.advanceTimersByTime(300); h.move(h.text); vi.advanceTimersByTime(600)
  h.select(); expect(h.state.open).toBe(false)
  h.state.open = true; h.state.pinned = 'claim'
  h.move(h.chips[1]); vi.advanceTimersByTime(1000); h.move(h.outside, 40, 1080); vi.advanceTimersByTime(1000)
  expect(h.state.triggerId).toBe('claim'); expect(h.state.open).toBe(true)
})
