import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Menu } from '@base-ui/react/menu'
import { DirectionProvider } from '@base-ui/react/direction-provider'
import { StartRecording, RecordingButton } from '../src/renderer/src/components/StartRecording'
import { PreparedRecording } from '../src/renderer/src/components/PreparedRecording'
import { MicrophoneSubmenu } from '../src/renderer/src/components/MicMenu'
import { MedicalContext } from '../src/renderer/src/escriba/MedicalTools'
import { useRecordingFromMenu, useSessionStart } from '../src/renderer/src/escriba/SessionStart'
import { recordingChoices } from '../src/renderer/src/agenda'
import { retryToast, toasts } from '../src/renderer/src/components/TrashToast'
import { setLanguage } from '../src/shared/i18n'
import type { AgendaEvent, MicsView, WidgetView } from '../src/shared/types'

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
vi.mock('../src/renderer/src/dates', () => ({ useDay: () => new Date().toDateString() }))
vi.mock('../src/renderer/src/components/TrashToast', () => ({ retryToast: vi.fn(), toasts: { add: vi.fn(), close: vi.fn() } }))
const now = new Date(2026, 10, 13, 12).getTime()
const event = (id: string, start = now - 60_000, end = now + 30 * 60_000): AgendaEvent => ({ id, title: `Planning ${id}`, start, end, url: null, attendees: [{ name: 'Robin Vale', email: null }] })
let medical: { choose: ReturnType<typeof vi.fn> } | null = null
const start = vi.fn()
const day = vi.fn()
const uploaded = vi.fn()
const gone = vi.fn()
let calendarChanged: () => void
let meetingsChanged: () => void
const session = { view: null as WidgetView | null, recording: false }
const widgetChanged = (view: WidgetView | null) => { session.view = view; session.recording = view?.kind === 'recording' }
let cleanups: (() => void)[]
const flush = async () => { await Promise.resolve(); await Promise.resolve() }
const render = (emptyActions?: HTMLElement, folderId?: string, resume?: { busy: boolean; run(): void }, primary?: Partial<Parameters<typeof StartRecording>[0]>) => {
  hooks.state = 0; hooks.ref = 0; hooks.effects = []; hooks.layout = []
  return RecordingButton({ folderId, onUploaded: uploaded, onGone: gone, emptyActions, primaryBusy: resume?.busy, primaryLabel: resume && 'Resume recording', testId: resume ? 'note-resume' : undefined, onPrimary: resume?.run, ...primary }) as ReactElement<Record<string, unknown>> | null
}
const run = (effect: () => (() => void) | void) => { const cleanup = effect(); if (cleanup) cleanups.push(cleanup) }
type Element = ReactElement<Record<string, unknown>>
function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  return isValidElement<Record<string, unknown>>(node) ? [node, ...elements(node.props.children as ReactNode)] : []
}
const find = (tree: ReactNode, id: string) => elements(tree).find(el => el.props['data-testid'] === id)!
const menuRoot = (tree: ReactNode) => elements(tree).find(el => el.type === Menu.Root)!
const label = (tree: ReactNode) => renderToStaticMarkup(find(tree, 'start-recording').props.children as ReactNode)
const click = async (element: Element) => { (element.props.onClick as () => void)(); await flush() }
async function calendar(events: AgendaEvent[]) {
  day.mockResolvedValue({ status: 'granted', events })
  render(); run(hooks.effects[0]); await flush()
  return render()
}
beforeEach(async () => {
  vi.useFakeTimers(); vi.setSystemTime(now); vi.clearAllMocks()
  medical = null
  hooks.values = []; hooks.refs = []; cleanups = []; widgetChanged(null)
  start.mockResolvedValue({ id: 'note' }); day.mockResolvedValue({ status: 'granted', events: [] })
  vi.stubGlobal('document', { getElementById: () => ({ nodeType: 1 }) })
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn(), yogurt: {
    capabilities: { calendar: true },
    widget: { state: async () => null, onState: () => vi.fn() },
    calendar: { day, onChange: (cb: () => void) => { calendarChanged = cb; return vi.fn() } },
    meetings: { start, onChange: (cb: () => void) => { meetingsChanged = cb; return vi.fn() } },
  } })
  render(); await flush()
})
afterEach(() => { cleanups.reverse().forEach(cleanup => cleanup()); setLanguage('en'); vi.useRealTimers(); vi.unstubAllGlobals() })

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
  expect(choose).toHaveBeenCalledExactlyOnceWith('recipient')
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
  const confirmRecording = vi.fn().mockResolvedValue({ id: 'native' })
  const onRecordingRequest = vi.fn(() => vi.fn())
  const nav = { onRecordingRequest, confirmRecording, recordingRequest: async () => ({ token: 7, existing: mode === 'existing' }) }
  Object.assign(window.yogurt, { nav })
  hooks.effects = []
  useRecordingFromMenu()
  run(hooks.effects[0])
  const callback = vi.mocked(window.yogurt.nav.onRecordingRequest).mock.calls[0][0]
  callback()
  await flush(); await flush(); await flush()
  expect(choose).toHaveBeenCalledTimes(mode === 'existing' ? 0 : 1)
  expect(confirmRecording).toHaveBeenCalledExactlyOnceWith(7, mode !== 'cancel')
  expect(start).not.toHaveBeenCalled()
  if (mode === 'live') expect(live).toHaveBeenCalledExactlyOnceWith('native', ['recipient'])
  else expect(live).not.toHaveBeenCalled()
  if (mode === 'end') expect(plan).toHaveBeenCalledExactlyOnceWith('native', 'recipient')
  else expect(plan).not.toHaveBeenCalled()
})

it('mounts Resume into an existing toolbar on its first render, before layout effects measure the swap', () => {
  hooks.values = []; hooks.refs = []
  const tree = render(undefined, undefined, { busy: false, run: vi.fn() })
  expect(find(tree, 'note-resume')).toBeDefined()
  expect(find(tree, 'recording-choices')).toBeDefined()
})

it.each(['home', 'folder', 'workspace', 'resume'])('ends the %s Record menu with the shared microphone picker after a divider', async destination => {
  await calendar([event('live')])
  const tree = render(undefined, destination === 'folder' ? 'reviews' : undefined, destination === 'resume' ? { busy: false, run: vi.fn() } : undefined)
  const popup = elements(tree).find(el => el.type === Menu.Popup)!
  const items = elements(popup.props.children as ReactNode)
  expect(items.at(-1)?.type).toBe(MicrophoneSubmenu)
  expect(items.at(-2)?.type).toBe(Menu.Separator)
  expect(find(tree, 'recording-meeting')).toBeDefined()
  expect(find(tree, 'recording-unattached')).toBeDefined()
  expect(find(tree, 'recording-upload')).toBeDefined()
})

it('saves a microphone picked from the home Record menu through the same audio setting', async () => {
  const tree = await calendar([])
  const picker = elements(tree).find(el => el.type === MicrophoneSubmenu)!
  expect(picker).toBeDefined()
  let choice: string | null = null
  const devices = [{ id: 'studio', name: 'Studio', isDefault: false }]
  const setMic = vi.fn(async (id: string | null) => { choice = id; return true })
  Object.assign(window.yogurt, { audio: { setMic, mics: async () => ({ choice, devices, defaultName: 'Built-in', using: choice ? 'Studio' : 'Built-in' }), onMics: () => vi.fn() } })
  hooks.values = []; hooks.refs = []
  const draw = () => { hooks.state = 0; hooks.ref = 0; hooks.effects = []; return (picker.type as typeof MicrophoneSubmenu)(picker.props) }
  draw(); run(hooks.effects[0]); await flush()
  const group = () => elements(draw()).find(el => el.type === Menu.RadioGroup)!
  ;(group().props.onValueChange as (id: string) => void)('studio')
  await flush()
  expect(setMic).toHaveBeenCalledExactlyOnceWith('studio')
  expect(group().props.value).toBe('studio')
  expect(start).not.toHaveBeenCalled()
})

it('renders the shared control without looking up a page-owned portal', () => {
  hooks.values = []; hooks.refs = []
  const getElementById = vi.fn(() => null)
  vi.stubGlobal('document', { getElementById })
  expect(find(render(), 'start-recording')).toBeDefined()
  expect(getElementById).not.toHaveBeenCalled()
})

it('keeps the microphone choice controlled, reports a rejected change and stops refreshing when the menu closes', async () => {
  const view: MicsView = { choice: 'studio', using: 'Studio', defaultName: 'Built-in', devices: [{ id: 'studio', name: 'Studio', isDefault: false }] }
  const mics = vi.fn().mockResolvedValue(view), setMic = vi.fn().mockResolvedValue(true), off = vi.fn()
  Object.assign(window.yogurt, { audio: { mics, setMic, onMics: () => off } })
  hooks.values = []
  const draw = () => { hooks.state = 0; hooks.ref = 0; hooks.effects = []; return MicrophoneSubmenu() }
  draw()
  const cleanup = hooks.effects[0]()!
  await flush()
  const group = () => elements(draw()).find(el => el.type === Menu.RadioGroup)!
  const choose = (id: string) => (group().props.onValueChange as (id: string) => void)(id)
  expect(group().props.value).toBe('studio')
  mics.mockResolvedValue({ ...view, choice: null, using: 'Built-in' })
  choose('')
  await flush()
  expect(setMic).toHaveBeenLastCalledWith(null)
  expect(group().props.value).toBe('')
  setMic.mockResolvedValue(false)
  choose('studio')
  await flush()
  expect(group().props.value).toBe('')
  expect(retryToast).toHaveBeenCalledWith('microphone-save-error', "Couldn't change the microphone.", 'microphone-save-retry', expect.any(Function))
  cleanup()
  expect(off).toHaveBeenCalledOnce()
  mics.mockClear()
  await vi.advanceTimersByTimeAsync(3000)
  expect(mics).not.toHaveBeenCalled()
})

it.each(['en', 'ar'])('keeps custom parent menus open while entering the microphone submenu and returns on the back arrow (%s)', language => {
  setLanguage(language)
  const close = vi.fn(), focus = vi.fn(), closeSubmenu = vi.fn(), click = vi.fn()
  hooks.values = []; hooks.refs = []; hooks.state = 0; hooks.ref = 0
  const tree = MicrophoneSubmenu({ onClose: close })
  hooks.refs[0].current = { close: closeSubmenu }
  hooks.refs[1].current = { focus }
  const trigger = find(tree, 'recording-mic-choice'), popup = find(tree, 'recording-mic-menu')
  const key = (element: Element, key: string) => {
    const event = { key, preventBaseUIHandler: vi.fn(), preventDefault: vi.fn(), stopPropagation: vi.fn(), currentTarget: { click } }
    ;(element.props.onKeyDown as (e: typeof event) => void)(event)
    return event
  }
  expect(key(trigger, 'ArrowDown').preventBaseUIHandler).toHaveBeenCalledOnce()
  expect(key(trigger, 'ArrowUp').preventBaseUIHandler).toHaveBeenCalledOnce()
  key(trigger, language === 'ar' ? 'ArrowLeft' : 'ArrowRight')
  expect(click).toHaveBeenCalledOnce()
  expect(key(popup, 'ArrowDown').stopPropagation).toHaveBeenCalledOnce()
  for (const handler of ['onPointerDown', 'onMouseDown']) {
    const event = { stopPropagation: vi.fn() }
    ;(popup.props[handler] as (e: typeof event) => void)(event)
    expect(event.stopPropagation).toHaveBeenCalledOnce()
  }
  key(popup, language === 'ar' ? 'ArrowRight' : 'ArrowLeft')
  expect(closeSubmenu).toHaveBeenCalledOnce()
  expect(focus).toHaveBeenCalledOnce()
  expect(close).not.toHaveBeenCalled()
  key(popup, 'Tab')
  expect(close).toHaveBeenCalledOnce()
})

it.each([false, true])('aligns the microphone label with neighboring icon rows (custom parent: %s)', custom => {
  hooks.values = []; hooks.refs = []; hooks.state = 0; hooks.ref = 0
  const trigger = find(MicrophoneSubmenu({ onClose: custom ? vi.fn() : undefined }), 'recording-mic-choice')
  const markup = renderToStaticMarkup(trigger.props.children as ReactNode)
  expect(markup).toMatch(/^<svg[^>]+data-icon="Mic"/)
  expect(markup).toMatch(/aria-hidden="true"/)
  expect(markup.indexOf('data-icon="Mic"')).toBeLessThan(markup.indexOf('No microphone'))
})

it('keeps both split halves joined while pressing either half or leaving the menu open', () => {
  const css = readFileSync(new URL('../src/renderer/src/workspace.css', import.meta.url), 'utf8')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]+)\}/g)]
  const open = rules.filter(([, selector]) => selector.includes('.recording-chevron[data-pressed]'))
  expect(open).toHaveLength(1)
  expect(open[0][2].trim()).toBe('background-color:var(--primary-hover);')
  const press = rules.filter(([, selector, body]) => selector.includes('.workspace-button.primary:active') && /transform:scale|background-image:none/.test(body))
  expect(press).toHaveLength(2)
  for (const [, selector] of press) expect(selector).toContain(':not(:where(.recording-split *))')
  expect(css).toContain('@media (prefers-reduced-motion:reduce) { .workspace-button.primary { transition:none; } .workspace-button.primary:active:not(:disabled):not(:where(.recording-split *)) { transform:none; } }')
})

it('keeps upload and the unattached action available outside the live/15-minute window', async () => {
  for (const events of [[], [event('past', now - 60_000, now)], [event('later', now + 15 * 60_000 + 1)]]) {
    const tree = await calendar(events)
    expect(label(tree)).toContain('Record')
    expect(find(tree, 'recording-choices').type).toBe(Menu.Trigger)
    expect(find(tree, 'recording-upload')).toBeDefined()
    await click(find(tree, 'start-recording'))
    expect(start).toHaveBeenLastCalledWith(null, undefined)
  }
})
it('starts an unattached recording from the empty library even during a calendar event', async () => {
  await calendar([event('live')])
  const tree = render(document.getElementById('empty')!)
  const cta = find(tree, 'empty-start-recording')
  expect(renderToStaticMarkup(cta.props.children as ReactNode)).toContain('Record')
  await click(cta)
  expect(start).toHaveBeenCalledExactlyOnceWith(null, undefined)
})

it('starts a new meeting from an old note even when a live calendar event has a resumable note', async () => {
  await calendar([{ ...event('live'), note: { id: 'existing-note', state: 'stopped' } }])
  const tree = render(undefined, undefined, undefined, { newNote: true })
  expect(label(tree)).toContain('<span class="recording-label-text">Record</span>')
  expect(find(tree, 'start-recording').props.title).toBe('Record')
  expect(find(tree, 'recording-choices').props['aria-label']).toBe('More for “Record”')
  await click(find(tree, 'start-recording'))
  expect(start).toHaveBeenCalledExactlyOnceWith(null, undefined)
  await click(find(tree, 'recording-meeting'))
  expect(start).toHaveBeenLastCalledWith('live', undefined, 'existing-note')
})

it('labels the primary action from the meeting state and names an uploaded note in its tooltip', async () => {
  for (const [events, text, tooltip] of [
    [[], 'Record', 'Record'],
    [[event('live')], 'Take notes · Planning live', 'Take notes · Planning live'],
    [[{ ...event('live'), note: { id: 'note', state: 'stopped' } }], 'Resume recording', 'Resume recording'],
    [[{ ...event('live'), note: { id: 'note', state: 'done', source: 'audio-file' } }], 'Open note', 'Open Planning live'],
  ] satisfies [AgendaEvent[], string, string][]) {
    const tree = await calendar(events)
    expect(label(tree)).toContain(`<span class="recording-label-text">${text}</span>`)
    expect(find(tree, 'start-recording').props.title).toBe(tooltip)
  }
})

it('carries the folder through the toolbar, calendar, unattached and empty-state record actions', async () => {
  await calendar([event('live')])
  const tree = render(document.getElementById('empty')!, 'reviews')
  for (const [action, eventId] of [['start-recording', 'live'], ['recording-meeting', 'live'], ['recording-unattached', null], ['empty-start-recording', null]] as const) {
    await click(find(tree, action))
    expect(start).toHaveBeenLastCalledWith(eventId, 'reviews')
  }
})

it('attaches the one live meeting and preserves its full title while CSS truncates the label', async () => {
  const live = { ...event('live'), title: 'Planning the next release and reviewing every open question '.repeat(4) }
  const tree = await calendar([event('soon', now + 8 * 60_000), live])
  expect(label(tree)).toContain(`Take notes · ${live.title}`)
  expect(find(tree, 'start-recording').props.title).toBe(`Take notes · ${live.title}`)
  expect(find(tree, 'recording-choices').type).toBe(Menu.Trigger)
  await click(find(tree, 'start-recording'))
  expect(start).toHaveBeenCalledExactlyOnceWith(live.id, undefined)
  expect(uploaded).not.toHaveBeenCalled()
  const css = readFileSync(new URL('../src/renderer/src/workspace.css', import.meta.url), 'utf8')
  expect(css).toMatch(/\.recording-label \{[^}]*max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap/)
  expect(css).toMatch(/\.recording-split \{[^}]*max-width:min\(100%,276px\)/)
})
it('keeps Record as an action with multiple live meetings and puts every choice on the chevron', async () => {
  const tree = await calendar([event('soon', now + 8 * 60_000), event('second', now - 30_000), event('first')])
  expect(label(tree)).toContain('Record')
  expect(find(tree, 'start-recording').type).toBe('button')
  await click(find(tree, 'start-recording'))
  expect(start).toHaveBeenCalledExactlyOnceWith(null, undefined)
  expect(find(tree, 'recording-choices').type).toBe(Menu.Trigger)
  start.mockClear()
  ;(menuRoot(tree).props.onOpenChange as (open: boolean) => void)(true)
  expect(menuRoot(render()).props.open).toBe(true)
  expect(start).not.toHaveBeenCalled()
  const items = elements(tree).filter(el => el.type === Menu.Item)
  expect(items.map(item => item.props.label)).toEqual(['Planning first', 'Planning second', 'Planning soon', undefined, undefined])
  expect(renderToStaticMarkup(items[0].props.children as ReactNode)).toContain('Now')
  const soon = renderToStaticMarkup(items[2].props.children as ReactNode)
  expect(soon).toContain('in 8 min'); expect(soon).not.toContain('Robin Vale')
  await click(items[2]); expect(start).toHaveBeenLastCalledWith('soon', undefined)
  expect(menuRoot(render()).props.open).toBe(false)
  await click(find(render(), 'recording-unattached')); expect(start).toHaveBeenLastCalledWith(null, undefined)
})
it('suggests an upcoming meeting but keeps the main action unattached', async () => {
  const tree = await calendar([event('soon', now + 8 * 60_000)])
  expect(label(tree)).toContain('Record')
  expect(find(tree, 'recording-choices').type).toBe(Menu.Trigger)
  await click(find(tree, 'start-recording'))
  expect(start).toHaveBeenCalledExactlyOnceWith(null, undefined)
})
it.each(['stopped', 'done'] as const)('labels a %s note for resume in the title bar and menu without suggesting a new folder', async state => {
  const { choose } = withPrivacy(null)
  const live = { ...event('live'), note: { id: 'existing', state } }
  const tree = await calendar([live])
  expect(label(tree)).toContain('Resume recording')
  expect(find(tree, 'start-recording').props.title).toBe('Resume recording')
  const row = find(tree, 'recording-meeting')
  const html = renderToStaticMarkup(row.props.children as ReactNode)
  expect(html).toContain('Resume notes · Planning live')
  // resume keeps the mic: a counterclockwise arrow reads as undo
  expect(html).not.toContain('data-icon="RotateCcw"')
  expect(html).toContain('<svg')
  expect(html).toContain('Now')
  start.mockResolvedValue({ id: 'existing', resumeRequested: true })
  await click(find(tree, 'start-recording'))
  await click(row)
  expect(start).toHaveBeenCalledTimes(2)
  expect(start).toHaveBeenLastCalledWith(live.id, undefined, 'existing')
  expect(choose).not.toHaveBeenCalled()
  expect(uploaded).not.toHaveBeenCalled()
})
it('keeps the take-notes label and start path for a prepared note', async () => {
  const tree = await calendar([{ ...event('prepared'), note: { id: 'prepared-note', state: 'prepared' } }])
  expect(label(tree)).toContain('Take notes · Planning prepared')
  const html = renderToStaticMarkup(find(tree, 'recording-meeting').props.children as ReactNode)
  expect(html).not.toContain('Resume notes')
  expect(html).not.toContain('data-icon="RotateCcw"')
  expect(html).toContain('<svg')
  await click(find(tree, 'start-recording'))
  expect(start).toHaveBeenCalledExactlyOnceWith('prepared', undefined)
})
it('refreshes the resume label when the linked note changes or is trashed', async () => {
  const live = event('live')
  await calendar([live])
  day.mockResolvedValue({ status: 'granted', events: [{ ...live, note: { id: 'existing', state: 'done' } }] })
  meetingsChanged(); await flush()
  expect(label(render())).toContain('Resume recording')
  day.mockResolvedValue({ status: 'granted', events: [live] })
  meetingsChanged(); await flush()
  expect(label(render())).toContain('Take notes · Planning live')
})
it('changes at the 15-minute, start and end boundaries and never offers a past event', async () => {
  const upcoming = event('boundary', now + 16 * 60_000, now + 17 * 60_000)
  await calendar([upcoming])
  for (const [minutes, expected, arrow] of [[0, 'Record', true], [1, 'Record', true], [16, 'Take notes · Planning boundary', true], [17, 'Record', true]] as const) {
    vi.setSystemTime(now + minutes * 60_000 - 1)
    render(); run(hooks.effects[1]); await vi.advanceTimersByTimeAsync(1)
    const tree = render()
    expect(label(tree)).toContain(expected)
    expect(!!find(tree, 'recording-choices')).toBe(arrow)
  }
  expect(recordingChoices([upcoming], upcoming.end)).toEqual([])
})
it('hides the entire control during recording and closes a previously open menu', async () => {
  const tree = await calendar([event('first'), event('second')])
  ;(menuRoot(tree).props.onOpenChange as (open: boolean) => void)(true)
  widgetChanged({ kind: 'recording' } as WidgetView)
  expect(render()).toBeNull(); run(hooks.effects[2])
  widgetChanged(null)
  expect(menuRoot(render()).props.open).toBe(false)
})
it('refreshes recording event changes without emptying the menu or changing its primary action first', async () => {
  const live = event('live')
  await calendar([live])
  let reply!: (value: unknown) => void
  day.mockImplementationOnce(() => new Promise(resolve => { reply = resolve }))
  meetingsChanged()
  expect(day).toHaveBeenCalledTimes(2)
  expect(find(render(), 'recording-meeting')).toBeDefined()
  expect(label(render())).toContain('Take notes · Planning live')
  reply({ status: 'granted', events: [{ ...live, title: 'Updated meeting' }] }); await flush()
  expect(label(render())).toContain('Take notes · Updated meeting')
})
it('clears revoked calendars immediately and ignores an older in-flight response', async () => {
  await calendar([event('live')])
  let reply!: (value: unknown) => void
  day.mockImplementationOnce(() => new Promise(resolve => { reply = resolve }))
  calendarChanged()
  expect(find(render(), 'recording-meeting')).toBeUndefined()
  day.mockResolvedValue({ status: 'denied', events: [event('private')] })
  calendarChanged(); await flush()
  reply({ status: 'granted', events: [event('stale')] }); await flush()
  expect(find(render(), 'recording-meeting')).toBeUndefined()
})
it('refreshes on focus and polls today without reading the agenda-selected date', async () => {
  await calendar([])
  day.mockClear()
  const focus = vi.mocked(window.addEventListener).mock.calls.find(([name]) => name === 'focus')![1] as () => void
  focus(); await flush()
  expect(day).toHaveBeenCalledExactlyOnceWith(now)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(day).toHaveBeenLastCalledWith(now + 60_000)
})
it('reports a removed event, refreshes choices, and never reports a failed or raced start as new', async () => {
  const tree = await calendar([event('live')])
  start.mockResolvedValueOnce({ error: 'gone' })
  day.mockResolvedValue({ status: 'granted', events: [] })
  await click(find(tree, 'start-recording'))
  expect(toasts.add).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'That meeting is no longer on your calendar.' }))
  expect(gone).toHaveBeenCalledOnce()
  expect(find(render(), 'recording-meeting')).toBeUndefined()
  expect(uploaded).not.toHaveBeenCalled()
  start.mockResolvedValueOnce({ id: 'existing', alreadyRecording: true })
  await click(find(render(), 'start-recording'))
  expect(uploaded).not.toHaveBeenCalled()
  start.mockRejectedValueOnce(new Error('fixture start failure'))
  await click(find(render(), 'start-recording'))
  expect(toasts.add).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Escriba Medical couldn't start the notes. Try again in a moment." }))
  expect(find(render(), 'start-recording').props.disabled).toBe(false)
  expect(gone).toHaveBeenCalledOnce()
})

it('opens an uploaded calendar-linked note without offering to append a recording', async () => {
  const { choose } = withPrivacy(null)
  const tree = await calendar([{ ...event('imported'), note: { id: 'imported', state: 'done', source: 'audio-file' } }])
  expect(label(tree)).toContain('Open note')
  expect(find(tree, 'start-recording').props.title).toBe('Open Planning imported')
  expect(label(tree)).not.toContain('Resume')
  await click(find(tree, 'start-recording'))
  expect(start).toHaveBeenCalledExactlyOnceWith('imported', undefined, 'imported')
  expect(choose).not.toHaveBeenCalled()
})

it('opens the upload flow with the current destination callback without starting a recording', async () => {
  const dispatchEvent = vi.fn()
  const file = { token: 'sample', name: 'Planning.mp3', title: 'Planning', modifiedAt: now, size: 1000 }
  const pick = vi.fn(async () => file)
  Object.assign(window.yogurt, { audioUpload: { pick } })
  Object.assign(document, { dispatchEvent })
  const tree = await calendar([])
  await click(find(tree, 'recording-upload'))
  expect(start).not.toHaveBeenCalled()
  expect(pick).toHaveBeenCalledOnce()
  expect(dispatchEvent).toHaveBeenCalledOnce()
  expect(dispatchEvent.mock.calls[0][0]).toMatchObject({ type: 'audio-upload-open', detail: { file, onCreated: uploaded } })
})

it('resumes the same note from the label while the chevron keeps New recording, Upload and microphone choices', async () => {
  const run = vi.fn()
  const tree = render(undefined, undefined, { busy: false, run })
  expect(find(tree, 'note-resume').type).toBe('button')
  await click(find(tree, 'note-resume'))
  expect(run).toHaveBeenCalledOnce()
  expect(start).not.toHaveBeenCalled()
  expect(find(tree, 'recording-choices').props['aria-label']).toBe('More for “Resume recording”')
  expect(find(tree, 'recording-unattached')).toBeDefined()
  expect(find(tree, 'recording-upload')).toBeDefined()
  expect(elements(tree).some(e => typeof e.type === 'function' && e.type.name === 'MicrophoneSubmenu')).toBe(true)
  const busy = render(undefined, undefined, { busy: true, run })
  expect(find(busy, 'note-resume').props.disabled).toBe(true)
  expect(find(busy, 'recording-choices').props.disabled).toBe(true)
})

it('ticks the actual prepared button to waiting, refreshes on focus, and removes its clock on unmount', () => {
  hooks.values = []
  const onStart = vi.fn()
  const draw = () => {
    hooks.state = 0; hooks.effects = []
    return PreparedRecording({ state: { meetingId: 'note', start: now + 10_000, phase: 'countdown', earlyStart: true }, starting: false, onStart, onCancel() {} })
  }
  draw(); run(hooks.effects[0])
  expect(draw().props.primaryLabel).toBe('Starts in 0:10')
  vi.advanceTimersByTime(1000)
  expect(draw().props.primaryLabel).toBe('Starts in 0:09')
  vi.setSystemTime(now + 12_000)
  const focus = vi.mocked(window.addEventListener).mock.calls.find(([name]) => name === 'focus')![1] as () => void
  focus()
  expect(draw().props.primaryLabel).toBe('Starts with call')
  expect(onStart).not.toHaveBeenCalled()
  cleanups.splice(0).forEach(cleanup => cleanup())
  expect(vi.getTimerCount()).toBe(0)
  expect(window.removeEventListener).toHaveBeenCalledWith('focus', focus)
})

it.each([false, true])('uses the same Record menu for a prepared note, keeping start and cancel handlers (starting=%s)', async starting => {
  const onStart = vi.fn(), onCancel = vi.fn()
  hooks.values = []; hooks.state = 0
  const prepared = PreparedRecording({ state: { meetingId: 'note', start: now + 60_000, phase: 'countdown', earlyStart: true }, starting, onStart, onCancel })
  const props = elements(prepared).find(el => el.type === StartRecording)!.props
  hooks.values = []
  const tree = render(undefined, undefined, undefined, props)
  const button = find(tree, 'note-start')
  expect(button.props.disabled).toBe(starting)
  expect(find(tree, 'recording-choices').props.disabled).toBe(starting)
  expect(find(tree, 'recording-choices').props['aria-label']).toBe(`More for “${starting ? 'Starting…' : 'Starts in 1:00'}”`)
  expect(elements(tree).some(el => el.type === MicrophoneSubmenu)).toBe(true)
  expect(find(tree, 'recording-unattached').props.disabled).toBe(starting)
  expect(find(tree, 'recording-upload').props.disabled).toBe(starting)
  if (!starting) { await click(button); expect(onStart).toHaveBeenCalledOnce() }
  expect(elements(prepared).some(el => el.props['aria-label'] === 'Cancel automatic recording')).toBe(false)
  expect(find(tree, 'auto-cancel').props.disabled).toBe(starting)
  if (!starting) {
    await click(find(tree, 'auto-cancel'))
    expect(onCancel).toHaveBeenCalledOnce()
    expect(menuRoot(render(undefined, undefined, undefined, props)).props.open).toBe(false)
  }
  expect(start).not.toHaveBeenCalled()
})

it.each(['changed', 'failed'] as const)('keeps Start recording as the manual action after %s', async phase => {
  const onStart = vi.fn(), onCancel = vi.fn()
  hooks.values = []; hooks.state = 0
  const prepared = PreparedRecording({ state: { meetingId: 'note', start: now, phase, earlyStart: true }, starting: false, onStart, onCancel })
  expect(prepared.props.primaryLabel).toBe('Start recording')
  hooks.values = []
  const tree = render(undefined, undefined, undefined, prepared.props)
  const button = find(tree, 'note-start')
  expect(button.props['aria-label']).toBe('Start recording')
  expect(renderToStaticMarkup(button.props.children as ReactNode)).toContain('>Start recording</span>')
  await click(button)
  expect(onStart).toHaveBeenCalledOnce()
  expect(onCancel).not.toHaveBeenCalled()
  expect(find(tree, 'auto-cancel')).toBeUndefined()
})

it.each(['en', 'ar', 'he'] as const)('gives the Record menu and microphone submenu the %s navigation direction', locale => {
  setLanguage(locale)
  const tree = render()!
  expect(tree.type).toBe(DirectionProvider)
  expect(tree.props.direction).toBe(locale === 'en' ? 'ltr' : 'rtl')
  expect(menuRoot(tree)).toBeDefined()
  expect(elements(tree).some(el => el.type === MicrophoneSubmenu)).toBe(true)
})
