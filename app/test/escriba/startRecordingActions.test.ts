import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { RecordingButton } from '../../src/renderer/src/components/StartRecording'
import { MedicalContext } from '../../src/renderer/src/escriba/MedicalTools'
import { useRecordingFromMenu, useSessionStart } from '../../src/renderer/src/escriba/SessionStart'
import { toasts } from '../../src/renderer/src/components/TrashToast'
import type { AgendaEvent } from '../../src/shared/types'

// Exercise the component's handlers and subscriptions without a browser or Electron.
const hooks = vi.hoisted(() => ({ values: [] as unknown[], refs: [] as { current: unknown }[], state: 0, ref: 0,
  effects: [] as (() => (() => void) | void)[], layout: [] as (() => (() => void) | void)[] }))
vi.mock('react', async original => ({ ...await original<typeof import('react')>(),
  useContext: (context: unknown) => context === MedicalContext ? medical : session,
  useState: (initial: unknown) => {
    const index = hooks.state++
    if (!(index in hooks.values)) hooks.values[index] = typeof initial === 'function' ? initial() : initial
    return [hooks.values[index], (value: unknown) => { hooks.values[index] = typeof value === 'function' ? value(hooks.values[index]) : value }]
  },
  useRef: (initial: unknown) => hooks.refs[hooks.ref++] ?? (hooks.refs[hooks.ref - 1] = { current: initial }),
  useCallback: (callback: unknown) => callback,
  useEffectEvent: (callback: unknown) => callback,
  useEffect: (effect: () => void) => hooks.effects.push(effect),
  useLayoutEffect: (effect: () => void) => hooks.layout.push(effect),
}))
vi.mock('react-dom', () => ({ createPortal: (children: unknown) => children }))
vi.mock('../../src/renderer/src/dates', () => ({ useDay: () => new Date().toDateString() }))
vi.mock('../../src/renderer/src/components/TrashToast', () => ({ retryToast: vi.fn(), toasts: { add: vi.fn(), close: vi.fn() } }))
const now = new Date(2026, 10, 13, 12).getTime()
const event = (id: string, start = now - 60_000, end = now + 30 * 60_000): AgendaEvent => ({ id, title: `Planning ${id}`, start, end, url: null, attendees: [{ name: 'Robin Vale', email: null }] })
let medical: { choose: ReturnType<typeof vi.fn> } | null = null
const start = vi.fn()
const day = vi.fn()
const session = { view: null, recording: false }
let cleanups: (() => void)[]
const flush = async () => { await Promise.resolve(); await Promise.resolve() }
const render = (emptyActions?: HTMLElement, folderId?: string) => {
  hooks.state = 0; hooks.ref = 0; hooks.effects = []; hooks.layout = []
  return RecordingButton({ folderId, onUploaded: vi.fn(), onGone: vi.fn(), emptyActions })
}
const run = (effect: () => (() => void) | void) => { const cleanup = effect(); if (cleanup) cleanups.push(cleanup) }
type Element = ReactElement<Record<string, unknown>>
function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  return isValidElement<Record<string, unknown>>(node) ? [node, ...elements(node.props.children as ReactNode)] : []
}
const find = (tree: ReactNode, id: string) => elements(tree).find(el => el.props['data-testid'] === id)!
const click = async (element: Element) => { (element.props.onClick as () => void)(); await flush() }
async function calendar(events: AgendaEvent[]) {
  day.mockResolvedValue({ status: 'granted', events })
  render(); run(hooks.effects[0]); await flush()
  return render()
}
beforeEach(async () => {
  vi.useFakeTimers(); vi.setSystemTime(now); vi.clearAllMocks()
  medical = null
  hooks.values = []; hooks.refs = []; cleanups = []
  start.mockResolvedValue({ id: 'note' }); day.mockResolvedValue({ status: 'granted', events: [] })
  vi.stubGlobal('document', { getElementById: () => ({ nodeType: 1 }) })
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn(), yogurt: {
    capabilities: { calendar: true },
    widget: { state: async () => null, onState: () => vi.fn() },
    calendar: { day, onChange: () => vi.fn() },
    meetings: { start, onChange: () => vi.fn() },
  } })
  render(); await flush()
})
afterEach(() => { cleanups.reverse().forEach(cleanup => cleanup()); vi.useRealTimers(); vi.unstubAllGlobals() })

function withPrivacy(answer: unknown) {
  medical = { choose: vi.fn().mockResolvedValue(answer) }
  const live = vi.fn(), plan = vi.fn(), dispatchEvent = vi.fn()
  Object.assign(window, { escriba: { session: { live, plan } }, dispatchEvent })
  return { choose: medical.choose, live, plan, dispatchEvent }
}

it.each(['start-recording', 'recording-meeting', 'recording-unattached', 'empty-start-recording'])('Medical cancels %s before capture or sharing', async action => {
  const { choose, live, plan } = withPrivacy(undefined)
  await calendar([event('live')])
  await click(find(render(document.getElementById('empty')!, 'folder'), action))
  expect(choose).toHaveBeenCalledOnce()
  expect(start).not.toHaveBeenCalled()
  expect(live).not.toHaveBeenCalled()
  expect(plan).not.toHaveBeenCalled()
  expect(find(render(), 'start-recording').props.disabled).toBe(false)
})

it.each(['private', 'live', 'end'])('Medical preserves the selected folder and %s choice from the recording menu', async when => {
  const { choose, live, plan, dispatchEvent } = withPrivacy(when === 'private' ? null : { when, recipients: ['recipient'] })
  await calendar([event('current')])
  await click(find(render(undefined, 'folder'), 'recording-meeting'))
  await flush()
  expect(choose).toHaveBeenCalledOnce()
  expect(start).toHaveBeenCalledExactlyOnceWith('current', 'folder')
  expect(choose.mock.invocationCallOrder[0]).toBeLessThan(start.mock.invocationCallOrder[0])
  if (when === 'live') expect(live).toHaveBeenCalledExactlyOnceWith('note', ['recipient'])
  else expect(live).not.toHaveBeenCalled()
  if (when === 'end') expect(plan).toHaveBeenCalledExactlyOnceWith('note', 'recipient')
  else expect(plan).not.toHaveBeenCalled()
  expect(dispatchEvent).toHaveBeenCalledTimes(when === 'private' ? 0 : 1)
})

it.each([{ id: 'other', alreadyRecording: true }, { id: 'saved', resumeRequested: true }, { error: 'gone' }])('Medical never shares a previous or failed session from the main control (%#)', async result => {
  const { live, plan } = withPrivacy({ when: 'live', recipients: ['recipient'] })
  start.mockResolvedValueOnce(result)
  await click(find(render(), 'start-recording'))
  await flush()
  expect(start).toHaveBeenCalledOnce()
  expect(live).not.toHaveBeenCalled()
  expect(plan).not.toHaveBeenCalled()
  expect(toasts.add).toHaveBeenCalledOnce()
})

it('Medical retains the chosen contact and never sends a prepared session under a different ID', async () => {
  const { choose, live, plan } = withPrivacy({ when: 'end', recipients: ['recipient'] })
  const startPrepared = vi.fn().mockResolvedValue({ id: 'different' })
  Object.assign(window.yogurt.meetings, { startPrepared })
  await useSessionStart()(null, undefined, 'recipient', 'prepared')
  expect(choose).toHaveBeenCalledExactlyOnceWith('prepared', 'recipient')
  expect(startPrepared).toHaveBeenCalledExactlyOnceWith('prepared')
  expect(live).not.toHaveBeenCalled()
  expect(plan).not.toHaveBeenCalled()
})

it('Medical reports a live sharing failure without restarting the recording or scheduling a different share', async () => {
  const { live, plan } = withPrivacy({ when: 'live', recipients: ['recipient'] })
  live.mockRejectedValueOnce(new Error('synthetic failure'))
  await click(find(render(), 'start-recording'))
  await flush()
  expect(start).toHaveBeenCalledOnce()
  expect(plan).not.toHaveBeenCalled()
  expect(toasts.add).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringContaining('No se pudo confirmar el envío') }))
})

it.each(['cancel', 'private', 'live', 'end', 'existing'])('the native menu and a just-mounted workspace handle one Medical %s request', async mode => {
  const { choose, plan, live } = withPrivacy(mode === 'cancel' ? undefined : mode === 'private' ? null : { when: mode, recipients: ['recipient'] })
  const confirm = vi.fn().mockResolvedValue({ id: 'native' }), onRequest = vi.fn((_: () => void) => vi.fn())
  Object.assign(window.escriba, { recordingMenu: { onRequest, confirm, request: async () => ({ token: 7, existing: mode === 'existing' }) } })
  hooks.effects = []
  useRecordingFromMenu()
  run(hooks.effects[0])
  onRequest.mock.calls[0][0]()
  await flush(); await flush(); await flush()
  expect(choose).toHaveBeenCalledTimes(mode === 'existing' ? 0 : 1)
  expect(confirm).toHaveBeenCalledExactlyOnceWith(7, mode !== 'cancel')
  expect(start).not.toHaveBeenCalled()
  if (mode === 'live') expect(live).toHaveBeenCalledExactlyOnceWith('native', ['recipient'])
  else expect(live).not.toHaveBeenCalled()
  if (mode === 'end') expect(plan).toHaveBeenCalledExactlyOnceWith('native', 'recipient')
  else expect(plan).not.toHaveBeenCalled()
})
