import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { moveMeetingsToTrash, moveToTrash, toasts, TrashLinkConfirm, TrashToast } from '../src/renderer/src/components/TrashToast'
import { DeleteNote } from '../src/renderer/src/components/DeleteNote'
import type { SharedLink } from '../src/shared/sharing'

// One hook store per mounted component; effects run after each draw when their deps change.
type Hooks = { state(initial: unknown): [unknown, (next: unknown) => void]; ref(initial: unknown): { current: unknown }; effect(run: () => void | (() => void), deps?: unknown[]): void }
const hooks = vi.hoisted(() => ({ current: undefined as unknown as Hooks }))
vi.mock('react', async original => ({ ...await original<typeof import('react')>(),
  useState: (initial: unknown) => hooks.current.state(initial),
  useRef: (initial: unknown) => hooks.current.ref(initial),
  useEffect: (run: () => void | (() => void), deps?: unknown[]) => hooks.current.effect(run, deps),
  useLayoutEffect: () => {},
}))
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
  const draw = () => { s = r = e = 0; pending = []; hooks.current = api; const tree = component(); pending.forEach(run => run()); return tree }
  mounted.push(() => effects.forEach(effect => effect?.cleanup?.()))
  return draw
}
let mounted: (() => void)[] = []
type Element = ReactElement<Record<string, any>>
const elements = (node: ReactNode): Element[] => Array.isArray(node) ? node.flatMap(elements) : isValidElement<Record<string, any>>(node) ? [node, ...elements(node.props.children)] : []
const byTestId = (node: ReactNode, id: string) => elements(node).find(el => el.props['data-testid'] === id)
const settle = () => new Promise(resolve => setTimeout(resolve))

const link = (meetingId: string, status: SharedLink['status'] = 'live'): SharedLink =>
  ({ id: `link-${meetingId}`, meetingId, title: 'Planning', startedAt: 1, createdAt: 2, expiresAt: Date.now() + 86_400_000, transcript: false, status, meetingDeleted: false })
let links: SharedLink[], trash: ReturnType<typeof vi.fn>, retry: ReturnType<typeof vi.fn>, restore: ReturnType<typeof vi.fn>
let confirm: () => ReactNode
beforeEach(() => {
  links = []
  trash = vi.fn(async (id: string) => { links = links.map(l => l.meetingId === id && l.status === 'live' ? { ...l, status: 'ended' } : l); return 'trashed' })
  retry = vi.fn(async (id: string) => { links = links.map(l => l.meetingId === id ? { ...l, status: 'ended' } : l) })
  restore = vi.fn(async () => {})
  vi.stubGlobal('document', { createElement: () => ({}), addEventListener: vi.fn(), removeEventListener: vi.fn(), visibilityState: 'visible' })
  vi.stubGlobal('window', { matchMedia: () => ({ matches: true }), yogurt: {
    share: { list: vi.fn(async () => links), retry },
    meetings: { trash, restore, takeRecordingReminder: async () => null, onChange: () => vi.fn() },
    preCall: { state: async () => null, onChange: () => vi.fn() },
    setup: { state: async () => ({ phase: 'ready', fraction: 1 }), onState: () => vi.fn() },
    nav: { go: vi.fn() },
  } })
  vi.spyOn(toasts, 'add').mockReturnValue('trash-toast')
  vi.spyOn(toasts, 'update').mockImplementation(() => {})
  vi.spyOn(toasts, 'close').mockImplementation(() => {})
  mount(() => TrashToast({ go() {}, route: '' }))()
  confirm = mount(() => TrashLinkConfirm())
  confirm()
})
afterEach(() => { mounted.forEach(unmount => unmount()); mounted = []; vi.restoreAllMocks(); vi.unstubAllGlobals() })

const dialog = () => confirm() as Element | null
const shownToast = () => vi.mocked(toasts.add).mock.calls.at(-1)![0]
const press = (toast: { actionProps?: unknown }) => (toast.actionProps as { onClick: () => void }).onClick()
const answer = async (yes: boolean) => {
  if (yes) { byTestId(dialog(), 'trash-link-yes')!.props.onClick(); await settle() }
  dialog()!.props.onCancel()
  await settle()
}

it('moves a meeting without a live link at once, with no question and the usual toast', async () => {
  links = [link('other'), link('note', 'ended')]
  expect(await moveToTrash('note', '/note/note')).toBe(true)
  expect(trash).toHaveBeenCalledExactlyOnceWith('note')
  expect(dialog()).toBeNull()
  expect(shownToast()).toMatchObject({ type: 'success', title: 'Moved to Trash', timeout: 8000, actionProps: { children: 'Undo' } })
})

it('asks before a live link stops; Cancel leaves the meeting and its link alone', async () => {
  links = [link('note')]
  const moving = moveToTrash('note', '/note/note')
  await settle()
  expect(dialog()!.props).toMatchObject({ role: 'alertdialog', title: 'Stop sharing and move to Trash?',
    description: "Anyone with the link will lose access. Restoring the meeting won't share it again." })
  expect(byTestId(dialog(), 'trash-link-yes')!.props.children).toBe('Move to Trash')
  expect(byTestId(dialog(), 'trash-link-cancel')!.props['data-dialog-cancel']).toBe(true)
  await answer(false)
  expect(await moving).toBe(false)
  expect(trash).not.toHaveBeenCalled()
  expect(toasts.add).not.toHaveBeenCalled()
  expect(dialog()).toBeNull()
})

it('on Move to Trash, stays busy until main has trashed it and the server stopped the link, then says sharing stopped', async () => {
  links = [link('note')]
  let finish!: (value: string) => void
  trash.mockImplementationOnce((id: string) => new Promise(resolve => { finish = value => { links = [{ ...link(id), status: 'ended' }]; resolve(value) } }))
  const moving = moveToTrash('note', '/note/note')
  await settle()
  byTestId(dialog(), 'trash-link-yes')!.props.onClick()
  await settle()
  expect(dialog()!.props).toMatchObject({ busy: true, closing: false })
  expect(toasts.add).not.toHaveBeenCalled()
  finish('trashed'); await settle()
  expect(dialog()!.props).toMatchObject({ busy: false, closing: true })
  expect(shownToast()).toMatchObject({ type: 'success', title: 'Moved to Trash. Sharing stopped.', timeout: 8000, actionProps: { children: 'Undo' } })
  dialog()!.props.onCancel(); await settle()
  expect(await moving).toBe(true)
  // Undo restores the meeting only: nothing asks for the link again
  press(shownToast()); await settle()
  expect(restore).toHaveBeenCalledExactlyOnceWith('note')
  expect(retry).not.toHaveBeenCalled()
})

it('offline: says the link is still live and Try again stops it before it says sharing stopped', async () => {
  links = [link('note')]
  trash.mockResolvedValueOnce('trashed')
  retry.mockImplementationOnce(async () => { throw new Error('offline') })
  const moving = moveToTrash('note')
  await settle(); await answer(true)
  expect(await moving).toBe(true)
  const toast = shownToast()
  expect(toast).toMatchObject({ type: 'warning', title: 'Moved to Trash. The link is still live.', timeout: 0,
    data: { actionTestId: 'trash-link-retry' }, actionProps: { children: 'Try again' } })
  press(toast); await settle()
  expect(retry).toHaveBeenLastCalledWith('note')
  expect(toasts.update).toHaveBeenLastCalledWith('trash-toast', expect.objectContaining({ type: 'warning', title: 'Moved to Trash. The link is still live.', timeout: 0 }))
  press(toast); await settle()
  expect(retry).toHaveBeenCalledTimes(2)
  expect(toasts.update).toHaveBeenLastCalledWith('trash-toast', expect.objectContaining({ type: 'success', title: 'Moved to Trash. Sharing stopped.', timeout: 8000,
    actionProps: expect.objectContaining({ children: 'Undo' }) }))
})

it.each([1, 2])('asks once for a selection with %s shared meetings and counts them in the toast', async shared => {
  links = [link('a'), link('b', shared === 2 ? 'live' : 'ended'), link('c', 'expired')]
  const moving = moveMeetingsToTrash(['a', 'b', 'c'])
  await settle()
  expect(dialog()!.props).toMatchObject({ title: 'Move 3 meetings to Trash?',
    description: shared === 1 ? "1 is shared. Anyone with that link will lose access. Restoring won't share it again."
      : "2 are shared. Anyone with those links will lose access. Restoring won't share them again." })
  await answer(true)
  expect(await moving).toEqual(['a', 'b', 'c'])
  expect(trash.mock.calls.map(call => call[0])).toEqual(['a', 'b', 'c'])
  expect(shownToast().title).toBe(`3\u00a0meetings moved to Trash. Sharing stopped for ${shared}.`)
})

it('says how many links are still live when some stops fail', async () => {
  links = [link('a'), link('b')]
  trash.mockImplementationOnce(async () => 'trashed')
  const moving = moveMeetingsToTrash(['a', 'b'])
  await settle(); await answer(true); await moving
  expect(shownToast()).toMatchObject({ title: '2\u00a0meetings moved to Trash. 1\u00a0link is still live.', timeout: 0, actionProps: { children: 'Try again' } })
})

it('a meeting that could not be trashed keeps its link and is not counted', async () => {
  links = [link('note')]
  trash.mockResolvedValueOnce('recording')
  const moving = moveToTrash('note')
  await settle(); await answer(true)
  expect(await moving).toBe(false)
  expect(shownToast().title).toBe('Stop the recording first, then try again.')
})

it('does not move anything when the link state cannot be read', async () => {
  vi.mocked(window.yogurt.share.list).mockRejectedValueOnce(new Error('unavailable'))
  expect(await moveToTrash('note')).toBe(false)
  expect(trash).not.toHaveBeenCalled()
  expect(shownToast().title).toBe("Yogurt couldn't move this note to the Trash. Try again.")
})

it.each([[true, 'Anyone with the link will lose access.'], [false, '']])('Delete forever adds the link line only for a live link (%s)', async (live, line) => {
  links = live ? [link('note')] : [link('note', 'ended')]
  const draw = mount(() => DeleteNote({ id: 'note', title: 'Planning', onDone() {} }))
  draw(); await settle()
  expect((draw() as Element).props.description).toMatch(new RegExp(`^Its notes, transcript and recording are removed from this (Mac|computer) for good\\.${line && ` ${line}`}$`))
})

it.each([false, true])('appends a partial-move error as a sentence (shared: %s)', async shared => {
  links = shared ? [link('a')] : []
  trash.mockImplementationOnce(async () => { links = []; return 'trashed' }).mockResolvedValueOnce('recording')
  const moving = moveMeetingsToTrash(['a', 'b'])
  if (shared) { await settle(); await answer(true) }
  expect(await moving).toEqual(['a'])
  expect(shownToast()).toMatchObject({
    type: 'error', title: `1\u00a0meeting moved to Trash.${shared ? ' Sharing stopped for 1.' : ''} Stop the recording first, then try again.`,
    timeout: 0, actionProps: { children: 'Undo' },
  })
})

it('changes a successful Trash toast to an error when Undo fails', async () => {
  await moveToTrash('note')
  expect(shownToast().type).toBe('success')
  restore.mockRejectedValueOnce(new Error('offline'))
  press(shownToast()); await settle()
  expect(toasts.update).toHaveBeenLastCalledWith('trash-toast', expect.objectContaining({ type: 'error', timeout: 0 }))
  expect(toasts.close).not.toHaveBeenCalled()
})
