import { incomingTranscriptOpen } from '../../escriba/incoming'
import { missingSessionTitle, sessionTitleKind, type MedicalNoteView } from '../../escriba/sessionTitle'
import { tidyNextSteps } from '../../escriba/nextSteps'
import { attendeeMembership as stamp, sameAttendeeMembership } from '../../shared/people'
import type { Meeting, Store } from '../store'
import type { NotesModel } from './model'
import type { NoteSaveResult, NoteSide, NoteStatus, NoteView } from '../../shared/types'
import { cleanTitle, enhance, languageName, titlePrompt, topicTitlePrompt, type Llm, type PartSummary } from './enhance'
import { meetingWords } from '../vocab'
import type { Queue } from './queue'

/** The notes wait for the transcript and the names from the call, but never longer than this for the names */
export const NAMES_WAIT_MS = 60_000
/** people changed after the notes were written: they are written again once no more changes came for this long */
export const PEOPLE_REWRITE_MS = 3000
/** Reject oversized notes without silently discarding any accepted editor text. */
export const NOTES_MAX = 2_000_000
/** the draft goes to the window at most this often while it is written */
const DRAFT_EVERY_MS = 50

/**
 * Enhanced notes for each meeting: written after it stops (once its transcript and the names from the call are in), through
 * the one model queue, streamed to the window as they are written, then saved. "Write again" goes the same way.
 */
export function hookNotes(p: {
  store: Pick<Store, 'meeting' | 'notes' | 'setNotes' | 'writtenWith' | 'setWrittenWith' | 'attendeeNoticeDismissed' | 'setDismissedAttendees' | 'segments' | 'updateMeeting' | 'unenhancedMeetings'>
  queue: Queue
  model: Pick<NotesModel, 'llm'> & Partial<Pick<NotesModel, 'needsLoad'>>
  /** Windows and Linux: say when the notes wait for the model to load (a Mac shows what it always did) */
  showLoading?: boolean
  /** Medical sessions keep Mis notas private and only generate missing titles. */
  privateNotes?: boolean
  /** Check the unlocked vault and license again before publishing the result. */
  canGenerateTitle?: () => boolean
  /** the recording's files and transcript are final */
  transcribed: (id: string) => Promise<void>
  /** the names from the call are on its lines (callNames) */
  named?: (id: string) => Promise<void>
  /**
   * the other voices are told apart and named (voices/), once the meeting is finished: after the call's names. It
   * resolves by itself when that takes too long (voices.forSummary); failing, the notes are written all the same
   */
  voiced?: (id: string) => Promise<void>
  /** the language most of the meeting was in, when the transcription knows it */
  language: (id: string) => string | null
  /** read when writing, so regenerations use the current default */
  summaryLanguage?: () => string
  onStop: (fn: (m: Meeting) => void) => unknown
  /** a meeting's notes changed: status, draft or saved text */
  send: (v: NoteView) => void
  /** the meeting's own row changed (it is done) */
  changed: (id: string) => void
  titled?: (id: string) => void
  summarized?: (id: string) => void
  namesWaitMs?: number
  /** a long meeting's parts summarised while it was recorded (readAhead.ts) */
  earlier?: (id: string) => PartSummary[]
  peopleRewriteMs?: number
  /** the person's own name, so the invite's other person is known */
  me?: () => string
}) {
  const pendingTitles = new Set<string>()
  const stopped = new Set<string>()
  const stopping = new Map<string, Promise<void>>()
  const resuming = new Map<string, object>()
  const live = new Map<string, { status: NoteStatus; draft: string; part?: { part: number; of: number }; step?: NoteView['step'] }>()
  /** a rewrite for new people, waiting for the changes to settle */
  const rewriteTimers = new Map<string, NodeJS.Timeout>()
  const rewriting = new Set<string>()
  /** who the notes had before a rewrite swapped new ones in: put back if the open note kept its own edits instead */
  const writingPeople = new Map<string, { stamp: string }>()
  const stampBefore = new Map<string, string | null>()
  /** Latest editor revisions. Failed text survives route changes and renderer recreation, until saved or explicitly discarded. */
  const edits = new Map<string, Partial<Record<NoteSide, NoteSaveResult & { text?: string }>>>()
  const currentNotes = (id: string) => {
    const saved = p.store.notes(id), pending = edits.get(id)
    return { ...saved, mine: pending?.mine?.text ?? saved.mine, enhanced: pending?.enhanced?.text ?? saved.enhanced,
      edited: pending?.enhanced?.text !== undefined || saved.edited }
  }

  /** the notes were written with other people than the meeting has now (not known for notes older than this) */
  const changedMembership = (id: string) => {
    const was = p.store.writtenWith(id)
    if (was == null) return null
    const current = stamp(p.store.meeting(id)?.attendees ?? [])
    return sameAttendeeMembership(was, current) ? null : current
  }

  /** out of date, unless they are being written again on their own right now (then no hint) */
  const view = (id: string): MedicalNoteView => {
    const n = currentNotes(id)
    const l = live.get(id)
    const saved = edits.get(id)
    const saves = saved && Object.fromEntries(Object.entries(saved).map(([side, edit]) => [side, { revision: edit.revision, status: edit.status, ...(edit.reason ? { reason: edit.reason } : {}) }]))
    const membership = n.enhanced != null && !rewriteTimers.has(id) && !rewriting.has(id) ? changedMembership(id) : null
    return { meetingId: id, ...(pendingTitles.has(id) ? { titlePending: true } : {}), mine: n.mine, enhanced: n.enhanced, edited: n.edited, status: l?.status ?? (n.enhanced != null ? 'done' : 'idle'), draft: l?.draft ?? '', peopleChanged: membership != null && !p.store.attendeeNoticeDismissed(id, membership), ...(l?.part ? { part: l.part } : {}), ...(l?.step ? { step: l.step } : {}), ...(saves ? { saves } : {}) }
  }
  const set = (id: string, status: NoteStatus, draft = '', part?: { part: number; of: number }, step?: NoteView['step']) => { live.set(id, { status, draft, part, step }); p.send(view(id)) }

  const saveEdit = (id: string, side: NoteSide, md: string, revision?: number, extra?: Pick<NoteView, 'mineFrom'>): NoteSaveResult => {
    const sides = edits.get(id) ?? {}, previous = sides[side]
    const rev = revision ?? (previous?.revision ?? 0) + 1
    // A delayed request/acknowledgement cannot replace a newer edit.
    if (previous && rev < previous.revision) return { revision: rev, status: 'failed', retained: false }
    if (previous?.revision === rev && previous.status === 'saved') return { revision: rev, status: 'saved' }
    const edit: NoteSaveResult & { text?: string } = { revision: rev, status: 'failed', text: md }
    sides[side] = edit
    edits.set(id, sides)
    try {
      if (!p.store.meeting(id)) { delete sides[side]; if (!Object.keys(sides).length) edits.delete(id); return { revision: rev, status: 'failed', retained: false } }
      // A draft arriving during generation is retained rather than silently ignored.
      if (md.length > NOTES_MAX) edit.reason = 'too-long'
      else if (side !== 'enhanced' || live.get(id)?.status !== 'writing') {
        p.store.setNotes(id, side === 'mine' ? { mine: md } : { enhanced: md, edited: true })
        edit.status = 'saved'; delete edit.text
      }
    } catch (e) { console.error('note edit was not saved; kept for retry', id, side, e) }
    try { p.send({ ...view(id), ...(edit.status === 'saved' ? extra : {}) }) } catch (e) { console.error('could not refresh the note after saving', id, e) }
    return { revision: rev, status: edit.status, ...(edit.status === 'failed' ? { retained: true, ...(edit.reason ? { reason: edit.reason } : {}) } : {}) }
  }
  const retryDrafts = (onlyId?: string): boolean => {
    let saved = true
    for (const [id, sides] of edits) {
      if (onlyId && id !== onlyId) continue
      for (const side of ['mine', 'enhanced'] as const) {
        const edit = sides[side]
        if (edit?.text !== undefined && saveEdit(id, side, edit.text, edit.revision).status !== 'saved') saved = false
      }
    }
    return saved
  }

  // In Medical, once a session has a title it stays stable across rewrites,
  // new speaker labels and resumed recordings.
  const retitle = (m: Meeting) => p.privateNotes ? sessionTitleKind(m) === 'placeholder'
    : m.titleSource === 'generic' || m.titleSource === 'auto'

  /**
   * quiet: written again for new people, out of sight. The notes on screen stay as they are until the new ones are done,
   * then change all at once (never if the person edited them meanwhile).
   */
  const write = async (id: string, signal: AbortSignal, quiet = false, note?: string) => {
    const m = p.store.meeting(id)
    if (!m || m.state === 'recording' || incomingTranscriptOpen(m.source) || resuming.has(id)) return
    const was = currentNotes(id)
    const mine = p.privateNotes ? '' : was.mine
    const segments = p.store.segments(id)
    // nothing said and nothing typed: there is nothing to write up
    if (!segments.length && !mine.trim()) { if (!quiet) finish(m, 'empty'); return }
    // still "getting ready" while the model loads: "writing" comes with the first words (or a long meeting's first part)
    // the people the prompt is built with: a change while writing then still marks these notes as out of date
    const used = { stamp: stamp(m.attendees) }
    writingPeople.set(id, used)
    const language = m.language ?? p.language(id)
    let draft = '', last = 0, timer: NodeJS.Timeout | undefined
    let modelReady = false
    // blank lines would show as empty paragraphs while streaming, then vanish once tidied: never shown
    const flush = () => { timer = undefined; last = Date.now(); if (!signal.aborted) set(id, 'writing', draft.replace(/\n[ \t]*(?=\n)/g, '')) }
    try {
      console.info('NOTES', `writing the notes of ${id}`)
      if (!quiet && p.showLoading && p.model.needsLoad?.()) set(id, 'waiting', '', undefined, 'loading')
      const llm = await p.model.llm(signal)
      signal.throwIfAborted()
      modelReady = true
      if (!quiet && live.get(id)?.step) set(id, 'waiting')
      let askTitle: ((llm: Llm) => Promise<string>) | undefined
      const md = tidyNextSteps(await enhance({ signal, meeting: m, mine, segments, language, note, summaryLanguage: p.summaryLanguage?.(), me: p.me?.(), words: meetingWords(m, segments), ...(retitle(m) ? { titleLater: (ask) => { askTitle = ask } } : {}) }, llm, (t) => {
        if (quiet || signal.aborted) return
        draft += t
        if (timer) return
        const wait = DRAFT_EVERY_MS - (Date.now() - last)
        if (wait <= 0) flush(); else timer = setTimeout(flush, wait)
      }, (part, of) => { if (!signal.aborted && !quiet) set(id, 'writing', '', { part, of }) }, p.earlier?.(id)))
      if (timer) clearTimeout(timer)
      if (quiet) {
        // stopped for a recording: the queue runs it again. Edited (or written again by hand) meanwhile: theirs stands
        const now = currentNotes(id)
        if (signal.aborted || live.has(id)) return
        if (now.edited || now.enhanced !== was.enhanced) { queueTitle(id); return }
        stampBefore.set(id, p.store.writtenWith(id))
        p.store.setNotes(id, { enhanced: md, edited: false })
        p.store.setWrittenWith(id, used.stamp)
        p.send({ ...view(id), rewrittenFrom: was.enhanced ?? '' })
        queueTitle(id, askTitle, m.attendees)
        p.summarized?.(id)
        return
      }
      signal.throwIfAborted()
      // the person's own notes stay as they typed them, even if they typed on while this was written
      p.store.setNotes(id, { enhanced: md, edited: false })
      p.store.setWrittenWith(id, used.stamp)
      finish(m, 'done')
      queueTitle(id, askTitle, m.attendees)
      p.summarized?.(id)
    } catch (e) {
      if (timer) clearTimeout(timer)
      if (quiet) { if (!signal.aborted) console.error('writing the notes again for new people failed', id, e); throw e }
      // stopped for a recording: it runs again after
      if (signal.aborted) { if (!stopped.has(id)) set(id, 'waiting'); throw e }
      console.error('writing the notes failed', id, e)
      set(id, 'failed')
      // A long summary may fail even though a short title fits. Don't retry
      // loading a missing model, and keep the summary failure visible.
      if (p.privateNotes && modelReady && !was.enhanced && !m.transcriptionPending) queueTitle(id)
      throw e
    } finally { if (writingPeople.get(id) === used) writingPeople.delete(id) }
  }

  // Medical previews and title-only jobs sample the same shareable text.
  function titleContext(id: string, shareable: boolean) {
    const n = currentNotes(id)
    if (!shareable) return (n.enhanced ?? n.mine).slice(0, 6000).trim()
    const text = n.enhanced?.trim() || p.store.segments(id).map(line => line.text.trim()).filter(Boolean).join('\n')
    return text.length <= 6000 ? text : [0, .5, 1].map(ratio => {
      const start = Math.floor((text.length - 1980) * ratio)
      return text.slice(start, start + 1980)
    }).join('\n…\n')
  }

  async function titleFromContext(llm: Llm, m: Meeting, context: string, shareable: boolean) {
    const me = p.me?.() ?? ''
    const preference = p.summaryLanguage?.()
    // A refresh from older notes follows their own language.
    const lang = !shareable && preference ? '' : languageName(preference || m.language || p.language(m.id))
    const raw = await llm.chat(titlePrompt(lang, me, m.attendees) + '\n\nNotes:\n' + context,
      () => {}, { maxTokens: 40, temperature: 0.3 })
    return cleanTitle(raw, me)
  }

  // A rejected answer is not a title. Retry once using just the topic and a
  // bounded excerpt, without continuing the original conversation with the model.
  async function medicalTitle(llm: Llm, m: Meeting, valid: () => boolean,
    ask: () => Promise<string>, context?: string) {
    const useful = (title: string) => !missingSessionTitle(title) && title !== m.title
    let first = ''
    try { first = await ask() } catch {
      if (!valid()) return ''
      console.warn('Title request failed, retrying with a short excerpt', m.id)
    }
    if (useful(first)) return first
    if (!valid()) return ''
    const text = context ?? titleContext(m.id, true)
    if (!text) return ''
    const lang = languageName(p.summaryLanguage?.() || m.language || p.language(m.id))
    const raw = await llm.chat(topicTitlePrompt(lang) + '\n\nText:\n' + text,
      () => {}, { maxTokens: 40, temperature: 0.2 })
    const second = cleanTitle(raw, p.me?.() ?? '')
    return useful(second) ? second : ''
  }

  /**
   * A title from the notes just saved, for a meeting whose title is generic (or was made from earlier notes): a job of
   * its own, so one stopped for a recording asks again later and never writes the notes again.
   */
  const queueTitle = (id: string, ask?: (llm: Llm) => Promise<string>, people?: Meeting['attendees']) => {
    const original = p.store.meeting(id)
    if (!original || !retitle(original) || pendingTitles.has(id)) return
    if (!ask && !p.privateNotes && original.titleSource !== 'auto') return
    if (p.privateNotes) {
      pendingTitles.add(id)
      p.send(view(id))
    }
    const attendees = JSON.stringify(people ?? original.attendees)
    const current = () => {
      const m = p.store.meeting(id)
      return m && (m.state === 'stopped' || m.state === 'done') && !resuming.has(id) && m.trashedAt == null
        && !incomingTranscriptOpen(m.source) && !m.transcriptionPending && retitle(m)
        && m.title === original.title && m.titleSource === original.titleSource
        && JSON.stringify(m.attendees) === attendees ? m : undefined
    }
    void p.queue.enqueue(async (signal) => {
      if (p.canGenerateTitle?.() === false || !current()) return
      const context = ask ? '' : titleContext(id, !!p.privateNotes)
      if (!ask && !context) return
      const llm = await p.model.llm(signal), m = current()
      const valid = () => !signal.aborted && p.canGenerateTitle?.() !== false && !!current()
      if (!m || !valid()) return
      const first = async () => ask ? cleanTitle(await ask(llm), p.me?.() ?? '') : titleFromContext(llm, m, context, !!p.privateNotes)
      const t = p.privateNotes ? await medicalTitle(llm, m, valid, first, ask ? undefined : context) : await first()
      // renamed or people changed while it was asked for: discard the obsolete answer.
      if (!t || t === original.title || !valid()) return
      p.store.updateMeeting(id, { title: t, titleSource: 'auto' })
      p.titled?.(id)
      p.changed(id)
    }, 'enhance', id).finally(() => {
      if (pendingTitles.delete(id) && p.canGenerateTitle?.() !== false && p.store.meeting(id)) p.send(view(id))
    }).catch(() => {})
  }

  /** wait for something, but never longer than this */
  const upTo = async (wait: Promise<void>, ms: number) => {
    let timer: NodeJS.Timeout | undefined
    await Promise.race([wait.catch(() => {}), new Promise<void>((r) => { timer = setTimeout(r, ms) })])
    clearTimeout(timer)
  }

  const finish = (m: Meeting, status: NoteStatus) => {
    if (m.state === 'stopped') { p.store.updateMeeting(m.id, { state: 'done' }); p.changed(m.id) }
    live.delete(m.id)
    if (status === 'empty') live.set(m.id, { status, draft: '' })
    p.send(view(m.id))
  }

  const queueWrite = (id: string, note?: string, allowPartial = false) => {
    const meeting = p.store.meeting(id)
    if (incomingTranscriptOpen(meeting?.source)) return Promise.resolve()
    if (meeting?.transcriptionPending && (meeting.transcriptionDeferred || meeting.transcriptionState || meeting.source==='audio-file') && !allowPartial) {
      // The saved recording finishes this transcript and asks for the notes then (Yogurt 648f7e3b): the placeholder of
      // Stop goes now, or writeAgain takes it for a summary under way.
      if (live.get(id)?.status === 'waiting') { live.delete(id); p.send(view(id)) }
      return Promise.resolve()
    }
    console.info('NOTES', `queued the notes of ${id}`)
    stopped.delete(id)
    set(id, 'waiting')
    return p.queue.enqueue((signal) => write(id, signal, false, note), 'enhance', id).catch(() => {})
  }

  /** each meeting's notes after it stopped, until they are written */
  const afterStop = new Map<string, Promise<void>>()
  p.onStop((m) => {
    // The saved recording queues its notes when the full transcript is ready.
    if (m.transcriptionDeferred || (m.summaryManual && (!p.privateNotes || !retitle(m)))) return
    stopped.delete(m.id)
    // "Transcribing…" until the summary is queued (queueWrite), then Summarizing
    if (!m.summaryManual) set(m.id, 'waiting', '', undefined, 'transcribing')
    const done = Promise.resolve().then(async () => {
      await p.transcribed(m.id)
      if (m.summaryManual) {
        if (afterStop.get(m.id) === done && !resuming.has(m.id)) queueTitle(m.id)
        return
      }
      // the names from the call are quick; a stuck pass never holds the notes back for long
      if (p.named) await upTo(p.named(m.id), p.namesWaitMs ?? NAMES_WAIT_MS)
      // then who is who by voice, so the summary is written with them (resumed meanwhile: it waits for the next stop)
      if (p.voiced && !resuming.has(m.id) && afterStop.get(m.id) === done) await Promise.resolve().then(() => p.voiced!(m.id)).catch((e) => console.error('telling the voices apart failed; the notes are written without them', e))
      if (!resuming.has(m.id) && afterStop.get(m.id) === done) await queueWrite(m.id)
    }).catch((e) => console.error('notes after the meeting failed', e)).finally(() => { if (afterStop.get(m.id) === done) afterStop.delete(m.id) })
    afterStop.set(m.id, done)
  })

  // La vista previa usa la misma cola local que el resumen. Nunca escribe ni sincroniza.
  async function suggestTitle(id: string, expected: string): Promise<string | null> {
    const eligible = () => {
      const m = p.store.meeting(id)
      const status = live.get(id)?.status
      return m && !incomingTranscriptOpen(m.source) && (m.state === 'done' || m.state === 'stopped') && m.trashedAt == null
        && sessionTitleKind(m) !== 'generated' && m.title === expected && !m.transcriptionPending && !resuming.has(id)
        && !pendingTitles.has(id) && p.canGenerateTitle?.() !== false
        && status !== 'waiting' && status !== 'writing' ? m : null
    }
    if (!eligible()) return null
    let suggestion: string | null = null
    await p.queue.enqueue(async signal => {
      const m = eligible()
      if (!m || signal.aborted) return
      const context = titleContext(id, true)
      if (!context) return
      const llm = await p.model.llm(signal)
      const valid = () => !signal.aborted && !!eligible()
      if (!valid()) return
      const title = await medicalTitle(llm, m, valid, () => titleFromContext(llm, m, context, true), context)
      if (valid() && title) suggestion = title
    }, 'enhance', id)
    return suggestion
  }

  const notes = {
    view,
    suggestTitle,
    // Opening a finished Medical note can repair a missed title without
    // rewriting its summary or scanning other sessions on vault unlock.
    recoverTitle(id: string) {
      if (!p.privateNotes || pendingTitles.has(id) || afterStop.has(id) || resuming.has(id) || stopped.has(id)
        || rewriting.has(id) || rewriteTimers.has(id) || ['waiting', 'writing'].includes(live.get(id)?.status ?? '')) return
      const m = p.store.meeting(id)
      if (!m || !retitle(m) || m.trashedAt != null || incomingTranscriptOpen(m.source) || m.transcriptionPending
        || m.transcriptionAgain || (m.transcriptionState && m.transcriptionState !== 'done')
        || (m.state !== 'done' && !(m.state === 'stopped' && m.summaryManual))) return
      if (p.canGenerateTitle?.() !== false) queueTitle(id)
    },
    // No summary follows a saved transcript if it is manual or already present.
    titleAfterTranscription(id: string) {
      if (p.privateNotes) queueTitle(id)
    },
    dismissPeopleChange(id: string, membership: string) {
      if (changedMembership(id) === membership) p.store.setDismissedAttendees(id, membership)
      p.send(view(id))
    },
    /** A user stop is final; queue preemption for a recording still resumes later. */
    stop(id: string): Promise<void> {
      const pending = stopping.get(id)
      if (pending) return pending
      if (!['waiting', 'writing'].includes(live.get(id)?.status ?? '')) return Promise.resolve()
      stopped.add(id)
      afterStop.delete(id)
      const m = p.store.meeting(id)
      if (m?.state === 'stopped') { p.store.updateMeeting(id, { state: 'done' }); p.changed(id) }
      set(id, 'stopped')
      const settled = p.queue.cancelAnalysis(id, 'enhance').finally(() => { stopping.delete(id) })
      stopping.set(id, settled)
      return settled
    },
    /** Hold obsolete analysis while a finished note is prepared for another recording session. */
    suspendForResume(id: string) {
      const token = {}, restore = live.get(id)?.status === 'waiting' || live.get(id)?.status === 'writing' || rewriteTimers.has(id) || rewriting.has(id)
      const restoreTitle = !restore && (pendingTitles.has(id) || (afterStop.has(id) && p.store.meeting(id)?.summaryManual))
      resuming.set(id, token)
      clearTimeout(rewriteTimers.get(id)); rewriteTimers.delete(id)
      const settled = (async () => {
        await p.queue.cancelAnalysis(id)
        await afterStop.get(id)
        // Final read-ahead may have queued after transcription settled.
        await p.queue.cancelAnalysis(id)
        if (resuming.get(id) === token) { live.delete(id); p.send(view(id)) }
      })()
      return { settled, release(restart: boolean) {
        if (resuming.get(id) !== token) return
        resuming.delete(id)
        if (!restart || afterStop.has(id)) return
        if (restoreTitle) queueTitle(id)
        else if (restore) { live.delete(id); void queueWrite(id) }
      } }
    },
    /** the lines changed (echo lines shown again): the window hears the notes again */
    refresh(id: string) { p.send(view(id)) },
    /** resolves when the notes after the meeting are written (or failed); undefined when none are on the way */
    renamed(id: string, before: Meeting['attendees'], after: Meeting['attendees']) {
      const used = writingPeople.get(id)
      if (used?.stamp === stamp(before)) used.stamp = stamp(after)
      notes.applyPeople(id)
    },
    written: (id: string): Promise<void> | undefined => afterStop.get(id),
    /**
     * People added or removed after the notes were written (by hand, or seen in the call): unedited notes are written
     * again on their own, once the changes settle, out of sight. Edited notes keep the "People changed" hint instead.
     */
    applyPeople(id: string, retitle = true) {
      if (p.store.meeting(id)?.summaryManual) { p.send(view(id)); return }
      const refreshTitle = retitle || rewriteTimers.has(id)
      clearTimeout(rewriteTimers.get(id)); rewriteTimers.delete(id)
      const due = () => { const n = currentNotes(id); return !resuming.has(id) && p.store.meeting(id)?.state !== 'recording' && n.enhanced != null && !n.edited && !live.has(id) && !rewriting.has(id) && changedMembership(id) != null }
      const titleDue = () => !p.privateNotes && refreshTitle && !resuming.has(id) && p.store.meeting(id)?.state !== 'recording' && p.store.meeting(id)?.titleSource === 'auto'
      if (!due() && !titleDue()) { p.send(view(id)); return }
      rewriteTimers.set(id, setTimeout(() => {
        rewriteTimers.delete(id)
        // edited meanwhile: the hint shows instead
        if (!due()) { if (titleDue()) queueTitle(id); p.send(view(id)); return }
        rewriting.add(id)
        // people that changed while it was written get one more go
        p.queue.enqueue((signal) => write(id, signal, true), 'enhance', id).catch(() => {}).finally(() => { rewriting.delete(id); notes.applyPeople(id, false) })
      }, p.peopleRewriteMs ?? PEOPLE_REWRITE_MS))
      p.send(view(id))
    },
    /** the open note kept its unsaved edits over a rewrite: those were written with the old people, so the hint comes back */
    keptEdits(id: string) {
      if (!stampBefore.has(id)) return
      p.store.setWrittenWith(id, stampBefore.get(id)!)
      stampBefore.delete(id)
      p.send(view(id))
    },
    /**
     * Another app (MCP) replaces a side. It leaves the editor's revisions alone, so the next keystroke still saves, and
     * never overwrites an edit not saved yet or a summary being written.
     */
    replace(id: string, side: NoteSide, md: string): 'saved' | 'busy' | 'too-long' | 'failed' {
      if (!p.store.meeting(id)) return 'failed'
      if (md.length > NOTES_MAX) return 'too-long'
      const status = live.get(id)?.status
      if (edits.get(id)?.[side]?.text !== undefined || (side === 'enhanced' && (status === 'waiting' || status === 'writing'))) return 'busy'
      const from = currentNotes(id)[side] ?? ''
      try { p.store.setNotes(id, side === 'mine' ? { mine: md } : { enhanced: md, edited: true }) } catch (e) { console.error('notes from another app were not saved', id, side, e); return 'failed' }
      p.send({ ...view(id), replaced: { side, from } })
      return 'saved'
    },
    setMine: (id: string, md: string, revision?: number) => saveEdit(id, 'mine', md, revision),
    /** My notes from the iPhone: a new revision, and an open editor hears what they replaced so it can take them */
    phoneMine: (id: string, md: string) => saveEdit(id, 'mine', md, undefined, { mineFrom: currentNotes(id).mine }),
    setEnhanced: (id: string, md: string, revision?: number) => saveEdit(id, 'enhanced', md, revision),
    retryDrafts,
    pendingDraftId: () => [...edits].find(([, sides]) => Object.values(sides).some((v) => v.text !== undefined))?.[0],
    forgetDrafts: (id: string) => { edits.delete(id) },
    /** "Write again": the same job, now (after anything already waiting) */
    async writeAgain(id: string, note?: string, allowPartial = false) {
      const pending = stopping.get(id)
      if (pending) await pending
      if (resuming.has(id) || p.store.meeting(id)?.state === 'recording') return Promise.resolve()
      if (!retryDrafts(id)) return Promise.resolve()
      const s = live.get(id)?.status
      if (s === 'waiting' || s === 'writing') return Promise.resolve()
      return queueWrite(id, note, allowPartial)
    },
    /** at launch: meetings a quit or crash left without notes get them now, one at a time */
    recover() {
      for (const m of p.store.unenhancedMeetings()) if (!m.summaryManual && !live.has(m.id) && !resuming.has(m.id)) void queueWrite(m.id)
    },
  }
  return notes
}
export type Notes = ReturnType<typeof hookNotes>
