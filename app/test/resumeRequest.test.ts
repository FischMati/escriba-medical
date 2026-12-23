import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { RecorderContext } from '../src/renderer/src/recorder'
import { MedicalContext } from '../src/renderer/src/escriba/MedicalTools'
import { RecordingReturn } from '../src/renderer/src/components/RecordingReturn'
import { Ask } from '../src/renderer/src/components/Chat'
import { NoteMenu } from '../src/renderer/src/components/NoteMenu'
import { Note, ManualSummary } from '../src/renderer/src/screens/Note'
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
  return { ...await original<typeof import('react')>(), useContext: (context: unknown) => {
    if (context === MedicalContext) return medical
    return context === RecorderContext ? session : null
  },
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
vi.mock('../src/renderer/src/motion', async original => ({ ...await original<typeof import('../src/renderer/src/motion')>(), useReducedMotion: () => true }))
let meeting: MeetingView, notes: NoteView, medical: object | null
const session = { view: null as WidgetView | null, recording: false, stopped: undefined as { id: string; pointer: boolean } | undefined,
  stop: (id: string, pointer: boolean) => { window.yogurt.meetings.stop(id); session.stopped = { id, pointer }; session.recording = false; return true } }
let meetingChanged: () => void, notesChanged: (notes: NoteView) => void
const setPaused = vi.fn()
const resume = vi.fn(), consumed = vi.fn(), title = vi.fn(), source = vi.fn()
const meetingListeners=new Set<()=>void>()
const transcriptGet = vi.fn(), stopSummary = vi.fn()
let segmentChanged: (line: { meetingId: string; text: string }) => void, transcriptChanged: (id: string) => void, setupChanged: (state: SetupState) => void
let requested: (() => void) | undefined
let fixtureNumber = 0
let tree: ReactNode
const unmount = () => { hooks.effects.forEach(effect => effect.cleanup?.()); hooks.values = []; hooks.refs = []; hooks.memos = []; hooks.effects = [] }
async function render() {
  hooks.state = 0; hooks.ref = 0; hooks.memo = 0; hooks.effect = 0
  session.recording = meeting.state === 'recording' && session.stopped?.id !== meeting.id
  session.view = meeting.state === 'recording' ? { kind: 'recording', meetingId: meeting.id, paused: meeting.paused, at: Date.now(), elapsedMs: 10_000 } as WidgetView : null
  tree = Note({ id: meeting.id, onTitleChange: title, onSource: source, onResumeRequested: requested })
  if (session.view && session.recording) tree = [tree, RecordingReturn({ view: session.view, here: true, go: vi.fn(), stop: session.stop })]
  for (const effect of hooks.effects) if (effect.pending) {
    effect.cleanup?.()
    effect.cleanup = effect.run() || undefined
    effect.pending = false
  }
  for (let i = 0; i < 6; i++) await Promise.resolve()
}
function find(node: ReactNode, id: string | typeof NoteMenu | typeof Ask | typeof ManualSummary): ReactElement<Record<string, unknown>> | undefined {
  if (Array.isArray(node)) return node.map(child => find(child, id)).find(Boolean)
  if (!isValidElement<Record<string, unknown>>(node)) return
  return node.type === id || node.props.className === id || node.props.id === id || node.props['data-testid'] === id || node.props.testId === id ? node : find(node.props.children as ReactNode, id)
}
beforeEach(() => {
  session.stopped = undefined; medical = null
  vi.stubGlobal('document', { getElementById: () => ({ nodeType: 1 }), dispatchEvent: vi.fn() })
  vi.clearAllMocks();meetingListeners.clear();meetingChanged=()=>meetingListeners.forEach(cb=>cb())
  meeting = { id: `resume-fixture-${++fixtureNumber}`, title: 'Resume fixture', startedAt: Date.now() - 60_000, endedAt: Date.now(), eventId: null, app: null, attendees: [], state: 'stopped', language: null, titleSource: 'calendar' }
  notes = { meetingId: meeting.id, mine: '', enhanced: null, edited: false, status: 'writing', draft: '', peopleChanged: false }
  requested = () => { consumed(); requested = undefined }
  transcriptGet.mockResolvedValue([])
  resume.mockImplementation(async () => {
    meeting = { ...meeting, state: 'recording', endedAt: null }; meetingChanged()
    return { id: meeting.id }
  })
  setPaused.mockImplementation(async (_id: string, paused: boolean) => {
    meeting = { ...meeting, paused: paused || undefined }; meetingChanged(); return true
  })
  stopSummary.mockResolvedValue(undefined)
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn(), matchMedia: () => ({ matches: true }), yogurt: {
    meetings: { get: async () => meeting, onChange: (cb: typeof meetingChanged) => { meetingListeners.add(cb); return ()=>meetingListeners.delete(cb) }, resume, setPaused, stop: vi.fn() },
    notes: { stop: stopSummary, setMine: async (_id: string, _text: string, revision: number) => ({ revision, status: 'saved' }), get: async () => notes, onChange: (cb: typeof notesChanged) => { notesChanged = cb; return vi.fn() } },
    transcript: { get: transcriptGet, onSegment: (cb: typeof segmentChanged) => { segmentChanged = cb; return vi.fn() }, onSpeakers: (cb: typeof transcriptChanged) => { transcriptChanged = cb; return vi.fn() } },
    setup: { state: async () => ({ phase: 'ready', fraction: 1 }), onState: (cb: typeof setupChanged) => { setupChanged = cb; return vi.fn() } },
    audio: { tracks: async()=>[], onDeleted:()=>vi.fn() },
    widget: { state: async () => null, onState: () => vi.fn() },
    preCall: { state: async () => null, onChange: () => vi.fn(), cancel: vi.fn() },
  } })
})
afterEach(() => { unmount(); vi.useRealTimers(); vi.unstubAllGlobals() })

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

it('keeps the note wave and elapsed time in the toolbar while pausing and resuming', async () => {
  meeting.state = 'recording'; requested = undefined
  await render(); await render()
  expect(find(tree, 'note-wave')?.props).toMatchObject({ height: 16 })
  expect(find(tree, 'note-elapsed')).toBeDefined()
  for (const paused of [true, false]) {
    meeting = { ...meeting, paused: paused || undefined }
    meetingChanged(); await render(); await render()
    expect(!!find(tree, 'note-wave')?.props.paused).toBe(paused)
    expect(find(tree, 'rec-bar')?.props['data-paused']).toBe(paused)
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
  meeting = { ...meeting, state: 'recording', endedAt: null }; meetingChanged()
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
  if (eventLength) { meeting.eventId = 'invite'; meeting.eventEndedAt = stopped + eventLength }
  requested = undefined; notes.status = 'done'; notes.edited = true
  await render(); await render()
  vi.advanceTimersByTime(Math.max(10 * 60_000, eventLength ?? 0) - 1); await render()
  expect(find(tree, 'note-resume')?.props.primaryLabel).toBe('Resume recording')
  expect(find(tree, NoteMenu)?.props.onResume).toBeUndefined()
  vi.advanceTimersByTime(1); await render()
  expect(find(tree, 'note-resume')).toBeUndefined()
  expect(find(tree, NoteMenu)?.props.onResume).toBeTypeOf('function')
  unmount(); await render(); await render()
  expect(find(tree, 'note-resume')).toBeUndefined()
  ;(find(tree, NoteMenu)!.props.onResume as () => void)(); await render()
  expect(find(tree, 'resume-confirm')).toBeDefined()
  expect(resume).not.toHaveBeenCalled()
})

it('offers Stop only while rewriting an old note and keeps non-resumable notes out of the menu', async () => {
  requested = undefined; meeting.endedAt = null
  await render(); await render()
  expect(find(tree, 'note-resume')?.props['aria-label']).toBe('Stop summarizing')
  expect(find(tree, NoteMenu)?.props.onResume).toBeTypeOf('function')
  expect(find(tree, NoteMenu)?.props.resumeDisabled).toBe(true)
  notesChanged({ ...notes, status: 'done' }); await render()
  expect(find(tree, NoteMenu)?.props.resumeDisabled).toBe(false)
  expect(find(tree, 'note-resume')).toBeUndefined()
  expect(find(tree, NoteMenu)?.props.onResume).toBeTypeOf('function')
  const saved = meeting
  // reading the saved recording makes way for more of it
  for (const transcriptionState of ['queued', 'transcribing'] as const) {
    meeting = { ...saved, transcriptionPending: true, transcriptionState }; meetingChanged(); await render(); await render()
    expect(find(tree, NoteMenu)?.props.onResume).toBeTypeOf('function')
  }
  for (const patch of [{ trashedAt: 1 }, { source: 'audio-file' }, { transcriptionState: 'transcribing', transcriptionAgain: true }, { stopSavePending: true }] as const) {
    meeting = { ...saved, ...patch }; meetingChanged(); await render(); await render()
    expect(find(tree, NoteMenu)?.props.onResume).toBeUndefined()
    expect(find(tree, 'note-resume')).toBeUndefined()
  }
})

it('retains the request through queued and writing summaries, then resumes exactly once from Summary to Transcript', async () => {
  notes.status = 'waiting'
  await render(); await render()
  expect(consumed).not.toHaveBeenCalled()
  expect(resume).not.toHaveBeenCalled()
  notesChanged({ ...notes, status: 'writing' }); await render()
  expect(consumed).not.toHaveBeenCalled()
  notesChanged({ ...notes, status: 'done' }); await render(); await render()
  expect(consumed).toHaveBeenCalledOnce()
  expect(resume).toHaveBeenCalledExactlyOnceWith(meeting.id)
  expect(find(tree, 'note-transcript-toggle')?.props['aria-selected']).toBe(true)
  await render()
  expect(resume).toHaveBeenCalledOnce()
})

it('drops a pending request when navigation unmounts the note, including when returning after the summary finishes', async () => {
  await render(); await render()
  unmount(); requested = undefined; notes.status = 'done'
  await render(); await render()
  expect(consumed).not.toHaveBeenCalled()
  expect(resume).not.toHaveBeenCalled()
})

it('waits through Stop before the summary starts and still asks before replacing an edited summary', async () => {
  meeting.state = 'recording'; notes.status = 'idle'; requested = undefined
  await render(); await render()
  expect(find(tree, 'note-summary-tab')).toBeUndefined()
  ;(find(tree, 'note-stop')!.props.onClick as (e: { detail: number }) => void)({ detail: 0 })
  meeting = { ...meeting, state: 'stopped' }; meetingChanged()
  requested = () => { consumed(); requested = undefined }
  await render(); await render()
  expect(consumed).not.toHaveBeenCalled()
  expect(find(tree, 'note-finishing')).toBeDefined()
  expect(find(tree, 'note-resume')?.props.primaryBusy).toBe(true)
  notesChanged({ ...notes, status: 'waiting' }); await render()
  expect(find(tree, 'note-finishing')).toBeUndefined()
  expect(find(tree, 'note-summary-tab')!.props['aria-describedby']).toBe('note-summary-phase')
  expect(find(tree, 'note-summary-phase')!.props.children).toBe('Preparing…')
  expect(find(tree, 'note-resume')!.props['aria-label']).toBe('Stop summarizing')
  expect(find(tree, 'note-resume')!.props.disabled).toBeFalsy()
  notesChanged({ ...notes, status: 'writing' }); await render(); await render()
  expect(consumed).not.toHaveBeenCalled()
  notesChanged({ ...notes, status: 'done', edited: true }); await render(); await render()
  expect(consumed).toHaveBeenCalledOnce()
  expect(resume).not.toHaveBeenCalled()
  expect(find(tree, 'resume-confirm')).toBeDefined()
  await (find(tree, 'resume-yes')!.props.onClick as () => Promise<void>)()
  await render()
  expect(resume).toHaveBeenCalledExactlyOnceWith(meeting.id)
})

it('asks before reading a recording again over words the person corrected', async () => {
  requested = undefined; notes.status = 'done'; medical = {}
  const run = vi.fn(async () => true), details = vi.fn(async () => ({ textCorrected: true }))
  Object.assign(window.yogurt.transcript, { run }); Object.assign(window, { escriba: { session: { details } } })
  await render(); await render()
  const again = async () => { (find(tree, NoteMenu)!.props.transcription as { run: () => void }).run(); await vi.waitFor(() => expect(details).toHaveBeenCalled()); details.mockClear(); await render(); await render() }
  await again()
  expect(find(tree, 'transcribe-again-confirm')?.props.role).toBe('alertdialog')
  expect(run).not.toHaveBeenCalled()
  await (find(tree, 'transcribe-again-yes')!.props.onClick as () => Promise<void>)()
  await vi.waitFor(() => expect(run).toHaveBeenCalledExactlyOnceWith(meeting.id, true))
  await render()
  expect(find(tree, 'transcribe-again-confirm')).toBeUndefined()
  details.mockResolvedValue({ textCorrected: false })
  await again()
  expect(find(tree, 'transcribe-again-confirm')).toBeUndefined()
  expect(run).toHaveBeenCalledTimes(2)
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
  expect(find(tree, NoteMenu)?.props.generation).toMatchObject({ reason: 'Waiting for Escriba Medical AI to download' })
  setupChanged({ phase: 'ready', fraction: 1, notesUpgradeDownloading: true }); await render()
  expect(find(tree, NoteMenu)?.props.generation).toMatchObject({ reason: undefined })
  setupChanged({ phase: 'ready', fraction: 1, notesError: 'Download failed' }); await render()
  expect(find(tree, NoteMenu)?.props.generation).toMatchObject({ reason: 'Waiting for Escriba Medical AI to download' })
})


it('can cancel summary preparation while the transcript is still processing', async () => {
  meeting.transcriptionState = 'transcribing'; notes.status = 'waiting'; requested = undefined
  await render(); await render()
  const stop = find(tree, 'note-resume')!
  expect(stop.props['aria-label']).toBe('Stop summarizing')
  expect(stop.props.disabled).toBeFalsy()
  ;(stop.props.onClick as () => void)()
  expect(stopSummary).toHaveBeenCalledExactlyOnceWith(meeting.id)
  notesChanged({ ...notes, status: 'stopped' }); await render()
  expect(find(tree, 'note-resume')?.props.primaryLabel).toBe('Resume recording')
  expect(resume).not.toHaveBeenCalled()
})

it.each(['waiting', 'writing', 'failed', 'empty', 'stopped', 'done'] as const)('the header action for %s stops a summary or resumes recording without confusing the two', async status => {
  notes.status = status; requested = undefined
  await render(); await render()
  const busy = status === 'waiting' || status === 'writing'
  const button = find(tree, 'note-resume')!
  if (busy) {
    expect(button.props.disabled).toBeFalsy()
    expect(button.props['aria-label']).toBe('Stop summarizing')
    expect(button.props.className).toBe('ghost-btn note-resume-action')
    expect(button.props.title).toBe('Stop summarizing')
    const buttonHtml = renderToStaticMarkup(button)
    expect(buttonHtml).toContain('data-icon="Loader"')
    expect(buttonHtml).toContain('class="summary-stop-square"')
  } else {
    expect(button.props.primaryBusy).toBe(false)
    expect(button.props.primaryLabel).toBe('Resume recording')
    expect(button.props.primaryTitle).toBe('Resume recording in this note')
    expect(button.props.onPrimary).toBeTypeOf('function')
  }
  const summary = find(tree, 'note-summary-tab')!
  expect(summary.props['aria-label']).toBeUndefined()
  expect(summary.props.children).toContain('Summary')
  expect(summary.props['aria-describedby']).toBe(busy ? 'note-summary-phase' : undefined)
  const phase = find(tree, 'note-summary-phase')
  expect(phase?.props.hidden).toBe(busy ? true : undefined)
  expect(phase?.props.children).toBe(status === 'waiting' ? 'Preparing…' : status === 'writing' ? 'Writing the summary' : undefined)
  expect(renderToStaticMarkup(summary).includes('summary-writing-mark')).toBe(busy)
  ;((busy ? button.props.onClick : button.props.onPrimary) as () => void)()
  await render(); await render()
  if (busy) {
    expect(stopSummary).toHaveBeenCalledExactlyOnceWith(meeting.id)
    expect(resume).not.toHaveBeenCalled()
    notesChanged({ ...notes, status: 'stopped' }); await render()
    expect(find(tree, 'note-resume')!.props.primaryLabel).toBe('Resume recording')
  } else {
    expect(resume).toHaveBeenCalledExactlyOnceWith(meeting.id)
    expect(stopSummary).not.toHaveBeenCalled()
  }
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

it('a stopped summary offers a plain static Generate summary button', async () => {
  notes = { ...notes, status: 'stopped', enhanced: null, mine: 'Keep this decision.' }; requested = undefined
  await render(); await render()
  ;(find(tree, 'note-summary-tab')!.props.onClick as (e: { detail: number }) => void)({ detail: 0 })
  await render()
  const walk = (node: ReactNode): ReactElement<any> | undefined => {
    if (Array.isArray(node)) return node.map(walk).find(Boolean)
    if (!isValidElement<{ presentation?: string; children?: ReactNode }>(node)) return
    return node.props.presentation === 'stopped' ? node : walk(node.props.children)
  }
  const enhanced = walk(tree)!
  const html = renderToStaticMarkup(enhanced)
  expect(html).toContain('Summary stopped.')
  expect(html).toContain('Generate summary')
  expect(html).not.toMatch(/<svg|aria-busy="true"|disabled=""/)
})


it.each([false, true])('the note overflow shares header controls and finish handling (paused=%s)', async paused => {
  meeting.state = 'recording'; meeting.paused = paused || undefined; requested = undefined; notes.status = 'idle'
  await render(); await render()
  const actions = find(tree, NoteMenu)!.props.recordingActions as { paused: boolean; pause: () => void; stop: (pointer: boolean) => void }
  expect(actions.paused).toBe(paused)
  actions.pause(); await render(); await render()
  expect(setPaused).toHaveBeenCalledExactlyOnceWith(meeting.id, !paused)
  expect(find(tree, 'note-pause')!.props.label).toBe(paused ? 'Pause recording' : 'Resume recording')
  expect(resume).not.toHaveBeenCalled()
  actions.stop(false); await render(); await render()
  expect(window.yogurt.meetings.stop).toHaveBeenCalledExactlyOnceWith(meeting.id)
  expect(find(tree, 'note-finishing')).toBeDefined()
  expect(find(tree, NoteMenu)!.props.recordingActions).toBeUndefined()
})
it('a stopped note keeps active-session controls out of its overflow', async () => {
  requested = undefined; notes.status = 'done'
  await render(); await render()
  expect(find(tree, NoteMenu)!.props.recordingActions).toBeUndefined()
})
