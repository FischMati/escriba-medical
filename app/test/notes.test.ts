import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore, type Meeting, type Store } from '../src/main/store'
import { hookNotes, NOTES_MAX } from '../src/main/notes'
import { createQueue } from '../src/main/notes/queue'
import { FOLLOW_UP_HEAD, type Llm } from '../src/main/notes/enhance'
import type { NoteView } from '../src/shared/types'
import { attendeeMembership, matchingEmailAttendee } from '../src/shared/people'

const dirs: string[] = []
const stores: Store[] = []
afterEach(() => {
  stores.splice(0).forEach((s) => s.close())
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }))
})
const wait = (ms = 5) => new Promise((r) => setTimeout(r, ms))
/** stops the meeting as the store has it now (setup's own stop sends the row it was made with) */
const stopsOf = (s: { store: Store; m: Meeting; stopWith: (m: Meeting) => void }) => s.stopWith(s.store.meeting(s.m.id)!)
/** waits for what an assertion needs, up to 5 s: a fixed sleep was too short on a slow Windows runner */
const until = (check: () => void) => vi.waitFor(check, { timeout: 5000, interval: 10 })

function setup(o: { medical?: boolean; canGenerateTitle?: () => boolean; source?: string; summaryLanguage?: () => string; me?: string; named?: () => Promise<void>; namesWaitMs?: number; voiced?: (id: string) => Promise<void>; reply?: string | ((prompt: string) => string); during?: () => void; load?: Promise<void>; title?: string; recording?: () => boolean; smallMac?: boolean; showLoading?: boolean } = {}) {
  const d = mkdtempSync(join(tmpdir(), 'yogurt-notes-'))
  dirs.push(d)
  const store = openStore(join(d, 'yogurt.db'))
  stores.push(store)
  const m = store.createMeeting({ source: o.source, title: o.title ?? 'Sync', startedAt: 1, endedAt: 2, eventId: null, app: null, attendees: [], state: 'stopped' })
  store.addSegments([{ meetingId: m.id, track: 'them', startMs: 0, endMs: 1000, text: 'We ship Tuesday.', speaker: 'Priya Nair' }])
  store.setNotes(m.id, { mine: '- ship tuesday' })
  let transcribed!: () => void
  const transcript = new Promise<void>((r) => { transcribed = r })
  const stops: Array<(m: Meeting) => void> = []
  const sent: NoteView[] = []
  const prompts: string[] = []
  const changed: string[] = []
  const signals: AbortSignal[] = []
  const llm: Llm = {
    contextSize: 32_000, count: async (xs) => xs.map((x) => x.length),
    // the next-steps pass after the notes (its own tests are in enhance.test.ts) finds nothing here
    chat: async (prompt, onToken) => { if (prompt.startsWith(FOLLOW_UP_HEAD)) return 'NONE'; prompts.push(prompt); o.during?.(); const r = typeof o.reply === 'function' ? o.reply(prompt) : o.reply ?? '## Plan\n- We ship Tuesday\n## Next steps\n- **Ann:** Send it.'; onToken(r); return r },
  }
  const queue = createQueue({ recording: o.recording ?? (() => false), smallMac: o.smallMac ?? false })
  const titled = vi.fn()
  const notes = hookNotes({
    privateNotes: o.medical, canGenerateTitle: o.canGenerateTitle, titled,
    store, queue, model: { llm: async (signal) => { if (signal) signals.push(signal); await o.load; return llm }, needsLoad: () => true }, showLoading: o.showLoading,
    transcribed: () => transcript, named: o.named, namesWaitMs: o.namesWaitMs, voiced: o.voiced, language: () => 'spanish', summaryLanguage: o.summaryLanguage,
    onStop: (fn) => stops.push(fn), send: (v) => sent.push(v), changed: (id) => changed.push(id), peopleRewriteMs: 30, me: () => o.me ?? '',
  })
  return { store, m, notes, sent, prompts, changed, titled, queue, llm, signals, stop: () => stops.forEach((f) => f(m)), stopWith: (now: Meeting) => stops.forEach((f) => f(now)), transcribed }
}

describe('hookNotes', () => {
  it('waits for an imported transcript before recovery or a manual rewrite creates notes', async () => {
    const s = setup({ source: 'audio-file' })
    s.store.updateMeeting(s.m.id, { transcriptionPending: true })
    s.transcribed()
    s.notes.recover()
    await s.notes.writeAgain(s.m.id)
    await wait()
    expect(s.prompts).toEqual([])
    s.store.updateMeeting(s.m.id, { transcriptionPending: false })
    await s.notes.writeAgain(s.m.id)
    expect(s.prompts.length).toBeGreaterThan(0)
  })
  it('a manual stop invalidates a pending transcript without restarting on recovery', async () => {
    const s = setup()
    s.stop()
    const pending = s.notes.written(s.m.id)
    await s.notes.stop(s.m.id)
    expect(s.notes.view(s.m.id)).toMatchObject({ status: 'stopped', draft: '', enhanced: null })
    s.transcribed(); await pending
    s.notes.recover(); await wait()
    expect(s.prompts).toEqual([])
    expect(s.store.meeting(s.m.id)?.state).toBe('done')
    await s.notes.writeAgain(s.m.id)
    expect(s.notes.view(s.m.id).status).toBe('done')
  })

  it('stops a queued summary without deleting the meeting or preventing a later retry', async () => {
    let recording = true
    const s = setup({ recording: () => recording, smallMac: true })
    const run = s.notes.writeAgain(s.m.id)
    await s.notes.stop(s.m.id); await run
    recording = false; s.queue.recordingChanged()
    expect(s.prompts).toEqual([])
    expect(s.notes.view(s.m.id).status).toBe('stopped')
    await s.notes.writeAgain(s.m.id)
    expect(s.notes.view(s.m.id).status).toBe('done')
  })

  it('aborts model loading and never starts generation after the load settles', async () => {
    let release!: () => void
    const s = setup({ load: new Promise<void>(resolve => { release = resolve }) })
    const run = s.notes.writeAgain(s.m.id)
    expect(s.signals).toHaveLength(1)
    const stopped = s.notes.stop(s.m.id)
    expect(s.signals[0].aborted).toBe(true)
    release(); await stopped; await run
    expect(s.prompts).toEqual([])
    expect(s.notes.view(s.m.id)).toMatchObject({ status: 'stopped', enhanced: null, draft: '' })
  })

  it('a retry waits for the stopped generation to release the model', async () => {
    const s = setup()
    let finish!: () => void
    const chat = vi.spyOn(s.llm, 'chat').mockImplementationOnce(async (_prompt, token) => {
      token('Partial')
      await new Promise<void>(resolve => { finish = resolve })
      return 'Abandoned text'
    })
    const run = s.notes.writeAgain(s.m.id)
    await vi.waitFor(() => expect(s.notes.view(s.m.id).status).toBe('writing'))
    const stopped = s.notes.stop(s.m.id), retry = s.notes.writeAgain(s.m.id)
    await wait()
    expect(chat).toHaveBeenCalledTimes(1)
    expect(s.notes.view(s.m.id).status).toBe('stopped')
    finish(); await Promise.all([run, stopped, retry])
    expect(s.notes.view(s.m.id).status).toBe('done')
    expect(s.store.notes(s.m.id).enhanced).not.toContain('Abandoned')
  })

  it.each([false, true])('stops streaming with no partial save and allows retry, previous summary %s', async previous => {
    const s = setup()
    if (previous) {
      s.store.setNotes(s.m.id, { enhanced: 'Keep this exact summary.\n', edited: true })
      s.store.setWrittenWith(s.m.id, 'previous people')
    }
    const before = s.store.notes(s.m.id), people = s.store.writtenWith(s.m.id)
    let finish!: () => void
    const chat = vi.spyOn(s.llm, 'chat').mockImplementationOnce(async (_prompt, token) => {
      token('## Partial summary\n')
      await new Promise<void>(resolve => { finish = resolve })
      // Engines may deliver a final queued token after receiving abort.
      token('Late token')
      return '## Partial summary\nLate token'
    })
    const run = s.notes.writeAgain(s.m.id)
    await vi.waitFor(() => expect(s.notes.view(s.m.id).status).toBe('writing'))
    const stopped = s.notes.stop(s.m.id)
    expect(s.signals[0].aborted).toBe(true)
    expect(chat).toHaveBeenCalledTimes(1)
    const afterStop = s.sent.length
    finish(); await stopped; await run
    expect(s.store.notes(s.m.id)).toEqual(before)
    expect(s.store.writtenWith(s.m.id)).toBe(people)
    expect(s.sent.slice(afterStop).some(v => v.draft.includes('Late token'))).toBe(false)
    await s.notes.writeAgain(s.m.id)
    expect(s.notes.view(s.m.id).status).toBe('done')
    expect(s.store.notes(s.m.id).enhanced).not.toContain('Late token')
    expect(s.store.notes(s.m.id).mine).toBe(before.mine)
  })

  it('keeps a rewrite note only in its queued job, never the next regeneration or saved notes', async () => {
    const s = setup()
    await s.notes.writeAgain(s.m.id, 'Use a concise formal tone')
    expect(s.prompts[0]).toContain('Use a concise formal tone')
    expect(JSON.stringify(s.store.notes(s.m.id))).not.toContain('Use a concise formal tone')
    s.prompts.length = 0
    await s.notes.writeAgain(s.m.id)
    expect(s.prompts.length).toBeGreaterThan(0)
    expect(s.prompts.every(prompt => !prompt.includes('Use a concise formal tone'))).toBe(true)
  })

  it('off a Mac, a note waiting on the model to load says so; then it writes', async () => {
    let release!: () => void
    const load = new Promise<void>((resolve) => { release = resolve })
    const s = setup({ load, showLoading: true })
    s.stop(); s.transcribed()
    await vi.waitFor(() => expect(s.sent.at(-1)).toMatchObject({ status: 'waiting', step: 'loading' }))
    release(); await s.notes.written(s.m.id)
    expect(s.sent.at(-1)).toMatchObject({ status: 'done' })
    expect(s.sent.at(-1)?.step).toBeUndefined()
  })

  it('a Mac shows no loading step (as before)', async () => {
    let release!: () => void
    const load = new Promise<void>((resolve) => { release = resolve })
    const s = setup({ load })
    s.stop(); s.transcribed(); await wait(20)
    expect(s.sent.some((v) => v.step === 'loading')).toBe(false)
    release(); await s.notes.written(s.m.id)
  })

  it('from Stop until the summary is queued the notes say the transcript is being finished, then Summarizing as before', async () => {
    let named!: () => void, voiced!: () => void
    const s = setup({ named: () => new Promise<void>((r) => { named = r }), voiced: () => new Promise<void>((r) => { voiced = r }) })
    const seen = () => s.sent.map((v) => `${v.status}${v.step ? `/${v.step}` : ''}`).filter((x, i, all) => x !== all[i - 1])
    s.stop()
    expect(s.notes.view(s.m.id)).toMatchObject({ status: 'waiting', step: 'transcribing' })
    s.transcribed(); await wait(20)
    named(); await wait(20)
    // the transcript is in and the names too: still telling the voices apart, so still not summarizing
    expect(s.notes.view(s.m.id)).toMatchObject({ status: 'waiting', step: 'transcribing' })
    expect(seen()).toEqual(['waiting/transcribing'])
    expect(s.prompts).toEqual([])
    // voices.forSummary resolves when the pass is done, or at VOICES_WAIT_MS with the pass put behind the summary
    // (voicesPass.test.ts): either way the summary is queued now, and the status moves to Summarizing at that moment
    voiced()
    await s.notes.written(s.m.id)
    expect(seen()).toEqual(['waiting/transcribing', 'waiting', 'writing', 'done'])
    expect(s.notes.view(s.m.id).step).toBeUndefined()
  })

  it('a stop during that phase still cancels the summary, and the step goes with it', async () => {
    const s = setup({ voiced: () => new Promise<void>(() => {}) })
    s.stop(); s.transcribed(); await wait(20)
    await s.notes.stop(s.m.id)
    expect(s.notes.view(s.m.id)).toMatchObject({ status: 'stopped' })
    expect(s.notes.view(s.m.id).step).toBeUndefined()
  })

  it('manual summary timing and transcription after the call keep their own timing: no Transcribing step on Stop', async () => {
    for (const patch of [{ summaryManual: true }, { transcriptionDeferred: true, transcriptionPending: true }]) {
      const s = setup()
      s.store.updateMeeting(s.m.id, patch)
      stopsOf(s); s.transcribed(); await wait(20)
      expect(s.sent).toEqual([])
      expect(s.notes.view(s.m.id).status).toBe('idle')
      expect(s.prompts).toEqual([])
    }
    // transcribed after the call: its summary is queued when the transcript is done (index.ts summarize → writeAgain)
    const s = setup()
    s.store.updateMeeting(s.m.id, { transcriptionDeferred: true })
    stopsOf(s); s.transcribed(); await wait(20)
    await s.notes.writeAgain(s.m.id)
    expect(s.sent.map((v) => v.status)).toContain('waiting')
    expect(s.sent.some((v) => v.step)).toBe(false)
    expect(s.notes.view(s.m.id).status).toBe('done')
  })

  it('resume cancels obsolete generation without replacing the prior summary and next Stop writes combined notes', async () => {
    let release!: () => void
    const load = new Promise<void>((resolve) => { release = resolve })
    const s = setup({ load })
    s.store.setNotes(s.m.id, { enhanced: 'Keep the previous summary.', edited: true })
    s.stop(); s.transcribed(); await wait()
    const held = s.notes.suspendForResume(s.m.id)
    release(); await held.settled
    expect(s.store.notes(s.m.id)).toMatchObject({ enhanced: 'Keep the previous summary.', mine: '- ship tuesday' })
    s.store.updateMeeting(s.m.id, { state: 'recording', attendees: [{ name: 'Ann Lee', email: 'ann@zentrik.example' }] }); held.release(false)
    await s.notes.writeAgain(s.m.id)
    expect(s.store.notes(s.m.id).enhanced).toBe('Keep the previous summary.')
    s.store.addSegments([{ meetingId: s.m.id, track: 'me', startMs: 10_000, endMs: 11_000, text: 'More decisions from the resumed session.', speaker: 'me' }])
    s.store.updateMeeting(s.m.id, { state: 'stopped' }); s.stop()
    await s.notes.written(s.m.id)
    expect(s.prompts.at(-1)).toContain('More decisions from the resumed session.')
    expect(s.prompts.at(-1)).toContain('Zentrik')
    expect(s.store.notes(s.m.id).enhanced).toContain('## Plan')
    expect(s.store.notes(s.m.id).mine).toBe('- ship tuesday')
  })

  it('retains the latest failed edit by note and side, then acknowledges only its successful retry', () => {
    const s = setup()
    const write = vi.spyOn(s.store, 'setNotes').mockImplementation(() => { throw new Error('SQLITE_FULL') })
    expect(s.notes.setMine(s.m.id, 'first edit', 1)).toEqual({ revision: 1, status: 'failed', retained: true })
    expect(s.notes.setMine(s.m.id, 'latest exact edit', 2)).toEqual({ revision: 2, status: 'failed', retained: true })
    expect(s.notes.setEnhanced(s.m.id, 'edited enhanced copy', 1)).toEqual({ revision: 1, status: 'failed', retained: true })
    expect(s.notes.view(s.m.id)).toMatchObject({ mine: 'latest exact edit', enhanced: 'edited enhanced copy', edited: true,
      saves: { mine: { revision: 2, status: 'failed' }, enhanced: { revision: 1, status: 'failed' } } })
    // A delayed older request must not replace the latest revision in main either.
    expect(s.notes.setMine(s.m.id, 'older delayed request', 1).status).toBe('failed')
    expect(s.notes.view(s.m.id).mine).toBe('latest exact edit')
    expect(s.notes.pendingDraftId()).toBe(s.m.id)
    write.mockRestore()
    expect(s.notes.retryDrafts()).toBe(true)
    expect(s.store.notes(s.m.id)).toMatchObject({ mine: 'latest exact edit', enhanced: 'edited enhanced copy', edited: true })
    expect(s.notes.pendingDraftId()).toBeUndefined()
    expect(s.notes.view(s.m.id).saves?.mine).toEqual({ revision: 2, status: 'saved' })
  })
  it('My notes from the iPhone save as the next revision and tell an open editor what they replaced', () => {
    const s = setup()
    expect(s.notes.setMine(s.m.id, 'typed on the desktop', 3).status).toBe('saved')
    expect(s.notes.phoneMine(s.m.id, 'typed on the phone')).toEqual({ revision: 4, status: 'saved' })
    expect(s.store.notes(s.m.id).mine).toBe('typed on the phone')
    expect(s.sent.at(-1)).toMatchObject({ mine: 'typed on the phone', mineFrom: 'typed on the desktop', saves: { mine: { revision: 4, status: 'saved' } } })
    // the editor's next edit comes after it
    expect(s.notes.setMine(s.m.id, 'both', 5).status).toBe('saved')
  })
  it('retains an oversized note in full without acknowledging a truncated save, then saves a shorter revision', () => {
    const s = setup(), original = s.store.notes(s.m.id).mine
    const full = 'x'.repeat(NOTES_MAX) + 'IMPORTANT-END-SENTINEL'
    expect(s.notes.setMine(s.m.id, full, 1)).toEqual({ revision: 1, status: 'failed', retained: true, reason: 'too-long' })
    expect(s.notes.view(s.m.id).mine).toBe(full)
    expect(s.notes.view(s.m.id).saves?.mine?.reason).toBe('too-long')
    expect(s.store.notes(s.m.id).mine).toBe(original)
    expect(s.notes.retryDrafts()).toBe(false)
    expect(s.notes.setMine(s.m.id, 'Shorter note with IMPORTANT-END-SENTINEL', 2).status).toBe('saved')
    expect(s.store.notes(s.m.id).mine).toBe('Shorter note with IMPORTANT-END-SENTINEL')
    expect(s.notes.pendingDraftId()).toBeUndefined()
  })
  it('after the transcript is in, writes the notes, marks the person\'s own line, saves them and finishes the meeting', async () => {
    const s = setup()
    s.stop()
    await wait()
    expect(s.notes.view(s.m.id).status).toBe('waiting')
    expect(s.prompts).toEqual([])
    s.transcribed(); await wait(20)
    expect(s.prompts[0]).toContain('Spanish')
    expect(s.prompts[0]).toContain('Priya Nair: We ship Tuesday.')
    expect(s.store.notes(s.m.id).enhanced).toBe('## Plan\n- <mine>We ship Tuesday</mine>\n## Next steps\n- **Ann:** Send it.')
    expect(s.notes.view(s.m.id).status).toBe('done')
    expect(s.store.meeting(s.m.id)!.state).toBe('done')
    expect(s.sent.map((v) => v.status)).toContain('writing')
  })
  it('says "writing" only once the first words come; loading the model is still getting ready', async () => {
    let loaded!: () => void
    const s = setup({ load: new Promise<void>((r) => { loaded = r }) })
    s.stop(); s.transcribed(); await wait(10)
    expect(s.notes.view(s.m.id).status).toBe('waiting')
    expect(s.sent.map((v) => v.status)).not.toContain('writing')
    loaded(); await wait(20)
    // the first view that says writing already has words in it
    expect(s.sent.find((v) => v.status === 'writing')?.draft).toContain('Plan')
    expect(s.notes.view(s.m.id).status).toBe('done')
  })
  it('waits for the names from the call before it writes, and writes with them', async () => {
    let named!: () => void
    const s = setup({ named: () => new Promise<void>((r) => { named = r }) })
    s.stop(); s.transcribed(); await wait(20)
    expect(s.prompts).toEqual([])
    s.store.setSegmentSpeakers([{ id: s.store.segments(s.m.id)[0].id, speaker: 'Ann Lee' }])
    named(); await wait(20)
    expect(s.prompts[0]).toContain('Ann Lee: We ship Tuesday.')
  })
  it('names that never come hold the notes back only so long', async () => {
    const s = setup({ named: () => new Promise(() => {}), namesWaitMs: 30 })
    s.stop(); s.transcribed()
    await wait(10)
    expect(s.prompts).toEqual([])
    await until(() => expect(s.store.notes(s.m.id).enhanced).not.toBeNull())
  })
  it('the voices are told apart before the notes are written, after the names from the call', async () => {
    const order: string[] = []
    let voiced!: () => void
    const s = setup({ named: async () => { order.push('named') }, voiced: (id) => { order.push(`voices ${id === s.m.id}`); return new Promise<void>((r) => { voiced = r }) } })
    s.stop(); s.transcribed()
    await until(() => expect(order).toEqual(['named', 'voices true']))
    await wait(20)
    expect(s.prompts).toEqual([])
    voiced()
    await until(() => expect(s.store.notes(s.m.id).enhanced).not.toBeNull())
  })
  it('a voice pass that fails never fails the notes', async () => {
    const s = setup({ voiced: () => Promise.reject(new Error('the voices process ended')) })
    s.stop(); s.transcribed()
    await until(() => expect(s.store.notes(s.m.id).enhanced).not.toBeNull())
    expect(s.notes.view(s.m.id).status).toBe('done')
  })
  it('a voice pass that throws before it starts never fails the notes either', async () => {
    const s = setup({ voiced: () => { throw new Error('no worker') } })
    s.stop(); s.transcribed()
    await until(() => expect(s.store.notes(s.m.id).enhanced).not.toBeNull())
  })
  it('a meeting whose summary is written by hand asks for no voices here (they are told apart on their own)', async () => {
    const voiced = vi.fn(async () => {})
    const s = setup({ voiced })
    s.store.updateMeeting(s.m.id, { summaryManual: true })
    stopsOf(s)
    s.transcribed(); await wait(20)
    expect(voiced).not.toHaveBeenCalled()
  })
  it('edits to the enhanced notes are saved and marked as edited; writing again clears that', async () => {
    const s = setup()
    s.stop(); s.transcribed(); await wait(20)
    s.notes.setEnhanced(s.m.id, '## Mine')
    expect(s.store.notes(s.m.id)).toMatchObject({ enhanced: '## Mine', edited: true })
    await s.notes.writeAgain(s.m.id)
    expect(s.store.notes(s.m.id)).toMatchObject({ enhanced: '## Plan\n- <mine>We ship Tuesday</mine>\n## Next steps\n- **Ann:** Send it.', edited: false })
  })
  it('a failed rewrite retains the previous edited Enhanced text; a later successful retry replaces it', async () => {
    let failing = true
    const s = setup({ reply: () => { if (failing) throw new Error('model unavailable'); return '## Recovered\n- The new version.' } })
    s.notes.setEnhanced(s.m.id, '## Kept\n- My exact edited decision.')
    s.transcribed()
    await s.notes.writeAgain(s.m.id)
    expect(s.notes.view(s.m.id)).toMatchObject({ status: 'failed', enhanced: '## Kept\n- My exact edited decision.', edited: true })
    expect(s.store.notes(s.m.id).enhanced).toBe('## Kept\n- My exact edited decision.')
    failing = false
    await s.notes.writeAgain(s.m.id)
    expect(s.notes.view(s.m.id)).toMatchObject({ status: 'done', edited: false })
    expect(s.notes.view(s.m.id).enhanced).toContain('## Recovered\n- The new version.')
    expect(s.notes.view(s.m.id).enhanced).not.toContain('My exact edited decision.')
  })
  it('a first-generation failure has no previous Enhanced result and can retry', async () => {
    let failing = true
    const s = setup({ reply: () => { if (failing) throw new Error('model unavailable'); return '## Recovered\n- First successful notes.' } })
    s.transcribed()
    await s.notes.writeAgain(s.m.id)
    expect(s.notes.view(s.m.id)).toMatchObject({ status: 'failed', enhanced: null })
    failing = false
    await s.notes.writeAgain(s.m.id)
    expect(s.notes.view(s.m.id)).toMatchObject({ status: 'done' })
    expect(s.notes.view(s.m.id).enhanced).toContain('## Recovered\n- First successful notes.')
  })
  it('after a restart, Write again still writes in the meeting\'s language, saved on the meeting', async () => {
    const s = setup()
    s.store.updateMeeting(s.m.id, { language: 'spanish' })
    s.store.setNotes(s.m.id, { enhanced: '## Old' })
    // a fresh start: nothing in memory knows the language
    const prompts: string[] = []
    const notes = hookNotes({
      store: s.store, queue: createQueue({ recording: () => false, smallMac: false }),
      model: { llm: async () => ({ contextSize: 32_000, count: async (xs) => xs.map((x) => x.length), chat: async (p) => { if (p.startsWith(FOLLOW_UP_HEAD)) return 'NONE'; prompts.push(p); return '## Plan\n- **Ann:** x' } }) },
      transcribed: async () => {}, language: () => null,
      onStop: () => {}, send: () => {}, changed: () => {},
    })
    await notes.writeAgain(s.m.id)
    expect(prompts[0]).toContain('Write in Spanish')
  })
  it('at launch, writes the notes a quit left unwritten', async () => {
    const s = setup()
    s.notes.recover()
    await until(() => expect(s.store.notes(s.m.id).enhanced).not.toBeNull())
  })
  it('notes edited while the rewrite was being written keep the edit', async () => {
    // eslint-disable-next-line prefer-const
    let s: ReturnType<typeof setup>
    s = setup({ during: () => { if (s.prompts.length === 2) s.notes.setEnhanced(s.m.id, '## Edited') } })
    s.stop(); s.transcribed(); await until(() => expect(s.store.notes(s.m.id).enhanced).not.toBeNull())
    s.store.updateMeeting(s.m.id, { attendees: [{ name: 'Ann Lee', email: null }] })
    s.notes.applyPeople(s.m.id)
    await until(() => expect(s.prompts).toHaveLength(2))
    expect(s.store.notes(s.m.id)).toMatchObject({ enhanced: '## Edited', edited: true })
  })
  it('an open note that kept its unsaved edits over the rewrite: the people still count as changed', async () => {
    const s = setup()
    s.stop(); s.transcribed(); await until(() => expect(s.store.notes(s.m.id).enhanced).not.toBeNull())
    s.store.updateMeeting(s.m.id, { attendees: [{ name: 'Ann Lee', email: null }] })
    s.notes.applyPeople(s.m.id)
    await until(() => expect(s.prompts).toHaveLength(2))
    expect(s.notes.view(s.m.id).peopleChanged).toBe(false)
    s.notes.keptEdits(s.m.id)
    s.notes.setEnhanced(s.m.id, '## Theirs, from before')
    expect(s.notes.view(s.m.id).peopleChanged).toBe(true)
  })
  it('people that change while the rewrite is written: written once more after it', async () => {
    let s: ReturnType<typeof setup>
    const people = (...names: string[]) => s.store.updateMeeting(s.m.id, { attendees: names.map((name) => ({ name, email: null })) })
    // eslint-disable-next-line prefer-const
    s = setup({ during: () => { if (s.prompts.length === 2) { people('Ann Lee', 'Bo Park'); s.notes.applyPeople(s.m.id) } } })
    s.stop(); s.transcribed(); await until(() => expect(s.store.notes(s.m.id).enhanced).not.toBeNull())
    people('Ann Lee')
    s.notes.applyPeople(s.m.id)
    await until(() => expect(s.prompts).toHaveLength(3))
    expect(s.prompts[2]).toContain('Bo Park')
    expect(s.notes.view(s.m.id).peopleChanged).toBe(false)
  })
  it('people seen in the call after the notes were written (names from the call) get unedited notes written again too', async () => {
    const reply = (prompt: string) => `## Plan\n- ${prompt.includes('Cy Dao') ? 'Cy' : 'Someone'} ships Tuesday\n## Next steps\n- **You:** Ship`
    const s = setup({ reply })
    s.stop(); s.transcribed(); await until(() => expect(s.store.notes(s.m.id).enhanced).not.toBeNull())
    // what callNames does after the meeting: the attendees grow, then the notes hear of it
    s.store.updateMeeting(s.m.id, { attendees: [{ name: 'Cy Dao', email: null }] })
    s.notes.applyPeople(s.m.id)
    await until(() => expect(s.store.notes(s.m.id).enhanced).toContain('Cy ships'))
  })
  it('people added or removed after the notes were written: unedited notes are written again with them', async () => {
    const reply = (prompt: string) => `## Plan\n- ${prompt.includes('Maya Chen') ? 'Maya' : 'Someone'} ships Tuesday\n## Next steps\n- **You:** Ship`
    const s = setup({ reply })
    s.stop(); s.transcribed(); await wait(20)
    expect(s.store.notes(s.m.id).enhanced).toContain('Someone ships')
    s.store.updateMeeting(s.m.id, { attendees: [{ name: 'Maya Chen', email: null }] })
    s.notes.applyPeople(s.m.id)
    // being written again on their own: no "write again?" hint meanwhile
    expect(s.notes.view(s.m.id).peopleChanged).toBe(false)
    expect(s.sent.at(-1)?.peopleChanged).toBe(false)
    await until(() => expect(s.prompts).toHaveLength(2))
    expect(s.store.notes(s.m.id).enhanced).toContain('Maya ships')
    expect(s.notes.view(s.m.id).peopleChanged).toBe(false)
  })
  it('people changed on edited notes: nothing is written, the hint shows', async () => {
    const s = setup()
    s.stop(); s.transcribed(); await wait(20)
    s.notes.setEnhanced(s.m.id, '## Mine now')
    s.store.updateMeeting(s.m.id, { attendees: [{ name: 'Maya Chen', email: null }] })
    s.notes.applyPeople(s.m.id)
    await wait(120)
    expect(s.prompts).toHaveLength(1)
    expect(s.notes.view(s.m.id).peopleChanged).toBe(true)
  })
  it('dismisses only the attendee change that was shown and remembers it after reopening', () => {
    const s = setup(), id = s.m.id, ann = { name: 'Ann Lee', email: null }
    const baseline = attendeeMembership([]), membership = attendeeMembership([ann])
    s.store.setNotes(id, { enhanced: 'My summary', edited: true })
    s.store.setWrittenWith(id, baseline)
    s.store.updateMeeting(id, { attendees: [ann] })
    expect(s.notes.view(id).peopleChanged).toBe(true)
    s.notes.dismissPeopleChange(id, membership)
    expect(s.sent.at(-1)).toMatchObject({ peopleChanged: false, enhanced: 'My summary', edited: true })
    expect(s.store.writtenWith(id)).toBe(baseline)

    const reopened = openStore(s.store.db.location()!)
    stores.push(reopened)
    const notes = hookNotes({ store: reopened, queue: s.queue, model: { llm: async () => s.llm },
      transcribed: async () => {}, language: () => null, onStop: () => {}, send: () => {}, changed: () => {} })
    expect(notes.view(id).peopleChanged).toBe(false)
    reopened.renameAttendee(id, 0, 'Annie Lee')
    expect(notes.view(id).peopleChanged).toBe(false)
    reopened.renameAttendee(id, 0, ann.name)
    reopened.updateMeeting(id, { attendees: [ann, { name: ' ANN   lee ', email: null }] })
    expect(notes.view(id).peopleChanged).toBe(false)
    reopened.updateMeeting(id, { attendees: [ann, { name: 'Bo', email: null }] })
    notes.dismissPeopleChange(id, membership)
    expect(notes.view(id).peopleChanged).toBe(true)
    reopened.updateMeeting(id, { attendees: [ann] })
    expect(notes.view(id).peopleChanged).toBe(true)
  })
  it('notes written before Yogurt kept who was there are not marked out of date for their attendees', async () => {
    const s = setup()
    s.store.updateMeeting(s.m.id, { attendees: [{ name: 'Ann Lee', email: null }] })
    s.store.setNotes(s.m.id, { enhanced: '## Old' })
    expect(s.notes.view(s.m.id).peopleChanged).toBe(false)
  })
  it('the same people again: nothing is written', async () => {
    const s = setup()
    s.stop(); s.transcribed(); await wait(20)
    s.notes.applyPeople(s.m.id)
    await wait(80)
    expect(s.prompts).toHaveLength(1)
  })
  it('removing a duplicate from an older note neither shows a hint nor queues a rewrite', async () => {
    const s = setup(), ann = { name: 'Ann Lee', email: null }
    s.store.setNotes(s.m.id, { enhanced: 'Original summary' })
    s.store.setWrittenWith(s.m.id, 'members:["name:Ann  Lee","name:Ann Lee"]')
    s.store.updateMeeting(s.m.id, { attendees: [ann] })
    expect(s.notes.view(s.m.id).peopleChanged).toBe(false)
    s.notes.applyPeople(s.m.id)
    await wait(80)
    expect(s.prompts).toHaveLength(0)
    s.store.setNotes(s.m.id, { edited: true })
    s.store.updateMeeting(s.m.id, { attendees: [] })
    expect(s.notes.view(s.m.id).peopleChanged).toBe(true)
    s.store.updateMeeting(s.m.id, { attendees: [ann, ann] })
    expect(s.notes.view(s.m.id).peopleChanged).toBe(false)
  })
  it('written() resolves once the notes after the meeting are done', async () => {
    const s = setup()
    s.stop()
    let done = false
    void s.notes.written(s.m.id)?.then(() => { done = true })
    await wait()
    expect(done).toBe(false)
    s.transcribed(); await wait(20)
    expect(done).toBe(true)
  })
})

describe('a title from the notes', () => {
  const reply = (prompt: string) => (/Now give this meeting a title/.test(prompt) ? '"Pricing with Dana"' : '## Purpose\n- Talk pricing\n## Next steps\n- **Ann:** Send it.')
  it('a generic title is replaced once the notes are written, and the windows hear of it', async () => {
    const s = setup({ title: 'Zoom call', reply })
    s.stop(); s.transcribed(); await wait(30)
    expect(s.store.meeting(s.m.id)).toMatchObject({ title: 'Pricing with Dana', titleSource: 'auto' })
    expect(s.changed).toContain(s.m.id)
    expect(s.store.notes(s.m.id).enhanced).not.toContain('Pricing with Dana')
  })
  it('the title never holds the notes back: they are saved and done before it is asked for', async () => {
    let s!: ReturnType<typeof setup>
    const seen: Array<string | null> = []
    s = setup({ title: 'Zoom call', reply: (p) => { if (/Now give this meeting a title/.test(p)) seen.push(s.notes.view(s.m.id).status, s.store.notes(s.m.id).enhanced); return reply(p) } })
    s.stop(); s.transcribed(); await wait(30)
    expect(seen[0]).toBe('done')
    expect(seen[1]).toContain('## Purpose')
  })
  it('a title they typed, or one from the calendar, is never touched, and no title is asked for', async () => {
    for (const source of ['user', 'calendar'] as const) {
      const s = setup({ title: 'Zoom call', reply })
      s.store.updateMeeting(s.m.id, { titleSource: source })
      s.stop(); s.transcribed(); await wait(30)
      expect(s.store.meeting(s.m.id)!.title).toBe('Zoom call')
      expect(s.prompts.some((p) => /Now give this meeting a title/.test(p))).toBe(false)
    }
    // two whole set-ups (a database each) on disk: a busy Linux runner once took past the 5 s default (105 ms here)
  }, 20_000)
  it('renamed while the notes were written: theirs stands', async () => {
    let s!: ReturnType<typeof setup>
    s = setup({ title: 'Zoom call', reply: (p) => { if (/Now give this meeting a title/.test(p)) s.store.updateMeeting(s.m.id, { title: 'Mine', titleSource: 'user' }); return reply(p) } })
    s.stop(); s.transcribed(); await wait(30)
    expect(s.store.meeting(s.m.id)).toMatchObject({ title: 'Mine', titleSource: 'user' })
  })
  it('a title stopped by a recording is asked for again later, and the notes are never written again for it', async () => {
    let recording = false, stopped = false
    let s!: ReturnType<typeof setup>
    s = setup({ title: 'Zoom call', smallMac: true, recording: () => recording, reply: (p) => {
      if (/Now give this meeting a title/.test(p) && !stopped) { stopped = true; recording = true; s.queue.recordingChanged() }
      return reply(p)
    } })
    s.stop(); s.transcribed(); await wait(30)
    expect(s.store.meeting(s.m.id)!.title).toBe('Zoom call')
    recording = false; s.queue.recordingChanged(); await wait(30)
    expect(s.store.meeting(s.m.id)).toMatchObject({ title: 'Pricing with Dana', titleSource: 'auto' })
    expect(s.prompts.filter((p) => !/Now give this meeting a title/.test(p))).toHaveLength(1)
  })
  it('writing the notes again refreshes a title it made', async () => {
    let n = 0
    const s = setup({ title: 'Zoom call', reply: (p) => (/Now give this meeting a title/.test(p) ? `Title ${++n}` : reply(p)) })
    s.stop(); s.transcribed(); await wait(30)
    expect(s.store.meeting(s.m.id)!.title).toBe('Title 1')
    await s.notes.writeAgain(s.m.id); await wait(30)
    expect(s.store.meeting(s.m.id)).toMatchObject({ title: 'Title 2', titleSource: 'auto' })
  })
})

it('filling an email-only attendee name neither shows the change notice nor rewrites the Summary', async () => {
  const s = setup(), email = 'jquill@example.test'
  s.store.updateMeeting(s.m.id, { attendees: [{ name: email, email }] })
  const before = s.store.meeting(s.m.id)!.attendees
  s.store.setNotes(s.m.id, { enhanced: 'Saved summary' })
  s.store.setWrittenWith(s.m.id, attendeeMembership(before))
  const match = matchingEmailAttendee('Jamie Quill', before)!
  s.store.updateMeeting(s.m.id, { attendees: [{ ...match, name: 'Jamie Quill' }] })
  s.notes.applyPeople(s.m.id)
  await wait(60)
  expect(s.notes.view(s.m.id)).toMatchObject({ peopleChanged: false, enhanced: 'Saved summary' })
  expect(s.prompts).toEqual([])
})

it('inline renaming never rewrites a Summary, even while it is being generated', async () => {
  for (const email of [null, 'jamie@northwind.example']) {
    let s: ReturnType<typeof setup>
    s = setup({ during: () => {
      const before = s.store.meeting(s.m.id)!.attendees
      s.store.renameAttendee(s.m.id, 0, 'Jamie Quill')
      s.notes.renamed(s.m.id, before, s.store.meeting(s.m.id)!.attendees)
    } })
    s.store.updateMeeting(s.m.id, { attendees: [{ name: 'jamie', email }] })
    await s.notes.writeAgain(s.m.id)
    s.notes.applyPeople(s.m.id); await wait(150)
    expect(s.notes.view(s.m.id).peopleChanged).toBe(false)
    expect(s.prompts).toHaveLength(1)
  }
})


describe('titles after attendee edits', () => {
  const isTitle = (prompt: string) => prompt.startsWith('Now give this meeting a title')
  const reply = (prompt: string) => isTitle(prompt) ? 'Planning with Guest' : '## Plan\n- **You:** Send the plan.'
  it.each(['auto', 'user', 'calendar', 'imported', 'generic'] as const)('debounces edits and refreshes only an auto title: %s', async titleSource => {
    const s = setup({ reply, me: 'Owner Example' })
    s.store.updateMeeting(s.m.id, { titleSource, state: 'done' })
    s.notes.setEnhanced(s.m.id, 'Keep my exact summary.')
    for (const name of ['Colleague', 'Guest']) {
      s.store.updateMeeting(s.m.id, { attendees: [{ name, email: null }] })
      s.notes.applyPeople(s.m.id)
      await wait(10)
    }
    expect(s.prompts).toEqual([])
    await wait(90)
    expect(s.prompts).toHaveLength(titleSource === 'auto' ? 1 : 0)
    expect(s.store.notes(s.m.id).enhanced).toBe('Keep my exact summary.')
    if (titleSource === 'auto') {
      expect(s.prompts[0]).toContain('["Guest"]')
      expect(s.prompts[0]).toContain('Owner Example')
      expect(s.store.meeting(s.m.id)!.title).toBe('Planning with Guest')
    } else expect(s.store.meeting(s.m.id)!.title).toBe(s.m.title)
  })
  it('an unedited summary refresh asks for only one title', async () => {
    const s = setup({ reply })
    s.store.updateMeeting(s.m.id, { titleSource: 'auto', state: 'done' })
    s.store.setNotes(s.m.id, { enhanced: 'Old summary', edited: false })
    s.store.setWrittenWith(s.m.id, 'members:[]')
    s.store.updateMeeting(s.m.id, { attendees: [{ name: 'Guest', email: null }] })
    s.notes.applyPeople(s.m.id)
    await wait(120)
    expect(s.prompts.filter(isTitle)).toHaveLength(1)
    expect(s.prompts.filter(p => !isTitle(p))).toHaveLength(1)
    expect(s.store.meeting(s.m.id)!.title).toBe('Planning with Guest')
  })
  it('an inline rename refreshes the auto title without rewriting the summary', async () => {
    const s = setup({ reply })
    const before = [{ name: 'Colleague', email: null }], after = [{ name: 'Guest', email: null }]
    s.store.updateMeeting(s.m.id, { titleSource: 'auto', state: 'done', attendees: before })
    s.store.setNotes(s.m.id, { enhanced: 'Keep this summary' })
    s.store.renameAttendee(s.m.id, 0, 'Guest')
    s.notes.renamed(s.m.id, before, after)
    await wait(100)
    expect(s.prompts).toHaveLength(1)
    expect(s.store.notes(s.m.id).enhanced).toBe('Keep this summary')
  })
  it('does not overwrite a title renamed while the model answers', async () => {
    const s = setup({ reply, during: () => s.store.updateMeeting(s.m.id, { title: 'My heading', titleSource: 'user' }) })
    s.store.updateMeeting(s.m.id, { titleSource: 'auto' })
    s.notes.setEnhanced(s.m.id, 'Keep the summary')
    s.notes.applyPeople(s.m.id)
    await wait(100)
    expect(s.store.meeting(s.m.id)!.title).toBe('My heading')
  })
  it('discards a stale attendee answer and asks with the latest people', async () => {
    let changed = false
    const s = setup({ reply, during: () => {
      if (changed) return
      changed = true
      s.store.updateMeeting(s.m.id, { attendees: [{ name: 'Guest', email: null }] })
      s.notes.applyPeople(s.m.id)
    } })
    s.store.updateMeeting(s.m.id, { titleSource: 'auto' })
    s.notes.setEnhanced(s.m.id, 'Keep the summary')
    s.notes.applyPeople(s.m.id)
    // waits for the second ask instead of a fixed 160 ms: a busy Windows runner took longer
    await vi.waitFor(() => expect(s.changed).toHaveLength(1), { timeout: 5000 })
    expect(s.prompts).toHaveLength(2)
    expect(s.prompts[1]).toContain('["Guest"]')
  })
  it('rejects an owner name from the title-only path', async () => {
    const s = setup({ me: 'Owner Example', reply: 'Planning with Owner' })
    s.store.updateMeeting(s.m.id, { titleSource: 'auto' })
    s.notes.setEnhanced(s.m.id, 'Keep the summary')
    s.notes.applyPeople(s.m.id)
    await wait(100)
    expect(s.store.meeting(s.m.id)!.title).toBe(s.m.title)
  })
})


it('still refreshes the auto title when an editor keeps changes over an attendee summary rewrite', async () => {
  let edited = false
  const s = setup({ reply: p => p.startsWith('Now give this meeting a title') ? 'Planning with Guest' : '## Plan\n- **You:** Send it.', during: () => {
    if (edited) return
    edited = true
    s.notes.setEnhanced(s.m.id, 'My retained edit')
  } })
  s.store.updateMeeting(s.m.id, { titleSource: 'auto', state: 'done' })
  s.store.setNotes(s.m.id, { enhanced: 'Old summary', edited: false })
  s.store.setWrittenWith(s.m.id, 'members:[]')
  s.store.updateMeeting(s.m.id, { attendees: [{ name: 'Guest', email: null }] })
  s.notes.applyPeople(s.m.id)
  await wait(120)
  expect(s.store.notes(s.m.id).enhanced).toBe('My retained edit')
  expect(s.store.meeting(s.m.id)!.title).toBe('Planning with Guest')
  expect(s.prompts.filter(p => p.startsWith('Now give this meeting a title'))).toHaveLength(1)
})

it('reads the summary default for each new write without changing saved notes or the meeting language', async () => {
  let language = 'fr'
  const s = setup({ summaryLanguage: () => language, reply: '## Plan\n- **You:** Send the plan.' })
  s.store.updateMeeting(s.m.id, { language: 'es' })
  s.stop(); s.transcribed(); await s.notes.written(s.m.id)
  expect(s.prompts[0]).toContain('By default, write in French')
  const saved = s.store.notes(s.m.id)
  language = 'de'
  expect(s.notes.view(s.m.id).enhanced).toBe(saved.enhanced)
  expect(s.prompts).toHaveLength(1)
  await s.notes.writeAgain(s.m.id)
  expect(s.prompts.at(-1)).toContain('By default, write in German')
  language = ''
  await s.notes.writeAgain(s.m.id)
  expect(s.prompts.at(-1)).toContain('Write in Spanish')
  expect(s.prompts.at(-1)).not.toContain('By default')
  expect(s.store.meeting(s.m.id)?.language).toBe('es')
})

it('a title-only refresh follows the retained summary language when a default is selected', async () => {
  const s = setup({ summaryLanguage: () => 'fr', reply: 'Plan de lancement' })
  s.store.updateMeeting(s.m.id, { titleSource: 'auto', state: 'done', language: 'es' })
  s.notes.setEnhanced(s.m.id, '## Plan\n- Envoyer le plan.')
  s.notes.applyPeople(s.m.id)
  await vi.waitFor(() => expect(s.store.meeting(s.m.id)?.title).toBe('Plan de lancement'))
  expect(s.prompts).toHaveLength(1)
  expect(s.prompts[0]).toContain('title, in the same language as the notes')
  expect(s.prompts[0]).toContain('Envoyer le plan.')
  expect(s.prompts[0]).not.toContain('Spanish')
  expect(s.store.notes(s.m.id).enhanced).toBe('## Plan\n- Envoyer le plan.')
})


it('combines the current summary language with a one-time rewrite note', async () => {
  const s = setup({ summaryLanguage: () => 'fr', reply: '## Plan\n- **You:** Send the plan.' })
  s.stop(); s.transcribed(); await s.notes.written(s.m.id)
  await s.notes.writeAgain(s.m.id, 'in Spanish')
  expect(s.prompts.at(-1)).toContain('By default, write in French')
  expect(s.prompts.at(-1)).toContain('"in Spanish"')
  expect(s.prompts.at(-1)).toContain('take precedence over the defaults above')
  await s.notes.writeAgain(s.m.id)
  expect(s.prompts.at(-1)).toContain('By default, write in French')
  expect(s.prompts.at(-1)).not.toContain('"in Spanish"')
})

describe('notes replaced from another app (MCP)', () => {
  it("replaces either side without moving the editor's revisions, and the window hears it", () => {
    const s = setup()
    expect(s.notes.setMine(s.m.id, 'typed here', 4).status).toBe('saved')
    expect(s.notes.replace(s.m.id, 'mine', 'from Claude')).toBe('saved')
    expect(s.sent.at(-1)).toMatchObject({ replaced: { side: 'mine', from: 'typed here' }, saves: { mine: { revision: 4 } } })
    expect(s.notes.replace(s.m.id, 'enhanced', '## From Claude')).toBe('saved')
    expect(s.store.notes(s.m.id)).toEqual({ mine: 'from Claude', enhanced: '## From Claude', edited: true })
    expect(s.sent.at(-1)).toMatchObject({ mine: 'from Claude', enhanced: '## From Claude', replaced: { side: 'enhanced', from: '' } })
    // the editor's next revision still saves
    expect(s.notes.setMine(s.m.id, 'typed again', 5).status).toBe('saved')
    expect(s.store.notes(s.m.id).mine).toBe('typed again')
  })
  it('waits for an unsaved edit or a summary being written, and refuses one too long', async () => {
    const s = setup({ load: new Promise(() => {}) })
    vi.spyOn(s.store, 'setNotes').mockImplementationOnce(() => { throw new Error('SQLITE_BUSY') })
    s.notes.setMine(s.m.id, 'unsaved', 1)
    expect(s.notes.replace(s.m.id, 'mine', 'x')).toBe('busy')
    void s.notes.writeAgain(s.m.id)
    await new Promise((r) => setTimeout(r, 10))
    expect(s.notes.replace(s.m.id, 'enhanced', 'x')).toBe('busy')
    expect(s.notes.replace(s.m.id, 'enhanced', 'x'.repeat(NOTES_MAX + 1))).toBe('too-long')
    expect(s.notes.replace('nope', 'mine', 'x')).toBe('failed')
  })
})

describe('Título automático en Escriba Medical', () => {
  const isTitle = (prompt: string) => prompt.startsWith('Now give this meeting a title')
  const reply = (prompt: string) => isTitle(prompt) ? '“Entrega del martes.”' : '## Acuerdos\n- Entrega el martes.\n## Next steps\n- **Ana:** Enviar.'
  const medical = { medical: true, title: 'Meeting', reply }

  it('guarda y comunica un único título, incluso si se vuelve a abrir o resumir la sesión', async () => {
    const s = setup(medical)
    s.stop(); s.transcribed()
    await s.notes.written(s.m.id)
    await until(() => expect(s.titled).toHaveBeenCalledExactlyOnceWith(s.m.id))
    expect(s.store.meeting(s.m.id)).toMatchObject({ title: 'Entrega del martes', titleSource: 'auto' })
    s.notes.view(s.m.id); s.notes.recover()
    await s.notes.writeAgain(s.m.id)
    await until(() => expect(s.queue.busy()).toBe(false))
    expect(await s.notes.suggestTitle(s.m.id, 'Entrega del martes')).toBeNull()
    expect(s.prompts.filter(isTitle)).toHaveLength(1)
    expect(s.titled).toHaveBeenCalledTimes(1)
  })

  it('usa la transcripción para el título si falla el resumen y conserva el error del resumen', async () => {
    const s = setup({ ...medical, reply: prompt => {
      if (!isTitle(prompt)) throw new Error('summary exceeds context')
      return reply(prompt)
    } })
    s.stop(); s.transcribed()
    await until(() => expect(s.titled).toHaveBeenCalledExactlyOnceWith(s.m.id))
    expect(s.store.meeting(s.m.id)).toMatchObject({ title: 'Entrega del martes', titleSource: 'auto' })
    expect(s.notes.view(s.m.id)).toMatchObject({ status: 'failed', enhanced: null })
    expect(s.prompts.filter(isTitle)).toHaveLength(1)
    expect(s.prompts.find(isTitle)).toContain('We ship Tuesday.')
  })

  it('espera la transcripción con resumen manual, sin leer Mis notas ni generar un resumen', async () => {
    const s = setup(medical)
    s.store.updateMeeting(s.m.id, { summaryManual: true })
    stopsOf(s)
    await Promise.resolve()
    expect(s.prompts).toEqual([])
    expect(s.notes.view(s.m.id).status).toBe('idle')
    s.transcribed()
    await until(() => expect(s.titled).toHaveBeenCalledOnce())
    expect(s.prompts).toHaveLength(1)
    expect(s.prompts[0]).toContain('We ship Tuesday.')
    expect(s.prompts[0]).not.toContain('ship tuesday')
    expect(s.store.notes(s.m.id).enhanced).toBeNull()
  })

  it('si falla la reanudación, restaura solo el título pendiente y conserva el resumen manual', async () => {
    const s = setup(medical)
    s.store.updateMeeting(s.m.id, { summaryManual: true })
    s.store.setNotes(s.m.id, { enhanced: 'Mi resumen', edited: true })
    stopsOf(s)
    const resume = s.notes.suspendForResume(s.m.id)
    s.transcribed()
    await resume.settled
    resume.release(true)
    await until(() => expect(s.titled).toHaveBeenCalledOnce())
    expect(s.prompts).toHaveLength(1)
    expect(s.store.notes(s.m.id)).toMatchObject({ enhanced: 'Mi resumen', edited: true })
  })

  it('recupera una única consulta de título si falla la reanudación mientras espera el modelo', async () => {
    let recording = true
    const s = setup({ ...medical, smallMac: true, recording: () => recording })
    s.store.updateMeeting(s.m.id, { summaryManual: true })
    s.notes.titleAfterTranscription(s.m.id)
    const resume = s.notes.suspendForResume(s.m.id)
    await resume.settled
    resume.release(true)
    expect(s.queue.busy()).toBe(true)
    recording = false
    s.queue.recordingChanged()
    await until(() => expect(s.titled).toHaveBeenCalledOnce())
    expect(s.prompts).toHaveLength(1)
    expect(s.store.notes(s.m.id).enhanced).toBeNull()
  })

  it('no titula un archivo hasta que termina la transcripción y conserva el resumen parcial', async () => {
    const s = setup({ ...medical, source: 'audio-file' })
    s.store.updateMeeting(s.m.id, { transcriptionPending: true })
    await s.notes.writeAgain(s.m.id, undefined, true)
    await until(() => expect(s.queue.busy()).toBe(false))
    expect(s.prompts.filter(isTitle)).toHaveLength(0)
    const summary = s.store.notes(s.m.id).enhanced
    s.store.updateMeeting(s.m.id, { transcriptionPending: false })
    s.notes.titleAfterTranscription(s.m.id)
    await until(() => expect(s.titled).toHaveBeenCalledOnce())
    expect(s.store.meeting(s.m.id)).toMatchObject({ title: 'Entrega del martes', titleSource: 'auto' })
    expect(s.store.notes(s.m.id).enhanced).toBe(summary)
  })

  it.each(['calendar', 'user', 'imported', 'auto'] as const)('no consulta al modelo para reemplazar un título previo de origen %s', async titleSource => {
    const s = setup(medical)
    const title = titleSource === 'auto' ? 'Entrega del martes' : 'Sesión'
    s.store.updateMeeting(s.m.id, { titleSource, title })
    await s.notes.writeAgain(s.m.id)
    await until(() => expect(s.queue.busy()).toBe(false))
    s.notes.recoverTitle(s.m.id)
    await until(() => expect(s.queue.busy()).toBe(false))
    expect(s.prompts.filter(isTitle)).toHaveLength(0)
    expect(s.store.meeting(s.m.id)).toMatchObject({ titleSource, title })
  })

  it.each(['Sesión', '**Título:** «SESION».', 'Reunión sin título', 'Plan con María', 'NONE', ''])(
    'pide solo el tema si el título posterior al resumen no sirve (%s)', async invalid => {
      const s = setup({ ...medical, me: 'María', reply: prompt => isTitle(prompt) ? invalid
        : prompt.startsWith('Write only a short title') ? 'Título: «Entrega del martes».' : reply(prompt) })
      s.store.updateMeeting(s.m.id, { title: 'Sesión', titleSource: 'generic' })
      s.stop(); s.transcribed()
      await until(() => expect(s.titled).toHaveBeenCalledExactlyOnceWith(s.m.id))
      expect(s.store.meeting(s.m.id)).toMatchObject({ title: 'Entrega del martes', titleSource: 'auto' })
      expect(s.prompts.at(-1)).toContain('short title in Spanish')
      expect(s.prompts.at(-1)).toContain('Entrega el martes')
      expect(s.prompts.at(-1)).not.toContain('ship tuesday')
      expect(s.prompts.filter(isTitle)).toHaveLength(1)
    })

  it.each(['generic', 'auto'] as const)('al abrir recupera una sesión ya resumida con título %s genérico una sola vez', async titleSource => {
    const s = setup(medical)
    s.store.updateMeeting(s.m.id, { title: 'Sesión', titleSource, state: 'done' })
    s.store.setNotes(s.m.id, { enhanced: 'Entrega el martes', edited: true })
    const before = s.store.notes(s.m.id)
    s.notes.view(s.m.id)
    expect(s.queue.busy()).toBe(false)
    s.notes.recoverTitle(s.m.id)
    s.notes.recoverTitle(s.m.id)
    expect(s.notes.view(s.m.id).titlePending).toBe(true)
    await until(() => expect(s.queue.busy()).toBe(false))
    s.notes.recoverTitle(s.m.id)
    expect(s.queue.busy()).toBe(false)
    expect(s.notes.view(s.m.id).titlePending).toBeUndefined()
    expect(s.prompts).toHaveLength(1)
    expect(s.prompts[0]).toContain('Entrega el martes')
    expect(s.prompts[0]).not.toContain('ship tuesday')
    expect(s.store.notes(s.m.id)).toEqual(before)
    expect(s.store.meeting(s.m.id)).toMatchObject({ title: 'Entrega del martes', titleSource: 'auto' })
    expect(s.titled).toHaveBeenCalledExactlyOnceWith(s.m.id)
  })

  it('si los dos intentos fallan, permite pedir otra sugerencia sin escribir ni sincronizar', async () => {
    let preview = false
    const s = setup({ ...medical, reply: prompt => {
      if (preview && !isTitle(prompt)) return 'Sesión de planificación del martes'
      if (isTitle(prompt)) throw new Error('temporary failure')
      return 'Sesión'
    } })
    s.store.updateMeeting(s.m.id, { title: 'Sesión', titleSource: 'generic', state: 'done' })
    s.notes.recoverTitle(s.m.id)
    await until(() => expect(s.queue.busy()).toBe(false))
    expect(s.prompts).toHaveLength(2)
    expect(s.notes.view(s.m.id).titlePending).toBeUndefined()
    preview = true
    expect(await s.notes.suggestTitle(s.m.id, 'Sesión')).toBe('Sesión de planificación del martes')
    expect(s.prompts).toHaveLength(4)
    expect(s.store.meeting(s.m.id)).toMatchObject({ title: 'Sesión', titleSource: 'generic' })
    expect(s.titled).not.toHaveBeenCalled()
  })

  it('no reemplaza el título escrito mientras se genera el segundo intento', async () => {
    const s = setup({ ...medical, reply: prompt => {
      if (isTitle(prompt)) return 'Sesión'
      s.store.updateMeeting(s.m.id, { title: 'Mi título', titleSource: 'user' })
      return 'Entrega del martes'
    } })
    s.store.updateMeeting(s.m.id, { title: 'Sesión', titleSource: 'generic', state: 'done' })
    s.notes.recoverTitle(s.m.id)
    await until(() => expect(s.queue.busy()).toBe(false))
    expect(s.prompts).toHaveLength(2)
    expect(s.titled).not.toHaveBeenCalled()
    expect(s.store.meeting(s.m.id)?.title).toBe('Mi título')
  })

  it('no inicia otro intento si se bloquea la bóveda entre consultas', async () => {
    let active = true
    const s = setup({ ...medical, canGenerateTitle: () => active, reply: () => { active = false; return 'Sesión' } })
    s.store.updateMeeting(s.m.id, { title: 'Sesión', titleSource: 'generic', state: 'done' })
    s.notes.recoverTitle(s.m.id)
    await until(() => expect(s.queue.busy()).toBe(false))
    expect(s.prompts).toHaveLength(1)
    expect(s.titled).not.toHaveBeenCalled()
  })

  it('omite sesiones ajenas, incompletas, en la papelera y sin contenido compartible al abrir', async () => {
    const patches: Partial<Meeting>[] = [{ source: 'escriba-vault' }, { source: 'escriba-live' }, { source: 'escriba-idle' },
      { source: 'import' }, { state: 'recording' }, { transcriptionPending: true }, { transcriptionAgain: true },
      { transcriptionState: 'error' }, { trashedAt: 2 }]
    for (const patch of patches) {
      const s = setup(medical)
      s.store.updateMeeting(s.m.id, { state: 'done', ...patch })
      if (patch.trashedAt) s.store.trashMeeting(s.m.id, patch.trashedAt)
      s.notes.recoverTitle(s.m.id)
      expect(s.queue.busy()).toBe(false)
      expect(s.prompts).toHaveLength(0)
    }
    const s = setup(medical)
    const empty = s.store.createMeeting({ title: 'Meeting', startedAt: 1, endedAt: 2, eventId: null, app: null, attendees: [], state: 'done' })
    s.store.setNotes(empty.id, { mine: 'Solo mis apuntes' })
    s.notes.recoverTitle(empty.id)
    await until(() => expect(s.queue.busy()).toBe(false))
    expect(s.prompts).toHaveLength(0)
  })

  it('no titula una sesión recibida aunque figure como genérica', async () => {
    const s = setup({ ...medical, source: 'escriba-vault' })
    await s.notes.writeAgain(s.m.id)
    await until(() => expect(s.queue.busy()).toBe(false))
    expect(s.prompts.filter(isTitle)).toHaveLength(0)
    expect(s.titled).not.toHaveBeenCalled()
  })

  it.each(['edición', 'sincronización', 'papelera', 'bloqueo'])('descarta una respuesta tardía ante %s', async change => {
    let active = true
    const s = setup({ ...medical, canGenerateTitle: () => active, reply: prompt => {
      if (isTitle(prompt)) {
        if (change === 'edición') s.store.updateMeeting(s.m.id, { title: 'Elegido', titleSource: 'user' })
        if (change === 'sincronización') s.store.updateMeeting(s.m.id, { title: 'Compartido' })
        if (change === 'papelera') s.store.trashMeeting(s.m.id, 5)
        if (change === 'bloqueo') active = false
      }
      return reply(prompt)
    } })
    await s.notes.writeAgain(s.m.id)
    await until(() => expect(s.queue.busy()).toBe(false))
    expect(s.prompts.filter(isTitle)).toHaveLength(1)
    expect(s.titled).not.toHaveBeenCalled()
    expect(s.store.meeting(s.m.id)?.title).toBe(change === 'edición' ? 'Elegido' : change === 'sincronización' ? 'Compartido' : 'Meeting')
  })
})

describe('Vista previa del título en Escriba Medical', () => {
  it('sugiere sin tocar el título manual, los apuntes ni el historial', async () => {
    const s = setup({ title: 'Mi título', reply: '“Plan de entrega.”' })
    s.store.setNotes(s.m.id, { enhanced: 'Entrega del proyecto', edited: true })
    const before = s.store.notes(s.m.id)
    const original = s.store.meeting(s.m.id)
    expect(await s.notes.suggestTitle(s.m.id, 'Mi título')).toBe('Plan de entrega')
    expect(s.prompts).toHaveLength(1)
    expect(s.prompts[0]).toContain('Entrega del proyecto')
    expect(s.prompts[0]).not.toContain('ship tuesday')
    expect(s.store.meeting(s.m.id)).toEqual(original)
    expect(s.store.notes(s.m.id)).toEqual(before)
    expect(s.changed).toEqual([])
  })
  it('lee la transcripción cuando falta el resumen y excluye los apuntes', async () => {
    const s = setup({ title: 'Turno', reply: 'Calendario de entrega' })
    expect(await s.notes.suggestTitle(s.m.id, 'Turno')).toBe('Calendario de entrega')
    expect(s.prompts[0]).toContain('We ship Tuesday.')
    expect(s.prompts[0]).not.toContain('ship tuesday')
    expect(s.store.notes(s.m.id).enhanced).toBeNull()
  })
  it('descarta respuestas si el título cambió durante la consulta', async () => {
    const s = setup({ title: 'Turno', reply: () => {
      s.store.updateMeeting(s.m.id, { title: 'Nueva edición' })
      return 'Calendario de entrega'
    } })
    expect(await s.notes.suggestTitle(s.m.id, 'Turno')).toBeNull()
    expect(s.store.meeting(s.m.id)?.title).toBe('Nueva edición')
    expect(await s.notes.suggestTitle(s.m.id, 'Turno')).toBeNull()
    expect(s.prompts).toHaveLength(1)
  })
  it('descarta títulos repetidos, vacíos o con el nombre del titular', async () => {
    for (const reply of ['Turno', '  ', 'None', 'Plan con María']) {
      const s = setup({ title: 'Turno', me: 'María', reply })
      expect(await s.notes.suggestTitle(s.m.id, 'Turno')).toBeNull()
    }
  })
  it('omite sesiones en curso, en la papelera o pendientes de transcripción', async () => {
    for (const patch of [{ state: 'recording' as const }, { trashedAt: 2 }, { transcriptionPending: true }]) {
      const s = setup({ title: 'Turno', reply: 'Otro título' })
      if (patch.trashedAt) s.store.trashMeeting(s.m.id, patch.trashedAt)
      else s.store.updateMeeting(s.m.id, patch)
      expect(await s.notes.suggestTitle(s.m.id, 'Turno')).toBeNull()
      expect(s.prompts).toHaveLength(0)
    }
  })
})
