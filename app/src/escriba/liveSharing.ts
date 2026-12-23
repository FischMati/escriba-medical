import { createHash } from 'node:crypto'
import type { Store } from './medicalStore'
import type { EscribaNativeBridge } from './bridge'
import type { SessionPlans } from './sessionPlans'

type Stream = {
  cursor: number | null
  close?: { at: number; partial: boolean }
  dirty: boolean
}

type Saved = { id: number; startMs: number; endMs: number; speaker: string | null; text: string }

/**
 * The only source for outbound words is the durable, visible transcript.
 * The SQL row id follows insertion order even when the two tracks finish out of
 * order. A cursor only advances after Rust commits both signatures and outbox.
 * On reopen or close, reconcile the whole transcript by content instead.
 */
export class LiveSharing {
  private streams = new Map<string, Stream>()
  private recovered = false

  constructor(
    private store: Store,
    private bridge: () => EscribaNativeBridge,
    private plans: SessionPlans,
  ) {}

  recover() {
    if (this.recovered) return
    for (const id of this.bridge().syncOpenLiveIds()) {
      if (this.streams.has(id)) continue
      const m = this.store.meeting(id)
      if (!m || m.state === 'prepared') continue
      const stream: Stream = { cursor: null, dirty: true }
      // markInterrupted runs before we open the sync service. Never leave a
      // recipient waiting indefinitely after a crash or an interrupted stop.
      if (m.state !== 'recording') stream.close = { at: m.endedAt ?? Date.now(), partial: true }
      this.streams.set(id, stream)
    }
    this.recovered = true
  }

  start(id: string, recipients: string[]) {
    const m = this.store.meeting(id)
    if (!m || m.state !== 'recording' || m.trashedAt != null || m.source === 'escriba-live') {
      throw new Error('Primero iniciá la grabación.')
    }
    // ASR also sets transcriptionPending while listening in live mode.
    if (m.transcriptionDeferred) {
      throw new Error('Esta sesión se transcribe después de grabar. Elegí «Al terminar».')
    }
    if (!recipients.length || recipients.some(c => !c || typeof c !== 'string') ||
        new Set(recipients).size !== recipients.length) throw new Error('Revisá el contacto.')
    const plan = this.plans.planned(id)
    if (plan && (recipients.length !== 1 || recipients[0] !== plan)) {
      throw new Error('Cancelá el envío pendiente antes de elegir otro contacto.')
    }
    const bridge = this.bridge()
    const contacts = bridge.contactsList()
    if (recipients.some(id => !contacts.some(c => c.id === id && c.status === 'active'))) {
      throw new Error('Solo podés compartir con un contacto vinculado.')
    }
    if (this.streams.get(id)?.close) throw new Error('Esperá a que termine el envío anterior.')
    // Native code also checks ownership and the *exact* existing recipient set.
    bridge.syncBeginLive(id, m.title || 'Sesión', m.language || 'es', m.startedAt, recipients)
    this.streams.set(id, { cursor: null, dirty: true })
    if (plan) this.plans.plan(id, null)
  }

  has(id: string) { return this.streams.has(id) }
  get active() { return this.streams.size > 0 }

  saved(id: string) {
    const stream = this.streams.get(id)
    if (stream) stream.dirty = true
    return !!stream
  }

  finish(id: string, partial = false) {
    const stream = this.streams.get(id)
    if (!stream) return false
    const meeting = this.store.meeting(id)
    if (!meeting || meeting.state === 'recording') return false
    stream.close = { at: meeting.endedAt ?? Date.now(), partial }
    stream.dirty = true
    return true
  }

  flush(): { closed: string[]; failed: boolean } {
    this.recover()
    const closed: string[] = []
    let failed = false
    for (const [id, stream] of this.streams) {
      if (!stream.dirty) continue
      try {
        const m = this.store.meeting(id)
        if (!m) { this.streams.delete(id); continue }
        const snapshot = stream.cursor == null || !!stream.close
        const rows = m.trashedAt != null ? [] : this.store.db.prepare(`
          SELECT id, start_ms AS startMs, end_ms AS endMs, text,
            COALESCE(NULLIF(speaker, ''), CASE WHEN track='me' THEN 'me' END) AS speaker
          FROM segments WHERE meeting_id=? AND hidden=0 AND id>? ORDER BY id
        `).all(id, snapshot ? 0 : stream.cursor!) as Saved[]
        // ASR can settle both tracks in the opposite order during the same
        // tick. Sign in timeline order, but advance by insertion order.
        const newest = rows.at(-1)?.id
        if (rows.length > 1) rows.sort((a, b) => a.startMs - b.startMs || a.id - b.id)
        if (rows.length || stream.close) {
          // A microphone echo can be detected after a visible line has already
          // been sent. Match only signed copies on close, never send hidden words.
          const echoes = stream.close && m.trashedAt == null ? this.store.db.prepare(`
            SELECT start_ms AS startMs, end_ms AS endMs, text FROM segments
            WHERE meeting_id=? AND track='me' AND hidden=1
          `).all(id) as Pick<Saved, 'startMs' | 'endMs' | 'text'>[] : []
          const tags = echoes.map(s => [s.startMs, s.endMs, [...createHash('sha256').update(s.text.trim()).digest()]])
          this.bridge().syncLiveTranscript(id, JSON.stringify(rows), snapshot, stream.close?.at ?? null, stream.close?.partial ?? false,
            tags.length ? JSON.stringify(tags) : undefined)
        }
        if (stream.close) {
          this.streams.delete(id)
          closed.push(id)
        } else {
          stream.cursor = newest ?? stream.cursor ?? 0
          stream.dirty = false
        }
      } catch {
        // A final snapshot also covers a commit whose return value was lost.
        stream.cursor = null
        failed = true
      }
    }
    return { closed, failed }
  }
}
