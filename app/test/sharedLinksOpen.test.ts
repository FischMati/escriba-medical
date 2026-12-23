import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { SharedLinks } from '../src/renderer/src/screens/SharedLinks'
import { ShareMenu } from '../src/renderer/src/components/ShareMenu'
import { ShareDialog } from '../src/renderer/src/components/ShareDialog'
import type { SharedLink } from '../src/shared/sharing'

// One hook store per mounted component; effects run after each draw when their deps change.
type Hooks = { state(initial: unknown): [unknown, (next: unknown) => void]; ref(initial: unknown): { current: unknown }; effect(run: () => void | (() => void), deps?: unknown[]): void }
const hooks = vi.hoisted(() => ({ current: undefined as unknown as Hooks }))
vi.mock('react', async original => ({ ...await original<typeof import('react')>(),
  useState: (initial: unknown) => hooks.current.state(initial),
  useRef: (initial: unknown) => hooks.current.ref(initial),
  useEffect: (run: () => void | (() => void), deps?: unknown[]) => hooks.current.effect(run, deps),
  useLayoutEffect: () => {}, useCallback: (fn: unknown) => fn,
}))
let mounted: (() => void)[] = []
function mount(component: () => ReactNode) {
  const values: unknown[] = [], refs: { current: unknown }[] = [], effects: { deps?: unknown[]; cleanup?: () => void }[] = []
  let s = 0, r = 0, e = 0, pending: (() => void)[] = []
  const api: Hooks = {
    state(initial) {
      const i = s++
      if (!(i in values)) values[i] = typeof initial === 'function' ? initial() : initial
      return [values[i], next => { values[i] = typeof next === 'function' ? next(values[i]) : next }]
    },
    ref: initial => refs[r++] ??= { current: initial },
    effect(run, deps) {
      const i = e++, prev = effects[i]
      if (prev && deps && deps.every((dep, n) => dep === prev.deps?.[n])) return
      pending.push(() => { prev?.cleanup?.(); effects[i] = { deps, cleanup: run() || undefined } })
    },
  }
  // returns what this draw rendered, before its effects ran: the frame the user would see
  const draw = () => { s = r = e = 0; pending = []; hooks.current = api; const tree = component(); pending.forEach(run => run()); return tree }
  mounted.push(() => effects.forEach(effect => effect?.cleanup?.()))
  return draw
}
type Element = ReactElement<Record<string, any>>
const elements = (node: ReactNode): Element[] => Array.isArray(node) ? node.flatMap(elements) : isValidElement<Record<string, any>>(node) ? [node, ...elements(node.props.children)] : []
const dialog = (tree: ReactNode) => elements(tree).find(el => el.type === ShareDialog)
const row = (tree: ReactNode, title: string) => elements(tree).find(el => el.type === 'button' && el.props.className === 'native-meeting-link' && JSON.stringify(el.props.children).includes(title))!
const settle = () => new Promise(resolve => setTimeout(resolve))

const link = (meetingId: string, title: string, more: Partial<SharedLink> = {}): SharedLink =>
  ({ id: `link-${meetingId}`, meetingId, title, startedAt: 1, createdAt: 2, expiresAt: 9e12, transcript: false, status: 'live', meetingDeleted: false, ...more })
let go: ReturnType<typeof vi.fn>, links: SharedLink[]
const beforeUse = vi.fn(async () => true)
const menu = (id: string) => mount(() => ShareMenu({ id, shown: 'enhanced', status: 'done', hasEnhanced: true, hasNotes: true, hasTranscript: true, trashed: false, beforeUse }))
const list = async () => { const draw = mount(() => SharedLinks()); draw(); await settle(); return draw }
beforeEach(() => {
  go = vi.fn(); beforeUse.mockClear()
  links = [link('note', 'Planning'), link('gone', 'Retro', { meetingDeleted: true }), link('past', 'Kickoff', { status: 'ended', endedAt: 3 })]
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn(), yogurt: { platform: 'darwin', nav: { go },
    share: { list: async () => links, onChange: () => vi.fn() }, meetings: { onChange: () => vi.fn() } } })
  vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn(), activeElement: null })
  vi.stubGlobal('requestAnimationFrame', vi.fn())
})
afterEach(() => { mounted.forEach(unmount => unmount()); mounted = []; vi.unstubAllGlobals() })

it('an open row opens its meeting with the link dialog already over it, and closing leaves you on the meeting', async () => {
  const links = await list()
  // Enter on the row is the same click: rows are buttons
  row(links(), 'Planning').props.onClick({ currentTarget: {} })
  expect(go).toHaveBeenCalledExactlyOnceWith('/note/note')
  expect(dialog(links())).toBeUndefined()
  // the meeting's first frame already has the dialog, with no second click and no save to wait for
  const meeting = menu('note')
  expect(dialog(meeting())?.props.id).toBe('note')
  expect(dialog(meeting())?.props.id).toBe('note')
  expect(beforeUse).not.toHaveBeenCalled()
  // Esc or Done closes it there and focus returns to Share
  const focus = vi.fn()
  elements(meeting()).find(el => el.props['data-testid'] === 'share-button')!.props.ref.current = { focus }
  dialog(meeting())!.props.onClose()
  expect(dialog(meeting())).toBeUndefined()
  expect(focus).toHaveBeenCalledOnce()
  expect(go).toHaveBeenCalledOnce()
  // once closed, opening the meeting again doesn't bring it back
  expect(dialog(menu('note')())).toBeUndefined()
})

it('a row whose meeting was deleted manages its link on the list, and ended rows only open the meeting', async () => {
  const links = await list()
  row(links(), 'Retro').props.onClick({ currentTarget: {} })
  expect(go).not.toHaveBeenCalled()
  expect(dialog(links())?.props.id).toBe('gone')
  dialog(links())!.props.onClose()
  elements(links()).find(el => el.props.id === 'links-ended-tab')!.props.onClick()
  row(links(), 'Kickoff').props.onClick()
  expect(go).toHaveBeenCalledExactlyOnceWith('/note/past')
  expect(dialog(menu('past')())).toBeUndefined()
})

it('another meeting opened first drops the request', async () => {
  const links = await list()
  row(links(), 'Planning').props.onClick({ currentTarget: {} })
  expect(dialog(menu('other')())).toBeUndefined()
  expect(dialog(menu('note')())).toBeUndefined()
})

it('explains sharing only after a successful empty list, without status tabs or the list subtitle', async () => {
  links = []
  const draw = mount(() => SharedLinks())
  expect(elements(draw()).some(el => el.props.testId === 'shared-links-none')).toBe(false)
  await settle()
  const tree = elements(draw())
  expect(tree.find(el => el.props.testId === 'shared-links-none')?.props.title).toBe('Share a meeting with a link')
  const empty = tree.find(el => el.props.testId === 'shared-links-none')!
  expect(empty.props.description.props.children[0]).toBe('Click Share on a meeting. Notes are encrypted before they leave your computer.')
  expect(elements(empty.props.description).find(el => el.type === 'a')?.props).toEqual({
    className: 'text-action', href: 'https://yogurt.so/sharing', target: '_blank', rel: 'noopener noreferrer', children: 'Learn more',
  })
  expect(empty.props.children).toBeUndefined()
  expect(tree.some(el => el.props.role === 'tablist' || el.props.role === 'tabpanel' || el.props.className === 'trash-note')).toBe(false)
})

it('keeps the status tabs when all links have ended, including the empty Open tab', async () => {
  links = [link('past', 'Kickoff', { status: 'ended', endedAt: 3 })]
  const draw = await list()
  expect(elements(draw()).some(el => el.props.testId === 'shared-links-none')).toBe(false)
  expect(elements(draw()).find(el => el.props.className === 'links-empty')?.props.children).toBe('No open links. None of your shared links can be read.')
  elements(draw()).find(el => el.props.id === 'links-ended-tab')!.props.onClick()
  expect(row(draw(), 'Kickoff')).toBeDefined()
})

it('replaces the explanation with status tabs when the first link arrives', async () => {
  links = []
  let changed = () => {}
  window.yogurt.share.onChange = fn => { changed = fn; return () => {} }
  const draw = await list()
  expect(elements(draw()).some(el => el.props.testId === 'shared-links-none')).toBe(true)
  links = [link('note', 'Planning')]
  changed(); await settle()
  expect(elements(draw()).some(el => el.props.testId === 'shared-links-none')).toBe(false)
  expect(elements(draw()).some(el => el.props.role === 'tablist')).toBe(true)
  expect(row(draw(), 'Planning')).toBeDefined()
})

it('does not describe a failed read as never shared, and retry can recover to empty', async () => {
  links = []
  window.yogurt.share.list = vi.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue([])
  const draw = await list()
  expect(elements(draw()).some(el => el.props.testId === 'shared-links-none')).toBe(false)
  elements(draw()).find(el => el.props.testId === 'shared-links-error')!.props.retry()
  await settle()
  expect(elements(draw()).some(el => el.props.testId === 'shared-links-none')).toBe(true)
})
