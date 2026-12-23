import { afterEach, expect, it, vi } from 'vitest'
import { openStore, type Meeting, type Store } from '../src/main/store'
import { hookNotes } from '../src/main/notes'
import { createQueue } from '../src/main/notes/queue'
import { createSavedTranscriptions } from '../src/main/savedTranscription'

let store: Store
afterEach(() => { store.close(); vi.restoreAllMocks() })

/** A stopped session with half of its lines, and the notes and the saved queue around it as the app has them. */
function setup() {
  store = openStore(':memory:')
  const { id } = store.createMeeting({ title: 'Sesión', startedAt: 1, endedAt: 2, eventId: null, app: null, attendees: [], state: 'stopped' })
  const line = (startMs: number, text: string) => store.addSegments([{ meetingId: id, track: 'them', startMs, endMs: startMs + 1000, text, speaker: null }])
  line(0, 'Primera parte.')
  let settled!: () => void
  const live = new Promise<void>(resolve => { settled = resolve })
  const stops: Array<(m: Meeting) => void> = [], prompts: string[] = []
  const chat = async (prompt: string) => { prompts.push(prompt); return '## Plan\n- Primera parte\n' }
  const notes = hookNotes({ store, queue: createQueue({ recording: () => false, smallMac: false }),
    model: { llm: async () => ({ contextSize: 32_000, count: async (xs: string[]) => xs.map(x => x.length), chat }), needsLoad: () => false },
    transcribed: () => live, language: () => 'spanish', onStop: (fn: (m: Meeting) => void) => stops.push(fn), send: () => {}, changed: () => {}, me: () => '',
  } as unknown as Parameters<typeof hookNotes>[0])
  return { id, line, notes, prompts, settled, stop: () => stops.forEach(fn => fn(store.meeting(id)!)) }
}

it.each([false, true])('the wait that Stop puts on screen ends when the saved recording takes over, so the summary can be written (the reading fails: %s)', async fails => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const s = setup()
  const saved = createSavedTranscriptions({ store, ready: () => true, recording: () => false, changed: () => {}, summarize: id => { void s.notes.writeAgain(id) },
    tracks: async () => ({ them: (async function* () { yield new Float32Array(16) })() }),
    transcribe: async () => { if (fails) throw new Error('decoder'); s.line(2000, 'Segunda parte.'); return true } })
  s.stop()
  expect(s.notes.view(s.id).status).toBe('waiting')
  // the live transcript came out incomplete: the rest is left to the saved recording
  store.updateMeeting(s.id, { transcriptionPending: true, transcriptionState: 'queued' })
  s.settled()
  await vi.waitFor(() => expect(s.notes.view(s.id).status).toBe('idle'))
  await saved.start(s.id)
  await vi.waitFor(() => expect(store.meeting(s.id)?.transcriptionState).toBe(fails ? 'error' : 'done'))
  // after a failure nothing is written until the person asks
  if (fails) { expect(s.prompts).toEqual([]); void s.notes.writeAgain(s.id, undefined, true) }
  await vi.waitFor(() => expect(s.notes.view(s.id).status).toBe('done'))
  expect(s.prompts.some(prompt => prompt.includes('Segunda parte.'))).toBe(!fails)
})
