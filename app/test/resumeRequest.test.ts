import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Ask } from '../src/renderer/src/components/Chat'
import { NoteMenu } from '../src/renderer/src/components/NoteMenu'
import { Note, ManualSummary } from '../src/renderer/src/screens/Note'
import { TranscriptionControl } from '../src/renderer/src/components/Transcription'
import { SpokenMenu } from '../src/renderer/src/components/SpokenMenu'
import { toasts } from '../src/renderer/src/components/TrashToast'
import type { MeetingView, NoteView, SetupState, WidgetView } from '../src/shared/types'

// Run the note's effects and handlers without mounting editors, a browser, or capture.
const hooks = vi.hoisted(() => ({ values: [] as unknown[], refs: [] as { current: unknown }[],
  memos: [] as unknown[], effects: [] as { deps?: unknown[]; run: () => void | (() => void); cleanup?: () => void; pending: boolean }[],
  state: 0, ref: 0, memo: 0, effect: 0 }))
vi.mock('react', async original => {
  const effect = (run: () => void | (() => void), deps?: unknown[]) => {
    const i = hooks.effect++, prev = hooks.effects[i]
    hooks.effects[i] = { run, deps, cleanup: prev?.cleanup, pending: !prev || !deps || deps.some((dep, index) => dep !== prev.deps?.[index]) }
  }
  return { ...await original<typeof import('react')>(), useContext: () => session,
  useState: (initial: unknown) => {
    const i = hooks.state++
    if (!(i in hooks.values)) hooks.values[i] = typeof initial === 'function' ? initial() : initial
    return [hooks.values[i], (next: unknown) => { hooks.values[i] = typeof next === 'function' ? next(hooks.values[i]) : next }]
  },
  useRef: (initial: unknown) => hooks.refs[hooks.ref++] ?? (hooks.refs[hooks.ref - 1] = { current: initial }),
  useMemo: (make: () => unknown) => { const i = hooks.memo++; return hooks.memos[i] ?? (hooks.memos[i] = make()) },
  useLayoutEffect: effect, useEffect: effect,
  }
})
vi.mock('react-dom', async original => ({ ...await original<typeof import('react-dom')>(), createPortal: (node: unknown) => node }))
const motionMode = vi.hoisted(() => ({ reduced: true }))
vi.mock('../src/renderer/src/motion', async original => ({ ...await original<typeof import('../src/renderer/src/motion')>(), useReducedMotion: () => motionMode.reduced }))
let meeting: MeetingView, notes: NoteView
const session = { view: null as WidgetView | null, recording: false, stopped: undefined as { id: string; pointer: boolean } | undefined,
  stop: (id: string, pointer: boolean) => { window.yogurt.meetings.stop(id); session.stopped = { id, pointer }; session.recording = false; return true } }
let meetingChanged: () => void, notesChanged: (notes: NoteView) => void
const setPaused = vi.fn()
const resume = vi.fn(), consumed = vi.fn(), title = vi.fn(), source = vi.fn()
const meetingListeners=new Set<()=>void>()
const transcriptGet = vi.fn(), stopSummary = vi.fn(), stopTranscription = vi.fn()
let segmentChanged: (line: { meetingId: string; text: string }) => void, transcriptChanged: (id: string) => void, setupChanged: (state: SetupState) => void
let requested: (() => void) | undefined
let fixtureNumber = 0
let tree: ReactNode
let toolbarRecorder = true
const unmount = () => { hooks.effects.forEach(effect => effect.cleanup?.()); hooks.values = []; hooks.refs = []; hooks.memos = []; hooks.effects = [] }
async function render() {
  hooks.state = 0; hooks.ref = 0; hooks.memo = 0; hooks.effect = 0
  session.recording = toolbarRecorder && meeting.state === 'recording' && session.stopped?.id !== meeting.id
  session.view = meeting.state === 'recording' ? { kind: 'recording', meetingId: meeting.id, paused: meeting.paused, at: Date.now(), elapsedMs: 10_000 } as WidgetView : null
  tree = Note({ id: meeting.id, onTitleChange: title, onSource: source, onResumeRequested: requested })
  for (const effect of hooks.effects) if (effect.pending) {
    effect.cleanup?.()
    effect.cleanup = effect.run() || undefined
    effect.pending = false
  }
  for (let i = 0; i < 6; i++) await Promise.resolve()
}
function find(node: ReactNode, id: string | typeof NoteMenu | typeof Ask | typeof ManualSummary | typeof TranscriptionControl | typeof SpokenMenu): ReactElement<Record<string, unknown>> | undefined {
  if (Array.isArray(node)) return node.map(child => find(child, id)).find(Boolean)
  if (!isValidElement<Record<string, unknown>>(node)) return
  return node.type === id || typeof node.type === 'function' && node.type.name === id || node.props.className === id || node.props.id === id || node.props['data-testid'] === id || node.props.testId === id ? node : find([node.props.children, node.props.primary] as ReactNode, id)
}
beforeEach(() => {
  motionMode.reduced = true
  toolbarRecorder = true
  vi.clearAllMocks();meetingListeners.clear();meetingChanged=()=>meetingListeners.forEach(cb=>cb())
  meeting = { id: `resume-fixture-${++fixtureNumber}`, title: 'Resume fixture', startedAt: Date.now() - 60_000, endedAt: Date.now(), eventId: null, app: null, attendees: [], state: 'stopped', language: null, titleSource: 'calendar' }
  notes = { meetingId: meeting.id, mine: '', enhanced: null, edited: false, status: 'writing', draft: '', peopleChanged: false }
  requested = undefined; session.stopped = undefined
  vi.stubGlobal('document', { getElementById: () => ({ nodeType: 1 }), dispatchEvent: vi.fn() })
  transcriptGet.mockResolvedValue([])
  resume.mockImplementation(async () => {
    meeting = { ...meeting, state: 'recording', endedAt: null }; session.stopped = undefined; meetingChanged()
    return { id: meeting.id }
  })
  setPaused.mockImplementation(async (_id: string, paused: boolean) => {
    meeting = { ...meeting, paused: paused || undefined }; meetingChanged(); return true
  })
  stopSummary.mockResolvedValue(undefined); stopTranscription.mockResolvedValue(undefined)
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn(), matchMedia: () => ({ matches: true }), yogurt: {
    pageUndo: { setActive: vi.fn(), onCommand: () => vi.fn(), native: vi.fn() },
    meetings: { get: async () => meeting, onChange: (cb: typeof meetingChanged) => { meetingListeners.add(cb); return ()=>meetingListeners.delete(cb) }, resume, setPaused, stop: vi.fn() },
    notes: { stop: stopSummary, setMine: async (_id: string, _text: string, revision: number) => ({ revision, status: 'saved' }), get: async () => notes, onChange: (cb: typeof notesChanged) => { notesChanged = cb; return vi.fn() } },
    transcript: { stop: stopTranscription, get: transcriptGet, onSegment: (cb: typeof segmentChanged) => { segmentChanged = cb; return vi.fn() }, onSpeakers: (cb: typeof transcriptChanged) => { transcriptChanged = cb; return vi.fn() } },
    setup: { state: async () => ({ phase: 'ready', fraction: 1 }), onState: (cb: typeof setupChanged) => { setupChanged = cb; return vi.fn() } },
    audio: { tracks: async()=>[], onDeleted:()=>vi.fn() },
    widget: { state: async () => null, onState: () => vi.fn() },
    preCall: { state: async () => null, onChange: () => vi.fn(), cancel: vi.fn() },
  } })
})
afterEach(() => { unmount(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('confirms only an explicit successful automatic-recording cancellation with the existing toast', async () => {
  meeting.state = 'prepared'; notes.status = 'idle'
  const toast = vi.spyOn(toasts, 'add').mockReturnValue('cancelled')
  let done!: () => void
  vi.mocked(window.yogurt.preCall.cancel).mockImplementation(() => new Promise(resolve => { done = resolve }))
  await render(); await render()
  ;(find(tree, 'PreparedRecording')!.props.onCancel as () => void)()
  expect(toast).not.toHaveBeenCalled()
  done(); await render(); await render()
  expect(toast).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: 'Recording won’t start automatically.' }))
  expect(find(tree, 'PreCallStatus')).toBeUndefined()
})

it.each(['cancelled', 'changed', 'failed'] as const)('does not replay a toast or a details paragraph when opening a %s note', async phase => {
  meeting.state = 'prepared'; notes.status = 'idle'
  const toast = vi.spyOn(toasts, 'add').mockReturnValue('notice')
  window.yogurt.preCall.state = async () => ({ meetingId: meeting.id, start: Date.now(), earlyStart: true, phase })
  await render(); await render()
  expect(toast).not.toHaveBeenCalled()
  expect(find(tree, 'PreCallStatus')).toBeUndefined()
  expect(find(tree, 'PreparedRecording')!.props.state).toMatchObject({ phase })
})

it('reports a rejected cancellation as a failed action without claiming recording was cancelled', async () => {
  meeting.state = 'prepared'; notes.status = 'idle'
  const toast = vi.spyOn(toasts, 'add').mockReturnValue('error')
  vi.mocked(window.yogurt.preCall.cancel).mockRejectedValue(new Error('IPC unavailable'))
  await render(); await render()
  ;(find(tree, 'PreparedRecording')!.props.onCancel as () => void)()
  await render(); await render()
  expect(toast).toHaveBeenCalledExactlyOnceWith({ type: 'error', title: "Yogurt couldn't make that change. Try again." })
})

it('waits for the recording note to be visible before mounting the Ask dialog into it', async () => {
  meeting.state = 'recording'; requested = undefined
  vi.stubGlobal('document', { getElementById: () => ({ nodeType: 1 }), dispatchEvent: vi.fn() })
  await render(); await render()
  const area = {} as HTMLDivElement
  const ref = find(tree, 'note-reading-area')!.props.ref as { current: HTMLDivElement } | ((node: HTMLDivElement) => void)
  if (typeof ref === 'function') ref(area)
  else ref.current = area
  await render()
  expect(find(tree, Ask)!.props.anchor).toBeNull()
  ;(find(tree, 'loading-note-frame')!.props.onReady as () => void)()
  await render()
  expect(find(tree, Ask)!.props.anchor).toBe(area)
})

it('leaves the recorder in Workspace and has no page-local recording controls', async () => {
  meeting.state = 'recording'; notes.status = 'idle'
  await render(); await render()
  expect(find(tree, 'note-wave')).toBeUndefined()
  expect(find(tree, 'note-pause')).toBeUndefined()
  expect(find(tree, 'note-stop')).toBeUndefined()
  expect(find(tree, 'StartRecording')?.props.newNote).toBe(true)
  expect(find(tree, NoteMenu)?.props.recordingActions).toBeUndefined()
})

it.each([null, 'fixture-event'])('keeps prepared-note start in the toolbar and removes the inline mic (event=%s)', async eventId => {
  meeting = { ...meeting, state: 'prepared', eventId, endedAt: null }; notes.status = 'idle'
  const startPrepared = vi.fn(async () => ({ id: meeting.id }))
  Object.assign(window.yogurt.meetings, { startPrepared })
  await render(); await render()
  expect(find(tree, 'MicMenu')).toBeUndefined()
  const prepared = find(tree, 'PreparedRecording')!
  expect(prepared).toBeDefined()
  ;(prepared.props.onStart as () => void)(); await render(); await render()
  expect(startPrepared).toHaveBeenCalledExactlyOnceWith(meeting.id)
  expect(find(tree, 'PreparedRecording')!.props.starting).toBe(false)
  expect(find(tree, 'note-notes-tab')!.props['aria-selected']).toBe(true)
})

it('keeps a trashed prepared note restorable without start or microphone controls', async () => {
  meeting = { ...meeting, state: 'prepared', trashedAt: Date.now() }; notes.status = 'idle'
  await render(); await render()
  expect(find(tree, 'PreparedRecording')).toBeUndefined()
  expect(find(tree, 'StartRecording')?.props.newNote).toBe(true)
  expect(find(tree, 'MicMenu')).toBeUndefined()
  expect(find(tree, 'PreCallStatus')).toBeUndefined()
  expect(find(tree, 'note-restore')).toBeDefined()
})

it.each([false, true])('keeps Resume in the toolbar through Stop, saving and transcription (reduced motion=%s)', async reduced => {
  motionMode.reduced = reduced
  meeting = { ...meeting, state: 'recording', endedAt: null }; notes.status = 'idle'
  await render(); await render()
  expect(find(tree, 'note-resume')).toBeUndefined()
  session.stop(meeting.id, true)
  await render()
  expect(find(tree, 'note-resume')).toBeDefined()
  expect(find(tree, TranscriptionControl)?.props.state).toBe('transcribing')
  for (const state of ['recording', 'stopped'] as const) {
    meeting = { ...meeting, state, endedAt: state === 'stopped' ? Date.now() : null, stopSavePending: true }
    meetingChanged(); await render(); await render(); await render()
    const button = find(tree, 'note-resume')!
    expect(button).toBeDefined()
    expect(button.props.primaryBusy).toBe(true)
    expect(find(tree, 'StartRecording')?.props.primaryBusy).toBe(true)
    expect(find(tree, TranscriptionControl)?.props.state).toBe('transcribing')
    expect(find(tree, TranscriptionControl)?.props.leaving).toBe(false)
    ;(button.props.onPrimary as () => void)(); await render()
    expect(resume).not.toHaveBeenCalled()
  }
  meeting = { ...meeting, stopSavePending: undefined, transcriptionState: 'transcribing' }
  notes = { ...notes, status: 'waiting', step: 'transcribing' }
  meetingChanged(); notesChanged(notes); await render(); await render()
  expect(find(tree, 'note-resume')?.props.primaryBusy).toBe(false)
  expect(find(tree, TranscriptionControl)?.props.state).toBe('transcribing')
})

it.each([false, true])('switches a deep panel immediately and remembers each notes tab (reduced motion=%s)', async reduced => {
  motionMode.reduced = reduced
  window.matchMedia = () => ({ matches: reduced }) as MediaQueryList
  notes = { ...notes, status: 'done', enhanced: 'The summary.', mine: 'My notes.' }
  await render(); await render()
  const click = async (id: string) => {
    ;(find(tree, id)!.props.onClick as (event: { detail: number }) => void)({ detail: 1 })
    await render()
  }
  await click('note-notes-tab')
  const scroll = Object.assign(new EventTarget(), { scrollTop: 0, scrollHeight: 3000, clientHeight: 600 })
  ;(find(tree, 'note-page-scroll')!.props.ref as { current: unknown }).current = scroll
  await click('note-summary-tab'); await click('note-notes-tab')
  scroll.scrollTop = 850
  // A click can arrive before the browser dispatches the pending scroll event.
  await click('note-summary-tab')
  expect(find(tree, 'note-summary-tab')!.props['aria-selected']).toBe(true)
  expect(scroll.scrollTop).toBe(0)
  scroll.scrollTop = 340
  await click('note-notes-tab')
  expect(scroll.scrollTop).toBe(850)
  await click('note-summary-tab')
  expect(scroll.scrollTop).toBe(340)
  unmount()
  await render(); await render()
  ;(find(tree, 'note-page-scroll')!.props.ref as { current: unknown }).current = scroll
  await render()
  await click('note-notes-tab')
  expect(scroll.scrollTop).toBe(850)
})

it.each(['recording', 'paused', 'transcribing', 'summarizing', 'done'] as const)('keeps reading tools on Transcript and keeps the language choice available for the next recording: %s', async phase => {
  const live = phase === 'recording' || phase === 'paused'
  meeting = { ...meeting, state: live ? 'recording' : phase === 'done' ? 'done' : 'stopped', paused: phase === 'paused' || undefined }
  notes = { ...notes, status: live ? 'idle' : phase === 'done' ? 'done' : 'waiting', step: phase === 'transcribing' ? 'transcribing' : undefined, enhanced: phase === 'done' ? 'Summary.' : null }
  window.yogurt.audio.tracks = async () => ['me']
  await render(); await render()
  ;(find(tree, 'note-transcript-toggle')!.props.onClick as (event: { detail: number }) => void)({ detail: 0 })
  await render()
  expect(find(tree, 'note-primary-tools')).toBeDefined()
  expect(find(tree, SpokenMenu)).toBeDefined()
  // language, then search: nothing else sits in the row
  const tools = (find(tree, 'note-primary-tools')!.props.children as ReactNode[]).filter(isValidElement) as ReactElement<{ className?: string }>[]
  expect(tools.map(tool => tool.props.className ?? tool.type)).toEqual([SpokenMenu, 'note-transcript-tools'])
  expect(find(tree, 'Transcript')!.props).not.toHaveProperty('modeSlot')
  ;(find(tree, 'note-notes-tab')!.props.onClick as (event: { detail: number }) => void)({ detail: 0 })
  await render()
  expect(find(tree, 'note-primary-tools')).toBeUndefined()
  expect(find(tree, SpokenMenu)).toBeUndefined()
  if (!live) {
    ;(find(tree, 'note-summary-tab')!.props.onClick as (event: { detail: number }) => void)({ detail: 0 })
    await render()
    expect(find(tree, 'note-primary-tools')).toBeUndefined()
    expect(find(tree, SpokenMenu)).toBeUndefined()
  }
})

it.each(['note-notes-tab', 'note-transcript-toggle', 'note-summary-tab'])('preserves the reading tab when resuming from %s, using Transcript when Summary closes', async tab => {
  notes = { ...notes, status: 'done', mine: 'Keep this decision.' }; requested = undefined
  let finish!: () => void
  resume.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ id: meeting.id }) }))
  await render(); await render()
  ;(find(tree, tab)!.props.onClick as (e: { detail: number }) => void)({ detail: 0 }); await render()
  ;(find(tree, 'note-resume')!.props.onPrimary as () => void)()
  await render()
  meeting = { ...meeting, state: 'recording', endedAt: null }; session.stopped = undefined; meetingChanged()
  await render(); await render()
  const selected = tab === 'note-summary-tab' ? 'note-transcript-toggle' : tab
  expect(find(tree, selected)?.props['aria-selected']).toBe(true)
  finish(); await render(); await render()
  expect(resume).toHaveBeenCalledExactlyOnceWith(meeting.id)
  expect(find(tree, selected)?.props['aria-selected']).toBe(true)
})

it.each([undefined, 2 * 60_000, 30 * 60_000])('moves Resume at the later of Stop plus ten minutes and event end (%s), including after reopening', async eventLength => {
  vi.useFakeTimers()
  const stopped = Date.now()
  meeting.endedAt = stopped
  session.stopped = { id: meeting.id, pointer: true }
  if (eventLength) { meeting.eventId = 'invite'; meeting.eventEndedAt = stopped + eventLength }
  requested = undefined; notes.status = 'done'; notes.edited = true
  await render(); await render()
  vi.advanceTimersByTime(Math.max(10 * 60_000, eventLength ?? 0) - 1); await render()
  expect(find(tree, 'note-resume')?.props.primaryLabel).toBe('Resume recording')
  expect(find(tree, 'StartRecording')?.props.primaryLabel).toBe('Resume recording')
  expect(find(tree, 'StartRecording')?.props.newNote).toBeUndefined()
  expect(find(tree, NoteMenu)?.props.onResume).toBeUndefined()
  vi.advanceTimersByTime(1); await render()
  expect(find(tree, 'note-resume')).toBeUndefined()
  expect(find(tree, 'StartRecording')?.props.newNote).toBe(true)
  expect(find(tree, NoteMenu)?.props.onResume).toBeTypeOf('function')
  unmount(); await render(); await render()
  expect(find(tree, 'note-resume')).toBeUndefined()
  expect(find(tree, 'StartRecording')?.props.newNote).toBe(true)
  ;(find(tree, NoteMenu)!.props.onResume as () => void)(); await render()
  expect(find(tree, 'resume-confirm')).toBeDefined()
  expect(resume).not.toHaveBeenCalled()
})

it('keeps the status beside Share and retains the old-note Resume menu and data protections', async () => {
  meeting.endedAt = null
  await render(); await render()
  expect(find(tree, TranscriptionControl)?.props.summarizing).toBe(true)
  expect(find(tree, 'note-resume')).toBeUndefined()
  expect(find(tree, NoteMenu)?.props.onResume).toBeTypeOf('function')
  expect(find(tree, NoteMenu)?.props.resumeDisabled).toBe(false)
  const saved = meeting
  for (const patch of [{ trashedAt: 1 }, { source: 'audio-file' }, { stopSavePending: true }] as const) {
    meeting = { ...saved, ...patch }; meetingChanged(); await render(); await render()
    expect(find(tree, NoteMenu)?.props.onResume).toBeUndefined()
    expect(find(tree, 'note-resume')).toBeUndefined()
    expect(find(tree, 'StartRecording')?.props.newNote).toBe(true)
  }
})

it.each(['waiting', 'writing'] as const)('resumes once during a %s summary and moves Summary to Transcript', async status => {
  notes.status = status
  await render(); await render()
  ;(find(tree, 'note-summary-tab')!.props.onClick as (e: { detail: number }) => void)({ detail: 0 }); await render()
  requested = () => { consumed(); requested = undefined }
  await render(); await render(); await render()
  expect(consumed).toHaveBeenCalledOnce()
  expect(resume).toHaveBeenCalledExactlyOnceWith(meeting.id)
  expect(find(tree, 'note-transcript-toggle')?.props['aria-selected']).toBe(true)
})

it.each(['mine', 'enhanced'])('resumes the selected %s tab after navigation', async side => {
  session.stopped = { id: meeting.id, pointer: true }
  await render(); await render()
  ;(find(tree, side === 'mine' ? 'note-notes-tab' : 'note-summary-tab')!.props.onClick as (e: { detail: number }) => void)({ detail: 1 })
  await render()
  expect(find(tree, 'note-summary-tab')?.props['aria-selected']).toBe(side === 'enhanced')
  unmount()
  requested = () => { consumed(); requested = undefined }
  await render(); await render(); await render(); await render()
  expect(resume).toHaveBeenCalledExactlyOnceWith(meeting.id)
  expect(find(tree, 'note-transcript-toggle')?.props['aria-selected']).toBe(side === 'enhanced')
  expect(find(tree, 'note-notes-tab')?.props['aria-selected']).toBe(side === 'mine')
})

it('drops a queued transcription resume when navigation unmounts the note', async () => {
  meeting.transcriptionState = 'transcribing'
  await render(); await render()
  ;(find(tree, 'note-resume')!.props.onPrimary as () => void)(); await render(); await render()
  expect(resume).not.toHaveBeenCalled()
  unmount(); meeting.transcriptionState = 'done'
  await render(); await render()
  expect(resume).not.toHaveBeenCalled()
})

it('asks before replacing an edited summary even while it is writing', async () => {
  notes.edited = true
  requested = () => { consumed(); requested = undefined }
  await render(); await render(); await render()
  expect(consumed).toHaveBeenCalledOnce()
  expect(find(tree, 'resume-confirm')).toBeDefined()
  expect(resume).not.toHaveBeenCalled()
  ;(find(tree, 'resume-yes')!.props.onClick as () => void)()
  await render(); await render(); await render()
  expect(resume).toHaveBeenCalledExactlyOnceWith(meeting.id)
})

it.each(['body', 'recorder', 'tabs', 'menu', 'other'])('the Summary handoff after Stop respects focus in %s', async target => {
  vi.useFakeTimers(); motionMode.reduced = false
  meeting.state = 'recording'; notes = { ...notes, status: 'idle' }
  await render(); await render()
  session.stop(meeting.id, true)
  meeting = { ...meeting, state: 'stopped' }; meetingChanged()
  notesChanged({ ...notes, status: 'writing' })
  await render(); await render()
  const focus = vi.fn(), body = {}, active = target === 'body' ? body : { closest: (selector: string) => target === 'recorder' && selector === '#workspace-actions' ? {} : null }
  Object.assign(document, { body, activeElement: active })
  const tabs = find(tree, 'note-primary-tabs')!.props.ref as { current: unknown }
  tabs.current = { contains: () => target === 'tabs' }
  ;(find(tree, 'note-summary-tab')!.props.ref as { current: unknown }).current = { focus }
  vi.advanceTimersByTime(120)
  expect(focus).toHaveBeenCalledTimes(['body', 'recorder', 'tabs'].includes(target) ? 1 : 0)
  tabs.current = null
  await render()
  expect(find(tree, 'note-summary-tab')!.props['aria-selected']).toBe(true)
})

it('after Stop the page moves once, to Summary; Transcribing… then Summarizing… change in place', async () => {
  meeting.state = 'recording'; notes = { ...notes, status: 'idle', mine: '- ship Tuesday' }; requested = undefined
  await render(); await render()
  const html = (id: string | typeof TranscriptionControl) => renderToStaticMarkup(find(tree, id)!)
  const selected = () => ['note-transcript-toggle', 'note-notes-tab', 'note-summary-tab'].find(tab => find(tree, tab)?.props['aria-selected'])
  const tabs: (string | undefined)[] = [selected()]
  const step = async (next?: Partial<NoteView>) => { if (next) notesChanged({ ...notes, ...next }); await render(); await render(); tabs.push(selected()) }
  session.stop(meeting.id, false)
  meeting = { ...meeting, state: 'stopped' }; meetingChanged()
  await step()
  // what main sends at Stop: Summary is picked now, as main does, not later
  await step({ status: 'waiting', step: 'transcribing' })
  expect(selected()).toBe('note-summary-tab')
  // The recorder's header keeps Resume separate from the meeting's processing control beside Share.
  expect(find(tree, 'note-resume')!.props.primaryLabel).toBe('Resume recording')
  expect(find(find(tree, 'note-topbar'), TranscriptionControl)).toBe(find(tree, TranscriptionControl))
  expect(html(TranscriptionControl)).toContain('Transcribing…')
  expect(html(TranscriptionControl)).toContain('summary-stop-square')
  // All three surfaces follow the same step; waiting for speakers does not look like summary generation.
  expect(html('note-summary-tab')).not.toContain('note-tab-working-mark')
  expect(find(tree, 'Enhanced')!.props.presentation).toBe('transcribing')
  expect(find(tree, 'NoteReadingPane')!.props.generating).toBe(false)
  expect(find(tree, 'note-summary-tab')!.props['aria-describedby']).toBe('note-summary-phase')
  expect(find(tree, 'note-summary-phase')!.props.children).toBe('Transcribing…')
  expect(html('note-transcript-toggle')).toContain('note-tab-working-mark')
  expect(find(tree, 'note-transcript-toggle')!.props['aria-describedby']).toBe('note-transcript-phase')
  expect(find(tree, 'note-transcript-phase')!.props).toMatchObject({ hidden: true, children: 'Transcribing…' })
  expect(find(tree, NoteMenu)?.props.generation).toMatchObject({ reason: 'Transcribing…' })
  expect((find(tree, NoteMenu)?.props.transcription as { reason?: string }).reason).toBe('Transcribing…')
  expect(find(tree, NoteMenu)?.props.resumeDisabled).toBe(false)
  // the speakers land on the Transcript tab, unwatched: nothing moves
  transcriptChanged(meeting.id); await step()
  // the summary is queued: the words change in place
  await step({ status: 'waiting' })
  expect(find(tree, TranscriptionControl)?.props.summarizing).toBe(true)
  expect(find(find(tree, 'note-topbar'), TranscriptionControl)).toBe(find(tree, TranscriptionControl))
  expect(html(TranscriptionControl)).toContain('Summarizing…')
  expect(find(tree, 'note-resume')!.props.primaryLabel).toBe('Resume recording')
  expect(html('note-summary-tab')).toContain('note-tab-working-mark')
  expect(find(tree, 'note-summary-phase')!.props.children).toBe('Summarizing…')
  expect(html('note-transcript-toggle')).not.toContain('note-tab-working-mark')
  expect(find(tree, 'note-transcript-toggle')!.props['aria-describedby']).toBeUndefined()
  expect(find(tree, 'note-transcript-phase')).toBeUndefined()
  expect(find(tree, 'Enhanced')!.props.presentation).toBe('waiting')
  expect(find(tree, 'NoteReadingPane')!.props.generating).toBe(true)
  expect(find(tree, NoteMenu)?.props.generation).toMatchObject({ reason: 'Summarizing…' })
  await step({ status: 'writing', draft: '## Plan' })
  await step({ status: 'done', enhanced: '## Plan\n- Ship Tuesday', draft: '' })
  // exactly one tab change after Stop
  expect(tabs.filter((tab, i) => i > 0 && tab !== tabs[i - 1])).toEqual(['note-summary-tab'])
})

it('a tab they pick during Transcribing… is never changed for them', async () => {
  meeting.state = 'recording'; notes = { ...notes, status: 'idle' }; requested = undefined
  await render(); await render()
  session.stop(meeting.id, true)
  meeting = { ...meeting, state: 'stopped' }; meetingChanged(); await render(); await render()
  notesChanged({ ...notes, status: 'waiting', step: 'transcribing' }); await render(); await render()
  ;(find(tree, 'note-transcript-toggle')!.props.onClick as (e: { detail: number }) => void)({ detail: 1 }); await render(); await render()
  for (const next of [{ status: 'waiting' }, { status: 'writing', draft: '## Plan' }, { status: 'done', enhanced: '## Plan', draft: '' }] as const) {
    notesChanged({ ...notes, ...next }); await render(); await render()
    expect(find(tree, 'note-transcript-toggle')!.props['aria-selected']).toBe(true)
  }
})

it('fades an arriving status and keeps its last word inert for 240 ms at completion', async () => {
  motionMode.reduced = false; vi.useFakeTimers()
  meeting.state = 'recording'; notes.status = 'idle'
  await render(); await render()
  session.stop(meeting.id, false)
  meeting = { ...meeting, state: 'stopped' }; meetingChanged()
  notesChanged({ ...notes, status: 'waiting', step: 'transcribing' }); await render(); await render()
  expect(find(tree, TranscriptionControl)?.props.arriving).toBe(true)
  notesChanged({ ...notes, status: 'writing' }); await render(); await render()
  notesChanged({ ...notes, status: 'done' }); await render(); await render()
  const status = find(tree, TranscriptionControl)!
  expect(status.props).toMatchObject({ summarizing: true, leaving: true })
  expect(renderToStaticMarkup(status)).toContain('aria-hidden="true"')
  expect(renderToStaticMarkup(status)).toContain('inert=""')
  vi.advanceTimersByTime(239); await render()
  expect(find(tree, TranscriptionControl)).toBeDefined()
  vi.advanceTimersByTime(1); await render(); await render()
  expect(find(tree, TranscriptionControl)).toBeUndefined()
})

it('stopped from the pill: Summary is picked at Stop as main does, and stays', async () => {
  notes.status = 'idle'; requested = undefined
  await render(); await render()
  notesChanged({ ...notes, status: 'waiting', step: 'transcribing' }); await render(); await render()
  expect(find(tree, 'note-summary-tab')!.props['aria-selected']).toBe(true)
  notesChanged({ ...notes, status: 'waiting' }); await render(); await render()
  expect(find(tree, 'note-summary-tab')!.props['aria-selected']).toBe(true)
})

it('updates generation availability for typed notes, existing summaries, and Trash', async () => {
  notes.status = 'empty'; requested = undefined
  await render(); await render()
  expect(find(tree, NoteMenu)?.props.generation).toBeUndefined()
  ;(find(tree, 'note-notes-tab')!.props.onClick as (e: { detail: number }) => void)({ detail: 0 }); await render()
  ;(find(tree, 'note-mine')!.props.onChange as (md: string) => void)('Keep the release small.'); await render()
  expect(find(tree, NoteMenu)?.props.generation).toMatchObject({ label: 'Generate summary', reason: undefined })
  notesChanged({ ...notes, enhanced: '## Plan', status: 'done' }); await render()
  expect(find(tree, NoteMenu)?.props.generation).toMatchObject({ label: 'Regenerate summary' })
  meeting.trashedAt = 1; meetingChanged(); await render(); await render()
  expect(find(tree, NoteMenu)?.props.generation).toBeUndefined()
})

it('keeps both editors on the page across tabs and drops stale page history when an agent replaces a side', async () => {
  notes = { ...notes, mine: 'Saved notes', enhanced: 'Saved summary', status: 'done' }
  await render(); await render()
  const mine = find(tree, 'note-mine')!
  const { history } = mine.props.pageUndo as import('../src/renderer/src/components/Editor').EditorPageUndo
  expect(find(tree, 'Enhanced')).toBeDefined()
  const run = vi.fn(() => true)
  history.register('mine', { read: () => 'Local typing', focus: vi.fn(), run })
  history.change('mine', 'Saved notes', 'Local typing', 1)
  ;(mine.props.onChange as (md: string) => void)('Local typing'); await render()
  notesChanged({ ...notes, mine: 'Agent text', replaced: { side: 'mine', from: 'Saved notes' } }); await render()
  expect(find(tree, 'note-mine')!.props.markdown).toBe('Local typing')
  expect(history.run('undo')).toBe(false)
  expect(run).not.toHaveBeenCalled()
  ;(find(tree, 'note-summary-tab')!.props.onClick as (e: { detail: number }) => void)({ detail: 0 }); await render()
  expect(find(tree, 'note-mine')!.props.pageUndo).toMatchObject({ history, field: 'mine' })
  expect(find(tree, 'Enhanced')!.props.pageUndo).toMatchObject({ history, field: 'enhanced' })
})

it('keeps a live transcript arrival over an older empty read, and refreshes after hidden lines change', async () => {
  notes.status = 'empty'; requested = undefined
  let resolve!: (lines: []) => void
  transcriptGet.mockImplementationOnce(() => new Promise(r => { resolve = r }))
  await render(); await render()
  segmentChanged({ meetingId: meeting.id, text: 'Release on Tuesday.' })
  resolve([]); await render(); await render()
  expect(find(tree, NoteMenu)?.props.generation).toMatchObject({ label: 'Generate summary' })
  expect(transcriptGet).toHaveBeenCalledWith(meeting.id, { last: 1 })
  transcriptChanged(meeting.id); await render(); await render()
  expect(find(tree, NoteMenu)?.props.generation).toBeUndefined()
})

it('waits for the first notes model but allows generation during an optional upgrade', async () => {
  notes = { ...notes, status: 'done', enhanced: '## Plan' }; requested = undefined
  await render(); await render()
  setupChanged({ phase: 'ready', fraction: 1, notesDownloading: true }); await render()
  expect(find(tree, NoteMenu)?.props.generation).toMatchObject({ reason: 'Waiting for Yogurt AI to download' })
  setupChanged({ phase: 'ready', fraction: 1, notesUpgradeDownloading: true }); await render()
  expect(find(tree, NoteMenu)?.props.generation).toMatchObject({ reason: undefined })
  setupChanged({ phase: 'ready', fraction: 1, notesError: 'Download failed' }); await render()
  expect(find(tree, NoteMenu)?.props.generation).toMatchObject({ reason: 'Waiting for Yogurt AI to download' })
})


it.each(['saved-transcript', 'finishing-transcript', 'summary'])('the %s status uses its existing cancellation path', async phase => {
  notes.status = phase === 'summary' ? 'writing' : 'waiting'
  if (phase === 'finishing-transcript') notes.step = 'transcribing'
  if (phase === 'saved-transcript') meeting.transcriptionState = 'transcribing'
  await render(); await render()
  ;(find(tree, TranscriptionControl)!.props.onStop as () => void)()
  expect(phase === 'saved-transcript' ? stopTranscription : stopSummary).toHaveBeenCalledExactlyOnceWith(meeting.id)
  expect(phase === 'saved-transcript' ? stopSummary : stopTranscription).not.toHaveBeenCalled()
  expect(resume).not.toHaveBeenCalled()
})

it('queues Resume during saved transcription and resumes exactly once when it settles', async () => {
  meeting.transcriptionState = 'transcribing'
  await render(); await render()
  ;(find(tree, 'note-resume')!.props.onPrimary as () => void)(); await render(); await render()
  expect(find(tree, 'note-resume')!.props.primaryBusy).toBe(true)
  expect(find(tree, 'note-resume')!.props.onPrimary).toBeTypeOf('function')
  expect(resume).not.toHaveBeenCalled()
  meeting = { ...meeting, transcriptionState: 'done' }; meetingChanged()
  await render(); await render(); await render()
  expect(resume).toHaveBeenCalledExactlyOnceWith(meeting.id)
})

it.each([
  { label: 'after Stop', transcriptionState: 'transcribing' },
  { label: 'Transcribe again', transcriptionState: 'queued', transcriptionAgain: true },
  { label: 'an imported recording', transcriptionState: 'preparing', source: 'audio-file' },
  { label: 'waiting for the model', transcriptionState: 'waiting-model' },
  { label: 'waiting for another recording', transcriptionState: 'waiting-recording' },
] as const)('describes transcript work during $label without requiring a Summary tab', async ({ label: _label, ...work }) => {
  meeting = { ...meeting, ...work }; notes.status = 'idle'
  await render(); await render()
  const tab = find(tree, 'note-transcript-toggle')!
  expect(find(tab, 'note-tab-working-mark')!.props['aria-hidden']).toBe('true')
  expect(tab.props['aria-describedby']).toBe('note-transcript-phase')
  expect(find(tree, 'note-transcript-phase')!.props).toMatchObject({ hidden: true, children: 'Transcribing…' })
  expect(find(tree, 'note-summary-tab')).toBeUndefined()
})

it.each([undefined, null, 'manual', 'stopped', 'error', 'done'] as const)('has no transcript working mark or description when transcription is %s', async transcriptionState => {
  meeting.transcriptionState = transcriptionState; notes.status = 'idle'
  await render(); await render()
  const tab = find(tree, 'note-transcript-toggle')!
  expect(find(tab, 'note-tab-working-mark')).toBeUndefined()
  expect(tab.props['aria-describedby']).toBeUndefined()
  expect(find(tree, 'note-transcript-phase')).toBeUndefined()
})

it.each(['transcribing', 'queued', 'waiting-model', 'waiting-recording'] as const)('does not mark a live recording as transcript work even when %s', async transcriptionState => {
  meeting = { ...meeting, state: 'recording', transcriptionState }; notes.status = 'idle'
  await render(); await render()
  const tab = find(tree, 'note-transcript-toggle')!
  expect(find(tab, 'note-tab-working-mark')).toBeUndefined()
  expect(tab.props['aria-describedby']).toBeUndefined()
  expect(find(tree, 'note-transcript-phase')).toBeUndefined()
})

it.each(['waiting', 'writing', 'failed', 'empty', 'stopped', 'done'] as const)('the header action for %s offers Resume independently of the processing status', async status => {
  notes.status = status; requested = undefined
  await render(); await render()
  const busy = status === 'waiting' || status === 'writing'
  const button = find(tree, 'note-resume')!
  expect(button.props.primaryBusy).toBe(false)
  expect(button.props.primaryLabel).toBe('Resume recording')
  expect(button.props.primaryTitle).toBe('Resume recording in this note')
  expect(!!find(tree, TranscriptionControl)).toBe(busy)
  const summary = find(tree, 'note-summary-tab')!
  expect(summary.props['aria-label']).toBeUndefined()
  expect(renderToStaticMarkup(summary)).toContain('Summary')
  expect(summary.props['aria-describedby']).toBe(busy ? 'note-summary-phase' : undefined)
  const phase = find(tree, 'note-summary-phase')
  expect(phase?.props.hidden).toBe(busy ? true : undefined)
  expect(phase?.props.children).toBe(busy ? 'Summarizing…' : undefined)
  expect(renderToStaticMarkup(summary).includes('note-tab-working-mark')).toBe(busy)
  ;(button.props.onPrimary as () => void)()
  await render(); await render()
  await render()
  expect(resume).toHaveBeenCalledExactlyOnceWith(meeting.id)
  expect(stopSummary).not.toHaveBeenCalled()
})

it('offers manual generation in Summary and uses the same write path as the menu', async () => {
  requested = undefined
  meeting = { ...meeting, summaryManual: true }
  notes = { ...notes, status: 'idle', mine: 'Keep this decision.' }
  const writeAgain = vi.fn()
  window.yogurt.notes.writeAgain = writeAgain
  await render(); await render()
  expect(find(tree, 'note-summary-tab')).toBeDefined()
  ;(find(tree, 'note-summary-tab')!.props.onClick as (e: { detail: number }) => void)({ detail: 0 })
  await render()
  const empty = find(tree, ManualSummary)!
  expect(empty.props.disabled).toBe(false)
  const props = empty.props as Parameters<typeof ManualSummary>[0]
  const html = renderToStaticMarkup(ManualSummary(props))
  expect(html).toContain('workspace-button primary')
  expect(html).toContain('Generate summary')
  props.onGenerate()
  await render()
  expect(writeAgain).toHaveBeenCalledExactlyOnceWith(meeting.id, undefined)
  meeting = { ...meeting, state: 'recording' }; meetingChanged()
  await render(); await render()
  expect(find(tree, 'note-summary-tab')).toBeUndefined()
})

it('a stopped summary shows an empty state and offers Generate summary', async () => {
  notes = { ...notes, status: 'stopped', enhanced: null, mine: 'Keep this decision.' }; requested = undefined
  const writeAgain = vi.fn()
  window.yogurt.notes.writeAgain = writeAgain
  await render(); await render()
  ;(find(tree, 'note-summary-tab')!.props.onClick as (e: { detail: number }) => void)({ detail: 0 })
  await render()
  const walk = (node: ReactNode): ReactElement<any> | undefined => {
    if (Array.isArray(node)) return node.map(walk).find(Boolean)
    if (!isValidElement<{ presentation?: string; children?: ReactNode }>(node)) return
    return node.props.presentation === 'stopped' ? node : walk(node.props.children)
  }
  const enhanced = walk(tree)!
  const stopped = (enhanced.type as (props: typeof enhanced.props) => ReactNode)(enhanced.props)
  const html = renderToStaticMarkup(stopped)
  expect(find(stopped, 'note-enhanced-stopped')?.props.className).toBe('note-empty empty-state')
  expect(html).toContain('empty-state-content')
  expect(html).toContain('empty-tile')
  expect(html).toMatch(/<svg width="28" height="28"[^>]*aria-hidden="true" data-icon="FileText"/)
  expect(html).toContain('No summary yet.')
  expect(html).toContain('Generate summary')
  expect(html).not.toMatch(/Summary stopped\.|role="status"|aria-busy="true"|disabled=""/)
  const button = find(stopped, 'summary-generate workspace-button')!
  expect(button.props.type).toBe('button')
  ;(button.props.onClick as () => void)()
  await render()
  expect(writeAgain).toHaveBeenCalledExactlyOnceWith(meeting.id, undefined)
})


it.each([false, true])('the note overflow offers recording controls only without a visible toolbar recorder (paused=%s)', async paused => {
  meeting.state = 'recording'; meeting.paused = paused || undefined; requested = undefined; notes.status = 'idle'
  await render(); await render()
  expect(find(tree, NoteMenu)!.props.recordingActions).toBeUndefined()
  toolbarRecorder = false
  await render()
  const actions = find(tree, NoteMenu)!.props.recordingActions as { paused: boolean; pause: () => void; stop: (pointer: boolean) => void }
  expect(actions.paused).toBe(paused)
  actions.pause(); await render(); await render()
  expect(setPaused).toHaveBeenCalledExactlyOnceWith(meeting.id, !paused)
  expect((find(tree, NoteMenu)!.props.recordingActions as { paused: boolean }).paused).toBe(!paused)
  expect(resume).not.toHaveBeenCalled()
  actions.stop(false); await render()
  expect(window.yogurt.meetings.stop).toHaveBeenCalledExactlyOnceWith(meeting.id)
  expect(find(tree, TranscriptionControl)).toBeDefined()
  expect(find(tree, 'note-resume')).toBeDefined()
  expect(find(tree, NoteMenu)!.props.recordingActions).toBeUndefined()
})
it('a stopped note keeps active-session controls out of its overflow', async () => {
  requested = undefined; notes.status = 'done'
  await render(); await render()
  expect(find(tree, NoteMenu)!.props.recordingActions).toBeUndefined()
})

it.each([
  [{ notesDownloading: true, notesFraction: .4 }, 'model-download', 'Waiting for Yogurt AI to download'],
  [{ notesError: 'Offline' }, 'model-error', 'AI download stopped'],
  [{}, 'model-wait', 'Preparing…'],
] as const)('keeps summary status consistent while the model is unavailable (%j)', async (setup, activity, label) => {
  notes = { ...notes, status: 'waiting', step: 'loading', enhanced: 'Previous version' }
  await render(); await render()
  setupChanged({ phase: 'ready', fraction: 1, ...setup } as SetupState)
  await render(); await render()
  expect(find(tree, TranscriptionControl)).toBeUndefined()
  // Downloads and failures already have the shared NotesSetup title-bar status.
  expect(find(tree, 'note-summary-model-status')?.props.children).toBe(activity === 'model-wait' ? label : undefined)
  expect(find(tree, 'note-summary-phase')!.props.children).toBe(label)
  expect(find(tree, 'Enhanced')!.props).toMatchObject({ activity, setup: { ...setup }, presentation: 'rewriting' })
  expect(find(tree, 'ShareMenu')!.props.summaryLabel).toBe(label)
  expect(find(tree, NoteMenu)!.props.generation).toMatchObject({ reason: label })
})

it('shows active transcription ahead of stale model-wait state on every summary surface', async () => {
  meeting = { ...meeting, transcriptionState: 'transcribing' }
  notes = { ...notes, status: 'waiting', step: 'loading' }
  await render(); await render()
  setupChanged({ phase: 'ready', fraction: 1, notesError: 'Offline' })
  await render(); await render()
  expect(find(tree, 'note-summary-model-status')).toBeUndefined()
  expect(find(tree, TranscriptionControl)!.props).toMatchObject({ state: 'transcribing', summarizing: false })
  expect(find(tree, 'Enhanced')!.props).toMatchObject({ activity: 'transcribing', presentation: 'transcribing' })
  expect(find(tree, 'ShareMenu')!.props.summaryLabel).toBe('Transcribing…')
})
