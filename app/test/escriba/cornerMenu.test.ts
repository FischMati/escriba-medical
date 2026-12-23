import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Children, isValidElement, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { Menu } from '@base-ui/react/menu'
import { CornerMenu } from '../../src/renderer/src/components/CornerMenu'
import { cornerLinks, cornerRows } from '../../src/renderer/src/components/cornerMenuModel'
import type { UpdateStatus } from '../../src/shared/types'

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), useState: vi.fn(), useRef: vi.fn(), useEffect: vi.fn() }))
const ready: UpdateStatus = { version: '0.3.9', next: '0.3.10', state: 'ready', available: true, on: true }
const off = vi.fn(), restart = vi.fn(), go = vi.fn(), shortcuts = vi.fn()
let notify: (s: UpdateStatus) => void
let values: unknown[], cursor: number, tree: ReactNode
function nodes(node: ReactNode): ReactElement<Record<string, any>>[] {
  if (Array.isArray(node)) return node.flatMap(nodes)
  if (!isValidElement<Record<string, any>>(node)) return []
  return [node, ...nodes(node.props.children)]
}
function render(recording = false, visible = true, section = '/settings') {
  cursor = 0
  tree = CornerMenu({ visible, section, recording, go, shortcuts })
}
const props = (id: string) => nodes(tree).find(n => n.props['data-testid'] === id)?.props
const root = () => nodes(tree).find(n => n.type === Menu.Root)!.props
function mount() { render(); return vi.mocked(useEffect).mock.lastCall![0]() }
beforeEach(() => {
  vi.clearAllMocks(); values = []; cursor = 0
  vi.mocked(useState).mockImplementation(((initial: unknown) => {
    const i = cursor++
    if (!(i in values)) values[i] = typeof initial === 'function' ? initial() : initial
    return [values[i], (v: unknown) => { values[i] = v }]
  }) as typeof useState)
  vi.mocked(useRef).mockImplementation(((initial: unknown) => {
    const i = cursor++
    return values[i] ??= { current: initial }
  }) as typeof useRef)
  restart.mockResolvedValue(true)
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) })
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn(), yogurt: { updates: {
    status: () => new Promise<UpdateStatus>(() => {}),
    onStatus: (fn: typeof notify) => { notify = fn; return off }, restart,
  } } })
})
afterEach(() => vi.unstubAllGlobals())

it('uses the Medical menu and appends the downloaded version nearest the corner button', () => {
  mount(); notify(ready); render()
  expect(cornerRows).toEqual(['settings','trash','shortcuts','tutorials','news','github'])
  const items = nodes(tree).filter(n => n.type === Menu.Item || n.type === Menu.LinkItem)
  expect(items.slice(0,-1).map(n => n.props.label)).toEqual(['Settings','Trash','Keyboard shortcuts','Tutoriales',"What's new",'Star us on GitHub'])
  expect(items.at(-1)?.props['data-testid']).toBe('update-restart')
  expect(JSON.stringify(tree)).toContain('Restart to update · 0.3.10')
  const links = items.filter(n => n.type === Menu.LinkItem)
  for (const link of links) {
    const trailing = Children.toArray(link.props.children).slice(2) // after the leading icon and label
    expect(trailing.map(node => isValidElement<{ className: string }>(node) ? node.props.className : node))
      .toEqual(link.props.href === cornerLinks.news ? ['corner-row-dot'] : [])
  }
  expect(nodes(tree).filter(n => n.type === 'kbd').map(n => n.props.children)).toEqual(['⌘,', '⌘3', '⌘/'])
  expect(links.map(n => n.props.href)).toEqual([
    'https://fischmati.github.io/escriba-medical/tutoriales/', 'https://github.com/FischMati/escriba-descargas/releases',
    'https://github.com/FischMati/escriba-medical',
  ])
  expect(props('settings-open')!['aria-current']).toBe('page')
  const focus = vi.fn()
  props('corner-menu-button')!.ref.current = { focus }
  for (const [i, item] of ['settings-open', 'nav-trash', 'corner-shortcuts'].entries()) {
    root().onOpenChange(true); render()
    props(item)!.onClick(); render()
    expect(root().open).toBe(false)
    expect(props('corner-menu')!.finalFocus).toBe(false)
    root().onOpenChangeComplete(true)
    expect(focus).toHaveBeenCalledTimes(i)
    root().onOpenChangeComplete(false)
    root().onOpenChangeComplete(false)
    expect(focus).toHaveBeenCalledTimes(i + 1)
  }
  expect(go.mock.calls).toEqual([['/trash']]); expect(shortcuts).toHaveBeenCalledOnce()
  render(false, true, '/trash')
  props('settings-open')!.onClick()
  root().onOpenChangeComplete(false)
  expect(go.mock.calls).toEqual([['/trash'], ['/settings']])
})
