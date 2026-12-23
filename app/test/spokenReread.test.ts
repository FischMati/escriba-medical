import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { SpokenPicker, useSpoken } from '../src/renderer/src/components/SpokenMenu'
import { SpokenSetting } from '../src/renderer/src/components/SpokenSetting'
import { Modal } from '../src/renderer/src/components/Modal'
import { toasts } from '../src/renderer/src/components/TrashToast'
import type { Spoken } from '../src/shared/spoken'

const hooks = vi.hoisted(() => ({ values: [] as unknown[], refs: [] as { current: unknown }[], state: 0, ref: 0 }))
vi.mock('react', async original => ({ ...await original<typeof import('react')>(),
  useState: (initial: unknown) => {
    const i = hooks.state++
    if (!(i in hooks.values)) hooks.values[i] = typeof initial === 'function' ? initial() : initial
    return [hooks.values[i], (next: unknown) => { hooks.values[i] = typeof next === 'function' ? next(hooks.values[i]) : next }]
  },
  useRef: (initial: unknown) => hooks.refs[hooks.ref++] ?? (hooks.refs[hooks.ref - 1] = { current: initial }),
  useEffect: vi.fn(), useCallback: (fn: unknown) => fn, useMemo: (fn: () => unknown) => fn(),
}))
vi.mock('../src/renderer/src/motion', () => ({ usePopoverPresence: (value: unknown) => ({ value, props: {} }) }))
const canReread = vi.fn(), transcribe = vi.fn(), pick = vi.fn(), focus = vi.fn()
let spoken: Spoken
function find(node: ReactNode, id: unknown): ReactElement<Record<string, any>> | undefined {
  if (Array.isArray(node)) return node.map(n => find(n, id)).find(Boolean)
  if (!isValidElement<Record<string, any>>(node)) return
  return node.type === id || node.props['data-testid'] === id ? node : find(node.props.children, id)
}
function draw({ recording = false, settings = false, inMeeting = true } = {}) {
  hooks.state = 0; hooks.ref = 0
  const tree = SpokenPicker({ state: [spoken, pick], settings, ...(inMeeting ? { meeting: { id: 'note', recording, transcribe } } : {}) })
  if (!settings) find(tree, 'spoken-chip')!.props.ref.current = { focus }
  return tree
}
async function choose(code: Spoken, options = {}) {
  hooks.values[0] = 'keyboard'; hooks.values[1] = code !== 'en'
  const tree = draw(options)
  const walk = (node: ReactNode): ReactElement<Record<string, any>> | undefined => {
    if (Array.isArray(node)) return node.map(walk).find(Boolean)
    if (!isValidElement<Record<string, any>>(node)) return
    return node.props['data-code'] === code ? node : walk(node.props.children)
  }
  const setting = find(tree, 'settings-spoken')
  if (setting) await setting.props.onValueChange(code)
  else await (code === 'en' ? find(tree, 'spoken-en') : walk(tree))!.props.onClick()
  return draw(options)
}
beforeEach(() => {
  vi.resetAllMocks(); hooks.values = []; hooks.refs = []; spoken = 'en'
  canReread.mockResolvedValue(true); transcribe.mockResolvedValue(true)
  pick.mockImplementation(async (value: Spoken) => { spoken = value; return true })
  vi.stubGlobal('window', { yogurt: { transcript: { canReread }, settings: { setSpoken: vi.fn().mockResolvedValue(undefined) } } })
})
afterEach(() => vi.unstubAllGlobals())

it.each([false, true])('asks after a real language change with readable audio and words (recording: %s)', async recording => {
  const tree = await choose('ja', { recording })
  expect(pick).toHaveBeenCalledExactlyOnceWith('ja')
  expect(canReread).toHaveBeenCalledExactlyOnceWith('note')
  const dialog = find(tree, Modal)!
  expect(dialog.props.title).toBe('Transcribe again in Japanese?')
  expect(dialog.props.description).toContain(recording ? 'after you stop' : 'listen to this recording again')
  expect(find(tree, 'spoken-confirm-yes')!.props).toMatchObject({ 'data-dialog-focus': true })
  expect(focus).toHaveBeenLastCalledWith({ preventScroll: true })
  expect(transcribe).not.toHaveBeenCalled()
})
it.each([['en', 'multi'], ['multi', 'en']] as const)('asks when changing from %s to %s', async (from, to) => {
  spoken = from
  expect(find(await choose(to), Modal)).toBeDefined()
})
it('does not ask for an unchanged pick or write the setting again', async () => {
  expect(find(await choose('en'), Modal)).toBeUndefined()
  expect(pick).not.toHaveBeenCalled(); expect(canReread).not.toHaveBeenCalled()
})
it.each(['no audio or transcript', 'availability failed'])('keeps the new setting without asking when %s', async why => {
  if (why === 'availability failed') canReread.mockRejectedValueOnce(new Error('Unavailable'))
  else canReread.mockResolvedValue(false)
  expect(find(await choose('ja'), Modal)).toBeUndefined()
  expect(spoken).toBe('ja'); expect(transcribe).not.toHaveBeenCalled()
})
it('does not ask from the shared Settings/Dictation picker', async () => {
  expect(find(await choose('ja', { settings: true, inMeeting: false }), Modal)).toBeUndefined()
  expect(canReread).not.toHaveBeenCalled(); expect(spoken).toBe('ja')
  hooks.state = 0; hooks.ref = 0
  const setting = SpokenSetting({ icon: false, description: 'Dictation' })
  expect(find(setting, SpokenPicker)!.props.meeting).toBeUndefined()
})
it('Not now leaves the transcript alone and keeps the new language', async () => {
  const tree = await choose('ja')
  find(tree, Modal)!.props.onCancel()
  expect(find(draw(), Modal)).toBeUndefined()
  expect(spoken).toBe('ja'); expect(pick).toHaveBeenCalledOnce(); expect(transcribe).not.toHaveBeenCalled()
})
it('Yes passes the confirmed language to the existing transcription action', async () => {
  const tree = await choose('ja')
  await find(tree, 'spoken-confirm-yes')!.props.onClick()
  await Promise.resolve()
  expect(transcribe).toHaveBeenCalledExactlyOnceWith('ja')
  expect(find(draw(), Modal)!.props.closing).toBe(true)
})
it('keeps the dialog open if transcription cannot start', async () => {
  transcribe.mockResolvedValue(false)
  const tree = await choose('ja')
  await find(tree, 'spoken-confirm-yes')!.props.onClick(); await Promise.resolve()
  expect(find(draw(), Modal)!.props).toMatchObject({ busy: false, closing: false })
})
it('never asks after the language setting fails to save', async () => {
  pick.mockResolvedValue(false)
  expect(find(await choose('ja'), Modal)).toBeUndefined()
  expect(canReread).not.toHaveBeenCalled()
  hooks.state = 0; hooks.ref = 0; hooks.values = ['en']
  const toast = vi.spyOn(toasts, 'add').mockReturnValue('error')
  vi.mocked(window.yogurt.settings.setSpoken).mockRejectedValue(new Error('Disk full'))
  const [, save] = useSpoken()
  expect(await save('ja')).toBe(false)
  expect(hooks.values[0]).toBe('en')
  expect(toast).toHaveBeenCalledOnce()
  toast.mockRestore()
})

it('ignores a late availability answer for a superseded language choice', async () => {
  let resolve!: (available: boolean) => void
  canReread.mockImplementationOnce(() => new Promise<boolean>(done => { resolve = done }))
  const first = choose('ja')
  await Promise.resolve()
  await choose('multi')
  resolve(true); await first
  expect(find(draw(), Modal)!.props.title).toBe('Transcribe again with Auto?')
})
