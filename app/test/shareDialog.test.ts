import { readFileSync } from 'node:fs'
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { LOCALES, setLanguage } from '../src/shared/i18n'
import { SharePreview } from '../src/renderer/src/components/SharePreview'
import { ShareDialog, shareDate } from '../src/renderer/src/components/ShareDialog'
import { motion } from '../src/renderer/src/motion'
import { Tooltip } from '@base-ui/react/tooltip'
import { Menu } from '@base-ui/react/menu'
import type { ShareView } from '../src/shared/sharing'
import type { NoteView } from '../src/shared/types'

vi.mock('react', async original => ({
  ...await original<typeof import('react')>(), useState: vi.fn(), useRef: vi.fn(), useEffect: vi.fn(), useCallback: (fn: unknown) => fn,
}))
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); vi.useRealTimers() })

// The same handler fixture as motionInteractions: no browser or Electron process.
function renderer(component: () => ReactNode) {
  const states: unknown[] = [], refs: { current: unknown }[] = []
  return () => {
    let state = 0, ref = 0
    vi.mocked(useState).mockImplementation((initial?: unknown): [unknown, (next: unknown) => void] => {
      const i = state++
      if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial
      return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next }]
    })
    vi.mocked(useRef).mockImplementation(initial => refs[ref++] ??= { current: initial })
    vi.mocked(useEffect).mockClear()
    return component()
  }
}
function elements(node: ReactNode): ReactElement<any>[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!node || typeof node !== 'object' || !('props' in node)) return []
  const el = node as ReactElement<any>
  return [el, ...elements(el.props.children)]
}
const find = (tree: ReactNode, testId: string) => elements(tree).find(el => el.props['data-testid'] === testId)!
const words = (node: ReactNode): string => Array.isArray(node) ? node.map(words).join('') : typeof node === 'string' ? node : node && typeof node === 'object' && 'props' in node ? words((node as ReactElement<any>).props.children) : ''
const urlTooltip = (tree: ReactNode) => elements(elements(tree).find(el => el.type === Tooltip.Root && find(el, 'share-url'))).find(el => el.type === Tooltip.Popup)!
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
const view = (live = false): ShareView => ({ meetingId: 'note', title: 'Planning', summary: 'Next steps', startedAt: 0, available: true,
  ...(live ? { url: 'https://yogurt.so/s/fictional#key', share: { id: 'fictional', meetingId: 'note', title: 'Planning', startedAt: 0, createdAt: 0, expiresAt: 2_000_000_000_000, status: 'live', transcript: false, meetingDeleted: false } } : {}),
})
async function dialog(value = view(true)) {
  let note: NoteView = { meetingId: 'note', mine: '', enhanced: 'Next steps', edited: false, status: 'done', draft: '', peopleChanged: false }
  const listeners = new Set<(note: NoteView) => void>()
  const notes = { get: vi.fn(async () => note), onChange: vi.fn((cb: (note: NoteView) => void) => { listeners.add(cb); return () => { listeners.delete(cb) } }) }
  const share = { get: vi.fn(async () => value), copyLink: vi.fn(async () => ({ ...value, copied: true })), create: vi.fn(async () => view(true)), update: vi.fn(async () => value), onChange: () => () => {}, onProgress: () => () => {} }
  vi.stubGlobal('window', { yogurt: { share, notes, platform: 'darwin' } })
  const draw = renderer(() => ShareDialog({ id: 'note', onClose() {} }))
  draw()
  const cleanup = vi.mocked(useEffect).mock.calls[0][0]()
  await settle()
  return { draw, share, notes, listeners, note: (status: NoteView['status'], meetingId = 'note') => {
    const next = { ...note, status, meetingId }
    if (meetingId === 'note') note = next
    for (const cb of listeners) cb(next)
  }, cleanup: () => cleanup?.() }
}

it('inherits the app paper and purple mark in both themes, with matching video posters and reduced-motion art', () => {
  const css = readFileSync(new URL('../src/renderer/src/sharing.css', import.meta.url), 'utf8')
  expect(css).not.toMatch(/\.share-stack\s*\{[^}]*--(?:float|ink|heading|written|muted|line):/)
  expect(css).toMatch(/\.share-yogurt-mark\s*\{[^}]*color:var\(--accent\)/)
  for (const reduced of [false, true]) {
    vi.stubGlobal('window', { matchMedia: () => ({ matches: reduced }) })
    const tree = renderer(() => SharePreview({ title: 'Planning', startedAt: 0, summary: 'Next steps', transcript: false, working: false }))()
    const media = elements(tree).filter(el => ['video', 'source', 'img'].includes(el.type as string))
    if (reduced) {
      expect(media[0].props).toMatchObject({ media: '(prefers-color-scheme: dark)', srcSet: expect.stringContaining('dark.webp') })
      expect(media[1].props.src).toContain('light.webp')
    } else {
      expect(media.map(el => [el.props.className, el.props.src, el.props.poster])).toEqual([
        ['share-sky share-sky-light', expect.stringContaining('light.webm'), expect.stringContaining('light.webp')],
        ['share-sky share-sky-dark', expect.stringContaining('dark.webm'), expect.stringContaining('dark.webp')],
      ])
    }
  }
})

it.each([80, 400, 2000])('returns every preview line together within the micro token after a %s ms upload', uploadMs => {
  for (const reduced of [false, true]) {
    let now = 100, working = true, next = 0
    const frames = new Map<number, FrameRequestCallback>()
    vi.stubGlobal('window', { matchMedia: () => ({ matches: reduced }) })
    vi.stubGlobal('performance', { now: () => now })
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.set(++next, cb); return next })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
    const tick = (at: number) => { now = at; const pending = [...frames.values()]; frames.clear(); pending.forEach(cb => cb(now)) }
    const rows = Array.from({ length: 4 }, () => ({
      values: {} as Record<string, string>, children: [{ textContent: '' }, { textContent: '' }, { textContent: '' }],
      get style() { return { setProperty: (key: string, value: string) => { this.values[key] = value } } },
    }))
    const draw = renderer(() => SharePreview({ title: 'Planning', startedAt: 0, summary: '## Next steps\nA summary to share', transcript: false, working }))
    const tree = draw()
    elements(tree).find(el => el.props.className === 'share-note')!.props.ref.current = { querySelectorAll: () => rows }
    const stop = vi.mocked(useEffect).mock.calls[1][0]()
    tick(100 + uploadMs)
    const covered = rows.map(row => row.values['--b'])
    stop?.()
    working = false; draw()
    const cleanup = vi.mocked(useEffect).mock.calls[1][0]()
    tick(100 + uploadMs + 1000 / 120)
    expect(rows.map(row => row.values['--b'])).toEqual(covered)
    expect(rows.every(row => Number(row.values['--a']) > 0)).toBe(true)
    expect(new Set(rows.map(row => row.values['--a'])).size).toBe(1)
    if (reduced) expect(rows.every(row => row.values['--on'] === '0')).toBe(true)
    tick(100 + uploadMs + motion.micro)
    expect(rows.every(row => row.values['--a'] === '38' && row.values['--on'] === '0')).toBe(true)
    expect(frames.size).toBe(0)
    cleanup?.()
  }
})

it('makes the live controls available as soon as Create link succeeds, without waiting for preview motion', async () => {
  const c = await dialog(view(false))
  try {
    let finish!: (value: ShareView) => void
    c.share.create.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    find(c.draw(), 'share-action').props.onClick(); await settle()
    expect(elements(c.draw()).find(el => el.type === SharePreview)?.props.working).toBe(true)
    finish(view(true)); await settle()
    const live = c.draw()
    expect(elements(live).find(el => el.type === SharePreview)?.props.working).toBe(false)
    expect(find(live, 'share-url').props.disabled).toBeUndefined()
    expect(find(live, 'share-stop').props.disabled).toBe(false)
    expect(find(live, 'share-action').props.disabled).toBe(false)
    expect(find(live, 'share-action').props['aria-disabled']).toBeUndefined()
    expect(elements(live).find(el => el.type === Menu.Trigger)?.props.disabled).toBe(false)
    find(live, 'share-url').props.onClick(); await settle()
    expect(c.share.copyLink).toHaveBeenCalledExactlyOnceWith('note')
  } finally { c.cleanup() }
})

it.each([false, true])('uses the browser link for Learn more (live: %s)', async live => {
  const c = await dialog(view(live))
  try {
    const link = elements(c.draw()).find(el => el.props.children === 'Learn more')!
    expect(link.type).toBe('a')
    expect(link.props).toMatchObject({ href: 'https://yogurt.so/sharing', target: '_blank', rel: 'noopener noreferrer' })
  } finally { c.cleanup() }
})

it('keeps the short URL on focus and copying, with two-second feedback only on the control used', async () => {
  vi.useFakeTimers()
  const c = await dialog()
  try {
    for (const source of ['link', 'button']) {
      const tree = c.draw(), link = find(tree, 'share-url')
      expect(link.type).toBe(Tooltip.Trigger) // Native button supplies focus, Enter and Space.
      expect(link.props.render).toBeUndefined()
      expect(link.props.onFocus).toBeUndefined()
      expect(words(link)).toBe('yogurt.so/s/fictio…')
      find(tree, source === 'link' ? 'share-url' : 'share-action').props.onClick()
      await settle()
      const copied = c.draw()
      expect(words(find(copied, 'share-url'))).toBe('yogurt.so/s/fictio…')
      expect(urlTooltip(copied).props.children).toBe(source === 'link' ? 'Copied' : 'Click to copy')
      expect(words(find(copied, 'share-action'))).toBe(source === 'button' ? 'Copied' : 'Copy link')
      expect(elements(copied).some(el => el.props.role === 'status' && el.props.children === 'Copied')).toBe(true)
      const stopTimer = vi.mocked(useEffect).mock.calls[1][0]()
      await vi.advanceTimersByTimeAsync(2000)
      const idle = c.draw()
      expect(urlTooltip(idle).props.children).toBe('Click to copy')
      expect(words(find(idle, 'share-action'))).toBe('Copy link')
      stopTimer?.()
    }
    expect(c.share.copyLink.mock.calls).toEqual([['note'], ['note']])
  } finally { c.cleanup() }
})

it('chooses Transcript from a checked menu before creating and on live links, preserving deleted-note limits', async () => {
  const group = (tree: ReactNode) => elements(tree).filter(el => el.type === Menu.RadioGroup)[1]
  for (const live of [false, true]) {
    const c = await dialog(view(live))
    try {
      expect(find(c.draw(), 'share-transcript').type).toBe(Menu.Trigger)
      expect(group(c.draw()).props.value).toBe('false')
      expect(group(c.draw()).props.children.map((el: ReactElement<any>) => el.props.label)).toEqual(['Included', 'Not included'])
      group(c.draw()).props.onValueChange('true')
      await settle()
      if (live) expect(c.share.update).toHaveBeenCalledExactlyOnceWith('note', { transcript: true })
      else { expect(group(c.draw()).props.value).toBe('true'); expect(c.share.update).not.toHaveBeenCalled() }
    } finally { c.cleanup() }
  }
  const c = await dialog({ ...view(true), available: false })
  try { expect(group(c.draw()).props.children.map((el: ReactElement<any>) => el.props.disabled)).toEqual([true, false]) }
  finally { c.cleanup() }
})

it('shows each expiry from now, refreshing when opened later while retaining the live end date', async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-09T20:00:00Z'))
  const value = view(true), c = await dialog(value)
  const group = () => elements(c.draw()).find(el => el.type === Menu.RadioGroup)!
  try {
    for (const elapsed of [0, 2 * 86_400_000]) {
      vi.setSystemTime(Date.now() + elapsed)
      elements(c.draw()).find(el => el.type === Menu.Root)!.props.onOpenChange(true)
      expect(group().props.children.map((el: ReactElement<any>) => el.props.label)).toEqual([1, 7, 30].map(day => `In ${day} ${day === 1 ? 'day' : 'days'} · ${shareDate(Date.now() + day * 86_400_000)}`))
      expect(elements(c.draw()).find(el => el.type === Menu.Trigger)?.props.children.props.children[0].props.children).toBe(shareDate(value.share!.expiresAt, true))
    }
    group().props.onValueChange('7'); await settle()
    expect(c.share.update).toHaveBeenCalledExactlyOnceWith('note', { days: 7 })
  } finally { c.cleanup() }
})

it('waits for the summary for create and live updates, handles races and failure, and cancels every close without sharing', async () => {
  for (const operation of ['create', 'transcript', 'expiry']) {
    for (const end of ['done', 'failed', 'stopped', 'close', 'exit', 'unmount']) {
      const c = await dialog(view(operation !== 'create'))
      try {
        c.note('writing')
        const tree = c.draw()
        expect(find(tree, 'share-action').props.disabled).toBe(false)
        if (operation === 'create') find(tree, 'share-action').props.onClick()
        else elements(tree).filter(el => el.type === Menu.RadioGroup)[operation === 'transcript' ? 1 : 0].props.onValueChange(operation === 'transcript' ? 'true' : '7')
        await settle()
        const waiting = c.draw()
        expect((waiting as ReactElement<any>).props.busy).toBe(false) // Escape and the backdrop can close while waiting.
        expect(elements(waiting).some(el => el.props.role === 'status' && el.props.children === 'Waiting for the summary…')).toBe(true)
        expect(elements(waiting).some(el => el.props.role === 'alert')).toBe(false)
        expect(c.share.create).not.toHaveBeenCalled(); expect(c.share.update).not.toHaveBeenCalled()
        c.note('done', 'unrelated'); await settle()
        expect(c.share.create).not.toHaveBeenCalled(); expect(c.share.update).not.toHaveBeenCalled()
        if (end === 'close') (waiting as ReactElement<any>).props.onCancel()
        if (end === 'unmount') c.cleanup()
        if (end === 'exit') elements(waiting).find(el => el.props.className === 'share-body')!.props.ref.current = { closest: () => ({}) }
        c.note(end === 'failed' || end === 'stopped' ? end : 'done')
        await settle()
        if (end === 'done') {
          if (operation === 'create') expect(c.share.create).toHaveBeenCalledExactlyOnceWith('note', { days: 30, transcript: false })
          else expect(c.share.update).toHaveBeenCalledExactlyOnceWith('note', operation === 'transcript' ? { transcript: true } : { days: 7 })
        } else {
          expect(c.share.create).not.toHaveBeenCalled(); expect(c.share.update).not.toHaveBeenCalled()
          if (end === 'failed' || end === 'stopped') {
            expect(elements(c.draw()).find(el => el.props.role === 'alert')?.props.children[0]).toBe("Yogurt couldn't finish the summary.")
            expect(find(c.draw(), 'share-retry')).toBeUndefined()
          }
        }
        expect(c.listeners.size).toBe(0)
      } finally { c.cleanup() }
    }
  }
  const c = await dialog(view(false))
  try {
    // Generation can restart after the renderer checks but before main handles create.
    c.share.create.mockImplementationOnce(async () => { c.note('writing'); return { ...view(false), problem: 'busy' } })
    find(c.draw(), 'share-action').props.onClick(); await settle()
    expect(c.share.create).toHaveBeenCalledTimes(1)
    expect(elements(c.draw()).some(el => el.props.role === 'alert')).toBe(false)
    c.note('done'); await settle()
    expect(c.share.create).toHaveBeenCalledTimes(2)
    expect(c.listeners.size).toBe(0)
  } finally { c.cleanup() }
  const race = await dialog(view(false))
  try {
    let reply!: (note: NoteView) => void
    race.notes.get.mockImplementationOnce(() => new Promise(resolve => { reply = resolve }))
    find(race.draw(), 'share-action').props.onClick(); await settle()
    race.note('done'); await settle()
    reply({ meetingId: 'note', status: 'writing' } as NoteView); await settle()
    expect(race.share.create).toHaveBeenCalledOnce()
    expect(race.listeners.size).toBe(0)
  } finally { race.cleanup() }
})


it('shows linked terms for every new or repeated creation, and the Link info tooltip only for live links', async () => {
  for (const state of ['new', 'ended', 'expired', 'live'] as const) {
    const value = state === 'new' ? view(false) : { ...view(true), share: { ...view(true).share!, status: state } }
    const c = await dialog(value)
    try {
      const tree = c.draw(), links = elements(tree).filter(el => el.type === 'a' && el.props.href !== 'https://yogurt.so/sharing')
      expect(links.map(link => link.props.href)).toEqual(state === 'live' ? [] : ['https://yogurt.so/terms', 'https://yogurt.so/privacy'])
      for (const link of links) expect(link.props).toMatchObject({ target: '_blank', rel: 'noopener noreferrer' })
      expect(!!find(tree, 'share-link-info')).toBe(state === 'live')
      expect(find(tree, 'share-action').props.disabled).toBe(false)
      if (state !== 'live') {
        const agreement = elements(tree).find(el => el.props.className === 'share-agreement')!
        expect(words(agreement)).toBe('By creating a link, you agree to our Terms and Privacy Policy.')
        for (const locale of LOCALES) {
          setLanguage(locale.id)
          const agreement = elements(c.draw()).find(el => el.props.className === 'share-agreement')!
          expect(elements(agreement).filter(el => el.type === 'a')).toHaveLength(2)
          expect(JSON.stringify(agreement)).not.toMatch(/\{terms\}|\{privacy\}/)
        }
      }
    } finally { setLanguage('en'); c.cleanup() }
  }
})

it('updates the footer overflow cue when the body resizes and disconnects on unmount', async () => {
  let resize!: () => void
  const observe = vi.fn(), disconnect = vi.fn()
  vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { resize = callback } observe = observe; disconnect = disconnect })
  const c = await dialog(view(false))
  let stop: (() => void) | void = undefined
  try {
    const tree = c.draw(), child = {}, body = { clientHeight: 200, scrollHeight: 200, children: [child], closest: () => null }
    elements(tree).find(el => el.props.className === 'share-body')!.props.ref.current = body
    stop = vi.mocked(useEffect).mock.calls[2][0]()
    const overflow = () => elements(c.draw()).find(el => el.type === 'footer')!.props['data-overflow']
    expect(overflow()).toBe(false)
    expect(observe.mock.calls).toEqual([[body], [child]])
    body.scrollHeight = 300; resize()
    expect(overflow()).toBe(true)
    body.clientHeight = 300; resize()
    expect(overflow()).toBe(false)
  } finally { stop?.(); c.cleanup() }
  expect(disconnect).toHaveBeenCalledOnce()
})

it('offers the Link explainer through a focusable hover tooltip and screen-reader description, without a visible paragraph', async () => {
  const c = await dialog()
  try {
    const tree = c.draw(), info = find(tree, 'share-link-info')
    const sentence = 'The shared page updates when you edit or rename this meeting.'
    expect(info.type).toBe(Tooltip.Trigger)
    expect(info.props).toMatchObject({ tabIndex: 0, role: 'img', 'aria-label': 'Link information', 'aria-description': sentence, delay: 180, closeOnClick: false })
    expect(info.props.render.type).toBe('span')
    expect(info.props.onClick).toBeUndefined()
    expect(info.props.disabled).toBeUndefined()
    const root = elements(tree).find(el => el.type === Tooltip.Root && find(el, 'share-link-info'))!
    const positioner = elements(root).find(el => el.type === Tooltip.Positioner)!
    expect(positioner.props).toMatchObject({ anchor: elements(tree).find(el => el.props.id === 'share-link-label')!.props.ref, align: 'start', collisionPadding: 20 })
    const popup = elements(root).find(el => el.type === Tooltip.Popup)!
    expect(popup.props).toMatchObject({ role: 'tooltip', children: sentence })
    expect(elements(tree).some(el => el.type === 'p' && words(el) === sentence)).toBe(false)
  } finally { c.cleanup() }
})
