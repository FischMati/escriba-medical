import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { RecorderContext } from '../../src/renderer/src/recorder'
import { MistakesNotice } from '../../src/renderer/src/escriba/MedicalNote'
import { MedicalContext } from '../../src/renderer/src/escriba/MedicalTools'
import { RecordingReturn } from '../../src/renderer/src/components/RecordingReturn'
import { NoteMenu } from '../../src/renderer/src/components/NoteMenu'
import { Note } from '../../src/renderer/src/screens/Note'
import type { MeetingView, NoteView, WidgetView } from '../../src/shared/types'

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
vi.mock('../../src/renderer/src/motion', async original => ({ ...await original<typeof import('../../src/renderer/src/motion')>(), useReducedMotion: () => true }))
let meeting: MeetingView, notes: NoteView, medical: { choose: ReturnType<typeof vi.fn> }
const session = { view: null as WidgetView | null, recording: false }
const listeners = new Set<() => void>(), meetingChanged = () => listeners.forEach(changed => changed())
const resume = vi.fn(), run = vi.fn(), details = vi.fn(), live = vi.fn()
let fixtureNumber = 0
let tree: ReactNode
const unmount = () => { hooks.effects.forEach(effect => effect.cleanup?.()); hooks.values = []; hooks.refs = []; hooks.memos = []; hooks.effects = [] }
async function render() {
  hooks.state = 0; hooks.ref = 0; hooks.memo = 0; hooks.effect = 0
  session.recording = meeting.state === 'recording'
  session.view = meeting.state === 'recording' ? { kind: 'recording', meetingId: meeting.id, paused: meeting.paused, at: Date.now(), elapsedMs: 10_000 } as WidgetView : null
  tree = Note({ id: meeting.id, onTitleChange: vi.fn(), onSource: vi.fn() })
  if (session.view) tree = [tree, RecordingReturn({ view: session.view, here: true, go: vi.fn(), stop: vi.fn() })]
  for (const effect of hooks.effects) if (effect.pending) {
    effect.cleanup?.()
    effect.cleanup = effect.run() || undefined
    effect.pending = false
  }
  for (let i = 0; i < 6; i++) await Promise.resolve()
}
function find(node: ReactNode, id: string | typeof NoteMenu | typeof MistakesNotice): ReactElement<Record<string, unknown>> | undefined {
  if (Array.isArray(node)) return node.map(child => find(child, id)).find(Boolean)
  if (!isValidElement<Record<string, unknown>>(node)) return
  return node.type === id || node.props['data-testid'] === id || node.props.testId === id ? node : find(node.props.children as ReactNode, id)
}
const menu = () => find(tree, NoteMenu)!.props as { onResume?: () => void; transcription: { run: () => void } }
const draw = async () => { for (let i = 0; i < 4; i++) await render() }
const tab = () => ['notes', 'transcript'].find(id => find(tree, id === 'notes' ? 'note-notes-tab' : 'note-transcript-toggle')?.props['aria-selected'])
beforeEach(() => {
  vi.clearAllMocks(); listeners.clear()
  medical = { choose: vi.fn() }
  meeting = { id: `session-${++fixtureNumber}`, title: 'Control anual', startedAt: Date.now() - 60 * 60_000, endedAt: Date.now() - 30 * 60_000, eventId: null, app: null, attendees: [], state: 'stopped', language: null, titleSource: 'user' }
  notes = { meetingId: meeting.id, mine: '', enhanced: null, edited: false, status: 'done', draft: '', peopleChanged: false }
  details.mockResolvedValue({ mine: true, contacts: [] })
  resume.mockImplementation(async () => {
    meeting = { ...meeting, state: 'recording', endedAt: null }; meetingChanged()
    return { id: meeting.id }
  })
  const off = () => vi.fn()
  vi.stubGlobal('document', { getElementById: () => ({ nodeType: 1 }), dispatchEvent: vi.fn() })
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(), matchMedia: () => ({ matches: true }),
    escriba: { session: { open: async () => notes, details, live }, features: {} },
    yogurt: {
      pageUndo: { setActive: vi.fn(), onCommand: off, native: vi.fn() },
      meetings: { get: async () => meeting, onChange: (changed: () => void) => { listeners.add(changed); return () => listeners.delete(changed) }, resume },
      notes: { setMine: async (_id: string, _text: string, revision: number) => ({ revision, status: 'saved' }), onChange: off },
      transcript: { get: async () => [], onSegment: off, onSpeakers: off, run },
      setup: { state: async () => ({ phase: 'ready', fraction: 1 }), onState: off },
      audio: { tracks: async () => [], onDeleted: off },
      widget: { state: async () => null, onState: off },
      preCall: { state: async () => null, onChange: off, cancel: vi.fn() },
    } })
})
afterEach(() => { unmount(); vi.unstubAllGlobals() })

it('keeps the note wave and elapsed time in the toolbar while pausing and resuming', async () => {
  meeting.state = 'recording'
  await draw()
  expect(find(tree, 'note-wave')?.props).toMatchObject({ height: 16 })
  expect(find(tree, 'note-elapsed')).toBeDefined()
  for (const paused of [true, false]) {
    meeting = { ...meeting, paused: paused || undefined }
    meetingChanged(); await draw()
    expect(!!find(tree, 'note-wave')?.props.paused).toBe(paused)
    expect(find(tree, 'rec-bar')?.props['data-paused']).toBe(paused)
  }
})

it('keeps the vault open only while a live session from someone else is on screen', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const touch = vi.fn(async () => {})
  Object.assign(window.escriba, { vault: { touch } })
  const inAMinute = () => { touch.mockClear(); vi.advanceTimersByTime(60_000); return touch.mock.calls.length }
  try {
    for (const [source, visibilityState, times] of [
      ['escriba-live', 'visible', 2], ['escriba-live', 'hidden', 0], ['escriba-live', 'visible', 2],
      ['escriba-idle', 'visible', 0], ['escriba-live', 'visible', 2], ['escriba-vault', 'visible', 0], [undefined, 'visible', 0],
    ] as const) {
      meeting = { ...meeting, source } as MeetingView
      Object.assign(document, { visibilityState })
      meetingChanged(); await draw()
      expect(inAMinute(), source + ' ' + visibilityState).toBe(times)
    }
    meeting = { ...meeting, source: 'escriba-live' } as MeetingView
    meetingChanged(); await draw()
    unmount()
    expect(inAMinute()).toBe(0)
  } finally { vi.useRealTimers() }
})

it.each(['recording', 'stopped'] as const)('says that the app can be wrong (%s)', async state => {
  meeting = { ...meeting, state }
  await draw()
  expect(renderToStaticMarkup(find(tree, MistakesNotice)!)).toContain('Escriba Medical puede equivocarse.')
})

it('asks before reading a recording again over words the person corrected', async () => {
  run.mockResolvedValue(true); details.mockResolvedValue({ mine: true, contacts: [], textCorrected: true })
  await draw()
  menu().transcription.run(); await draw()
  expect(find(tree, 'transcribe-again-confirm')?.props.role).toBe('alertdialog')
  expect(run).not.toHaveBeenCalled()
  ;(find(tree, 'transcribe-again-yes')!.props.onClick as () => void)(); await draw()
  expect(run).toHaveBeenCalledExactlyOnceWith(meeting.id, true, undefined)
  expect(find(tree, 'transcribe-again-confirm')).toBeUndefined()
  details.mockResolvedValue({ mine: true, contacts: [], textCorrected: false })
  menu().transcription.run(); await draw()
  expect(find(tree, 'transcribe-again-confirm')).toBeUndefined()
  expect(run).toHaveBeenCalledTimes(2)
})

it('shows what another computer is sending, and never records over a received session', async () => {
  meeting.source = 'escriba-live'
  await draw()
  expect(tab()).toBe('transcript')
  expect(menu().onResume).toBeUndefined()
  // it ended, but it is still someone else's
  meeting = { ...meeting, source: 'escriba-vault' }; details.mockResolvedValue({ mine: false, contacts: [] })
  unmount(); await draw()
  expect(menu().onResume).toBeUndefined()
  details.mockResolvedValue({ mine: true, contacts: [] })
  unmount(); await draw()
  expect(menu().onResume).toBeTypeOf('function')
})

it.each([
  ['changed their mind', undefined, 0, 0],
  ['private', null, 1, 0],
  ['live', { when: 'live', recipients: ['ana'] }, 1, 1],
] as const)('asks who a shared session goes to before recording more of it (%s)', async (_name, choice, resumed, sent) => {
  details.mockResolvedValue({ mine: true, contacts: ['ana'] }); medical.choose.mockResolvedValue(choice)
  await draw()
  menu().onResume!(); await draw()
  expect(medical.choose).toHaveBeenCalledExactlyOnceWith(meeting.id, undefined, ['ana'])
  expect(resume).toHaveBeenCalledTimes(resumed)
  expect(live).toHaveBeenCalledTimes(sent)
  if (sent) expect(live).toHaveBeenCalledWith(meeting.id, ['ana'])
})
