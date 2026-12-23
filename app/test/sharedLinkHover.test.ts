import { afterEach, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { installSharedLinkHover } from '../src/renderer/src/sharedLinkHover'

class Row {
  isConnected = true
  focused = false
  constructor(public top: number, public height = 57) {}
  closest() { return this }
  matches() { return this.focused }
  getBoundingClientRect() { return { top: this.top, bottom: this.top + this.height } }
}
afterEach(() => vi.unstubAllGlobals())

function fixture() {
  vi.stubGlobal('Element', Row)
  const rows = [new Row(100, 71), new Row(171), new Row(228)]
  let pointed: Row | null = rows[0], resized = () => {}, mutated = () => {}
  const resizeStop = vi.fn(), mutationStop = vi.fn()
  vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { resized = cb } observe() {} disconnect = resizeStop })
  vi.stubGlobal('MutationObserver', class { constructor(cb: () => void) { mutated = cb } observe() {} disconnect = mutationStop })
  const fine = Object.assign(new EventTarget(), { matches: true })
  const win = Object.assign(new EventTarget(), { matchMedia: () => fine, getComputedStyle: (el: { style: unknown }) => el.style })
  const doc = Object.assign(new EventTarget(), { defaultView: win, activeElement: null as Row | null, elementFromPoint: () => pointed })
  const group = { contains: (row: Row) => rows.includes(row), closest: () => null, getBoundingClientRect: () => ({ top: 100, bottom: 285 }) }
  const highlight = { parentElement: group, ownerDocument: doc, style: { opacity: '0', clipPath: '', transition: '' }, dataset: { paused: 'false' } }
  const stop = installSharedLinkHover(highlight as unknown as HTMLDivElement)!
  const event = (type: string, props: object = {}, target: Row | null = null) => {
    const e = Object.assign(new Event(type), props)
    Object.defineProperty(e, 'target', { value: target })
    doc.dispatchEvent(e)
  }
  const move = (row: Row, pointerType = 'mouse') => { pointed = row; event('pointermove', { pointerType, clientX: 10, clientY: row.top + 10 }, row) }
  return { rows, highlight, doc, win, fine, stop, event, move, resizeStop, mutationStop,
    resize: () => resized(), mutate: () => mutated(), point: (row: Row | null) => { pointed = row } }
}

it('targets one background immediately through rapid reversals and different row heights', () => {
  const f = fixture()
  f.move(f.rows[0]); expect(f.highlight.style).toMatchObject({ clipPath: 'inset(0px 0px 114px 0px round 7px)', opacity: '1', transition: '' })
  f.move(f.rows[1]); expect(f.highlight.style.clipPath).toBe('inset(71px 0px 57px 0px round 7px)')
  f.move(f.rows[2]); f.move(f.rows[0]); expect(f.highlight.style.clipPath).toBe('inset(0px 0px 114px 0px round 7px)')
  f.stop()
})

it('fades out on exit and starts a fresh entry at the new row', () => {
  const f = fixture()
  f.move(f.rows[0]); f.event('pointerout', { relatedTarget: null })
  expect(f.highlight.style.opacity).toBe('0')
  f.move(f.rows[2]); expect(f.highlight.style.clipPath).toBe('inset(128px 0px 0px 0px round 7px)')
  f.win.dispatchEvent(new Event('blur')); expect(f.highlight.style.opacity).toBe('0')
  f.stop()
})

it('allows only fine mouse hover and clears the surface when that capability changes', () => {
  const f = fixture()
  f.move(f.rows[0], 'touch'); expect(f.highlight.style.opacity).toBe('0')
  f.move(f.rows[0]); expect(f.highlight.style.opacity).toBe('1')
  f.move(f.rows[1], 'pen'); expect(f.highlight.style.opacity).toBe('0')
  f.fine.matches = false; f.fine.dispatchEvent(new Event('change'))
  f.move(f.rows[0]); expect(f.highlight.style.opacity).toBe('0')
  f.fine.matches = true; f.move(f.rows[0]); f.fine.matches = false; f.fine.dispatchEvent(new Event('change'))
  expect(f.highlight.style.opacity).toBe('0')
  f.stop()
})

it('follows keyboard focus without changing its ring and clears when focus leaves', async () => {
  const f = fixture()
  f.event('keydown', { key: 'Tab' })
  f.rows[1].focused = true; f.doc.activeElement = f.rows[1]; f.event('focusin')
  expect(f.highlight.style.clipPath).toBe('inset(71px 0px 57px 0px round 7px)')
  expect(f.rows[1].focused).toBe(true)
  f.doc.activeElement = null; f.event('focusout'); await Promise.resolve()
  expect(f.highlight.style.opacity).toBe('0')
  f.stop()
})

it('retargets a stationary pointer after scrolling, resizing and row replacement', () => {
  const f = fixture()
  f.move(f.rows[0]); f.point(f.rows[1]); f.event('scroll')
  expect(f.highlight.style.clipPath).toBe('inset(71px 0px 57px 0px round 7px)')
  f.rows[1].height = 71; f.resize(); expect(f.highlight.style.clipPath).toBe('inset(71px 0px 43px 0px round 7px)')
  f.point(f.rows[2]); f.mutate(); expect(f.highlight.style.clipPath).toBe('inset(128px 0px 0px 0px round 7px)')
  f.rows[2].isConnected = false; f.mutate(); expect(f.highlight.style.opacity).toBe('0')
  f.stop()
})

it('hides behind Manage and restores the current target when it closes', () => {
  const f = fixture()
  f.move(f.rows[0]); f.highlight.dataset.paused = 'true'; f.mutate(); expect(f.highlight.style.opacity).toBe('0')
  f.move(f.rows[1]); expect(f.highlight.style.opacity).toBe('0')
  f.highlight.dataset.paused = 'false'; f.mutate(); expect(f.highlight.style.opacity).toBe('1')
  expect(f.highlight.style.clipPath).toBe('inset(71px 0px 57px 0px round 7px)')
  f.stop()
})

it('removes observers and listeners when the open list unmounts', async () => {
  const f = fixture()
  f.event('keydown', { key: 'Tab' }); f.event('focusout'); f.stop()
  f.move(f.rows[0]); await Promise.resolve()
  expect(f.highlight.style.opacity).toBe('0')
  expect(f.resizeStop).toHaveBeenCalledOnce(); expect(f.mutationStop).toHaveBeenCalledOnce()
})

it('uses the app curve, 150 ms movement and micro opacity, with both disabled for reduced motion', () => {
  const css = readFileSync(new URL('../src/renderer/src/sharing.css', import.meta.url), 'utf8')
  expect(css).toContain('--dur-hover:150ms')
  expect(css).toContain('transition:clip-path var(--dur-hover) var(--ease-out),opacity var(--dur-micro) var(--ease-out)')
  expect(css).toContain('@media (prefers-reduced-motion:reduce) { .links-hover { transition:none; } }')
})
