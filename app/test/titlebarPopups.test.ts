import { Menu } from '@base-ui/react/menu'
import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { isValidElement, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Popover } from '@base-ui/react/popover'
import { Tooltip } from '@base-ui/react/tooltip'
import { useNotePopover } from '../src/renderer/src/useNotePopover'
import { FolderChip } from '../src/renderer/src/components/FolderPicker'
import { PopupLayer } from '../src/renderer/src/components/PopupLayer'
import { MicMenu } from '../src/renderer/src/components/MicMenu'
import { SpokenPicker } from '../src/renderer/src/components/SpokenMenu'
import { NoteMenu } from '../src/renderer/src/components/NoteMenu'
import { ShareMenu } from '../src/renderer/src/components/ShareMenu'
import { ActionTooltipPopup } from '../src/renderer/src/components/ActionTooltipPopup'

vi.mock('react', async original => ({ ...await original<typeof import('react')>(),
  useState: vi.fn(), useRef: vi.fn(), useEffect: vi.fn(), useLayoutEffect: vi.fn(), useCallback: (fn: unknown) => fn, useMemo: (fn: () => unknown) => fn(),
}))
vi.mock('../src/renderer/src/motion', () => ({ usePopoverPresence: (value: unknown) => ({ value, props: {} }), useReducedMotion: () => false }))
vi.mock('../src/renderer/src/folders', () => ({ useFolderRead: () => ({ folders: [] }) }))
afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

function draw(component: () => ReactNode, states: unknown[]) {
  let state = 0
  vi.mocked(useState).mockImplementation((initial?: unknown) => {
    const i = state++
    if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial
    return [states[i], (next: unknown) => { states[i] = typeof next === 'function' ? next(states[i]) : next }]
  })
  vi.mocked(useRef).mockImplementation(initial => ({ current: initial }))
  return component()
}
function path(node: ReactNode, id: string): ReactElement<Record<string, any>>[] | undefined {
  if (Array.isArray(node)) return node.map(child => path(child, id)).find(Boolean)
  if (!isValidElement<Record<string, any>>(node)) return
  if (node.props['data-testid'] === id) return [node]
  const child = path(node.props.children, id)
  return child && [node, ...child]
}
const mics = { choice: 'studio', using: 'Studio', defaultName: 'Built-in', devices: [{ id: 'studio', name: 'Studio' }] }
const note = { recording: false, onRename() {}, onDelete() {}, generation: { label: 'Regenerate summary', reason: undefined }, hasSummary: true, edited: false, rewriteOpen: false, setRewriteOpen() {}, onWriteAgain() {} }

it('Auto keeps the saved selection and exposes its resolved microphone in a tooltip', () => {
  const tree = draw(() => MicMenu({ recording: true, compact: true, placement: 'below' }), [{ ...mics, choice: null }, 'keyboard', null])
  const auto = path(tree, 'mic-auto')!.at(-1)!
  expect(auto.props['aria-checked']).toBe(true)
  expect(path(auto, 'mic-auto-name')).toBeUndefined()
  const markup = renderToStaticMarkup(auto)
  expect(markup).toContain('Auto')
  expect(markup).toContain('data-icon="Check"')
  expect(markup).toContain('title="Built-in"')
  expect(markup).not.toMatch(/mic-auto-info|data-icon="Info"/)
})

it('places the layer in a body portal with the app popup z-index and a fixed, collision-aware anchor', () => {
  const anchor = { current: null }
  const root = PopupLayer({ anchor, children: 'Menu' }).props.children
  expect(root.type).toBe(Popover.Root)
  expect(root.props.open).toBe(true)
  expect(root.props.modal).toBe(false)
  const portal = root.props.children
  expect(portal.type).toBe(Popover.Portal)
  expect(portal.props.container).toBeUndefined()
  const positioner = portal.props.children
  expect(positioner.type).toBe(Popover.Positioner)
  expect(positioner.props).toMatchObject({ anchor, side: 'bottom', align: 'end', sideOffset: 8, collisionPadding: 12, positionMethod: 'fixed' })
  expect(positioner.props.className).toContain('z-[80]')
})

it.each([
  ['microphones', () => draw(() => MicMenu({ recording: true, compact: true, placement: 'below' }), [mics, 'keyboard', 'Studio']), ['mic-menu', 'rec-mic-note']],
  ['spoken choices', () => draw(() => SpokenPicker({ state: ['en', vi.fn()] }), ['keyboard', false, 0, false]), ['spoken-menu']],
  ['spoken languages', () => draw(() => SpokenPicker({ state: ['en', vi.fn()] }), ['keyboard', true, 0, false]), ['spoken-menu']],
  ['More', () => draw(() => NoteMenu(note), ['keyboard', false]), ['note-menu']],
  ['regenerate', () => draw(() => NoteMenu({ ...note, rewriteOpen: true }), [false, false]), ['note-regenerate']],
  ['Share and feedback', () => draw(() => ShareMenu({ hasNotes: true, hasTranscript: true, trashed: false, id: 'note', shown: 'mine', status: 'done', hasEnhanced: true, beforeUse: async () => true }), [false, true, { text: 'Copied', kind: 'copied' }]), ['share-menu', 'share-said']],
] as const)('%s cannot render its popup inside workspace-content', (_name, render, ids) => {
  const tree = render()
  for (const id of ids) {
    const ancestors = path(tree, id)!
    expect(ancestors, id).toBeDefined()
    expect(ancestors.some(node => node.type === (id === 'share-menu' ? Menu.Portal : PopupLayer)), id).toBe(true)
    expect(ancestors.at(-1)!.props.className).not.toMatch(/\babsolute\b/)
    if (['mic-menu', 'spoken-menu', 'note-menu', 'share-menu'].includes(id)) expect(ancestors.at(-1)!.props.className).toContain('workspace-menu')
  }
})

it('keeps recorder action tooltips in the same portal layer', () => {
  const tree = ActionTooltipPopup({ label: 'Stop recording' })
  expect(tree.type).toBe(Tooltip.Portal)
  expect(tree.props.children.type).toBe(Tooltip.Positioner)
  expect(tree.props.children.props.className).toBe('z-[80]')
})

it('keeps the non-popup microphone fallback text inline in Settings', () => {
  const tree = draw(() => MicMenu({ recording: false, placement: 'below' }), [mics, false, 'Studio'])
  expect(path(tree, 'rec-mic-note')!.some(node => node.type === PopupLayer)).toBe(false)
})

it('focuses the selected microphone after the portal mounts and restores its trigger on Escape', () => {
  const tree = draw(() => MicMenu({ recording: true, compact: true, placement: 'below' }), [mics, 'keyboard', null])
  const popup = path(tree, 'mic-menu')!.at(-1)!, trigger = path(tree, 'rec-mic-chip')!.at(-1)!
  const selected = { focus: vi.fn() }, first = { focus: vi.fn() }, button = { focus: vi.fn() }
  trigger.props.ref.current = button
  const menu = { querySelector: (selector: string) => selector.includes('aria-checked') ? selected : first, querySelectorAll: () => [first, selected] }
  popup.props.ref(menu)
  expect(selected.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true })
  expect(first.focus).not.toHaveBeenCalled()
  vi.stubGlobal('document', { activeElement: selected })
  const event = { key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() }
  popup.props.onKeyDown(event)
  expect(button.focus).toHaveBeenCalledOnce()
  expect(event.preventDefault).toHaveBeenCalledOnce()
  expect(event.stopPropagation).toHaveBeenCalledOnce()
})

it.each([
  [() => draw(() => MicMenu({ recording: true, compact: true, placement: 'below' }), [mics, 'keyboard', null]), 'mic-menu', 'rec-mic-chip'],
  [() => draw(() => SpokenPicker({ state: ['en', vi.fn()] }), ['keyboard', false, 0, false]), 'spoken-menu', 'spoken-chip'],
  [() => draw(() => NoteMenu(note), ['keyboard', false]), 'note-menu', 'note-menu-button'],
] as const)('Tab leaves the portaled menu from its trigger in document order (%s)', (render, menuId, triggerId) => {
  const tree = render(), focus = vi.fn(), preventDefault = vi.fn()
  path(tree, triggerId)!.at(-1)!.props.ref.current = { focus }
  vi.stubGlobal('document', { activeElement: null })
  path(tree, menuId)!.at(-1)!.props.onKeyDown({ key: 'Tab', preventDefault })
  expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true })
  expect(preventDefault).not.toHaveBeenCalled()
})

it('keeps a portaled menu entry at its own corner instead of inheriting the anchor offset', () => {
  const css = readFileSync(new URL('../src/renderer/src/styles.css', import.meta.url), 'utf8')
  expect(css).toContain('.popup-layer>.menu-entry { --transform-origin:top right; }')
  expect(css).toContain('.popup-layer[data-side=top]>.menu-entry { --transform-origin:bottom right; }')
})

it.each([true, false])('focuses an available input before other metadata controls when the portal mounts (input: %s)', hasInput => {
  const addEventListener = vi.fn(), removeEventListener = vi.fn(), focus = vi.fn(), buttonFocus = vi.fn(), close = vi.fn()
  vi.stubGlobal('document', { addEventListener, removeEventListener })
  const card = { current: null as HTMLDivElement | null }
  const chip = { current: { contains: () => false } as unknown as HTMLButtonElement }
  const mount = useNotePopover(card, chip, close)
  expect(focus).not.toHaveBeenCalled()
  const element = { querySelector: (selector: string) => selector === 'input' ? hasInput ? { focus } : null : { focus: buttonFocus }, contains: () => false } as unknown as HTMLDivElement
  const cleanup = mount(element)
  expect(card.current).toBe(element)
  expect(hasInput ? focus : buttonFocus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true })
  expect(hasInput ? buttonFocus : focus).not.toHaveBeenCalled()
  const away = addEventListener.mock.calls[0][1]
  away({ target: {} })
  expect(close).toHaveBeenCalledExactlyOnceWith(false)
  cleanup?.()
  expect(removeEventListener).toHaveBeenCalledExactlyOnceWith('pointerdown', away)
  expect(card.current).toBeNull()
})

// The popup is outside the trigger's DOM subtree, as it is in the actual portal.
function folderMenu() {
  const states: unknown[] = [null, null, false, 'keyboard']
  const render = () => draw(() => FolderChip({ meetingId: 'note' }), states)
  const tree = render() as ReactElement<Record<string, any>>
  const popup = path(tree, 'folder-menu')!.at(-1)!
  const trigger = path(tree, 'note-folders')!.at(-1)!
  const inside = {}, outside = {}
  const items = Array.from({ length: 13 }, () => ({ focus: vi.fn() }))
  const focus = vi.fn(), addEventListener = vi.fn(), removeEventListener = vi.fn()
  tree.props.ref.current = { contains: () => false, querySelectorAll: () => [] }
  trigger.props.ref.current = { focus }
  if (popup.props.ref) popup.props.ref.current = { contains: (target: unknown) => target === inside, querySelectorAll: () => items }
  vi.stubGlobal('document', { activeElement: items[0], addEventListener, removeEventListener })
  return { render, popup, items, focus, inside, outside, addEventListener, removeEventListener }
}

it.each([['ArrowDown', 1], ['ArrowUp', 12], ['Home', 0], ['End', 12]] as const)('reaches folder choices and the New folder action outside the trigger subtree with %s', (key, index) => {
  const menu = folderMenu()
  const event = { key, preventDefault: vi.fn(), stopPropagation: vi.fn() }
  menu.popup.props.onKeyDown(event)
  expect(menu.items[index].focus).toHaveBeenCalledOnce()
  expect(event.preventDefault).toHaveBeenCalledOnce()
})

it.each(['Escape', 'Tab'])('returns focus to the folder trigger on %s, allowing Tab to continue', key => {
  const menu = folderMenu()
  const event = { key, preventDefault: vi.fn(), stopPropagation: vi.fn() }
  menu.popup.props.onKeyDown(event)
  expect(menu.focus).toHaveBeenCalledOnce()
  expect(path(menu.render(), 'note-folders')!.at(-1)!.props['aria-expanded']).toBe(false)
  expect(event.preventDefault).toHaveBeenCalledTimes(key === 'Escape' ? 1 : 0)
})

it('keeps the folder popup open on its own controls and dismisses an outside click', () => {
  const menu = folderMenu()
  const effect = vi.mocked(useEffect).mock.calls.find(([, deps]) => deps?.length === 1 && deps[0] === 'keyboard')![0]
  const cleanup = effect()
  const away = menu.addEventListener.mock.calls[0][1]
  away({ target: menu.inside })
  expect(path(menu.render(), 'note-folders')!.at(-1)!.props['aria-expanded']).toBe(true)
  away({ target: menu.outside })
  expect(path(menu.render(), 'note-folders')!.at(-1)!.props['aria-expanded']).toBe(false)
  cleanup?.()
  expect(menu.removeEventListener).toHaveBeenCalledWith('mousedown', away)
})
