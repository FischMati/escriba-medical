import type { Store } from '../main/store'
import type { EscribaNativeBridge, LegacyMeetingExport } from './bridge'

const INACTIVE_MS = 5 * 60_000

type Request = { meeting_id: string; contact_id: string; previous_title: string; title: string }
type Planned = { meeting_id: string; contact_id: string }

/** Las decisiones se guardan en la base cifrada, asociadas a una sola sesión.
 * La lista de asistentes y los nombres de las voces nunca otorgan acceso. */
export class SessionPlans {
  constructor(private store: Store, private bridge: () => EscribaNativeBridge) {
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS medical_incoming (
        meeting_id TEXT PRIMARY KEY REFERENCES meetings(id) ON DELETE CASCADE,
        last_update INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS medical_plans (
        meeting_id TEXT PRIMARY KEY REFERENCES meetings(id) ON DELETE CASCADE,
        contact_id TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS medical_pending_titles (
        meeting_id TEXT PRIMARY KEY REFERENCES meetings(id) ON DELETE CASCADE,
        contact_id TEXT NOT NULL, previous_title TEXT NOT NULL, title TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS medical_title_sent (
        meeting_id TEXT PRIMARY KEY REFERENCES medical_pending_titles(meeting_id) ON DELETE CASCADE,
        sent_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS medical_voice_review (
        meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE, seq INTEGER NOT NULL,
        assigned TEXT NOT NULL, original TEXT NOT NULL, PRIMARY KEY(meeting_id,seq)
      );
      CREATE TABLE IF NOT EXISTS medical_cuts (
        meeting_id TEXT PRIMARY KEY REFERENCES meetings(id) ON DELETE CASCADE, cuts TEXT NOT NULL
      );
    `)
  }

  /** Qué parte del audio se llevó cada corte. La bóveda olvida una sesión borrada, pero su copia de seguridad trae el audio entero. */
  keepCuts(id: string, cuts: NonNullable<LegacyMeetingExport['cuts']>) {
    this.store.db.prepare('INSERT OR REPLACE INTO medical_cuts VALUES (?,?)').run(id, JSON.stringify(cuts))
  }

  // Silence cannot tell us whether the recorder is still there. Retire
  // the live indicator, never synthesize a signed close. Resume on new data.
  incomingSource(id: string, recording: boolean, changed: boolean, now = Date.now()) {
    const db = this.store.db
    if (!recording) {
      db.prepare('DELETE FROM medical_incoming WHERE meeting_id=?').run(id)
      return 'escriba-vault'
    }
    const last = db.prepare('SELECT last_update FROM medical_incoming WHERE meeting_id=?').get(id)
    if (changed || !last) {
      db.prepare('INSERT OR REPLACE INTO medical_incoming VALUES (?,?)').run(id, now)
      return 'escriba-live'
    }
    return now - Number(last.last_update) >= INACTIVE_MS ? 'escriba-idle' : 'escriba-live'
  }

  expireIncoming(now = Date.now()) {
    const rows = this.store.db.prepare(`SELECT meeting_id FROM medical_incoming
      JOIN meetings ON meetings.id=meeting_id WHERE source='escriba-live' AND last_update<=?`).all(now - INACTIVE_MS)
    for (const row of rows) this.store.updateMeeting(String(row.meeting_id), { source: 'escriba-idle' })
    return rows.length > 0
  }

  private active(id: string) {
    return this.bridge().contactsList().some(c => c.id === id && c.status === 'active')
  }

  planned(id: string): string | null {
    const row = this.store.db.prepare('SELECT contact_id FROM medical_plans WHERE meeting_id=?').get(id)
    return row ? String(row.contact_id) : null
  }

  plan(id: string, contact: string | null) {
    const m = this.store.meeting(id)
    if (!m || m.trashedAt != null) throw new Error('No se encontró la sesión.')
    if (contact === null) {
      this.store.db.prepare('DELETE FROM medical_plans WHERE meeting_id=?').run(id)
      return
    }
    const info = this.bridge().divisionInfo(id, true)
    if (!['recording', 'prepared'].includes(m.state) || (info && (!info.mine || info.participants.length)) || !this.active(contact)) {
      throw new Error('No se pudo vincular esta grabación. Revisá la sesión y el contacto.')
    }
    this.store.db.prepare('INSERT OR REPLACE INTO medical_plans (meeting_id,contact_id) VALUES (?,?)').run(id, contact)
  }

  finish(id: string, share: (id: string, ids: string[]) => void) {
    const contact = this.planned(id)
    if (!contact) return false
    const m = this.store.meeting(id)
    if (!m || m.trashedAt != null || m.state === 'recording' || m.state === 'prepared' ||
      m.transcriptionPending || !this.store.segments(id).length || !this.active(contact)) return false
    const info = this.bridge().divisionInfo(id, true)
    if (info && (!info.mine || info.participants.some(p => p.id !== contact))) return false
    if (!info?.participants.some(p => p.id === contact)) share(id, [contact])
    this.plan(id, null)
    return true
  }

  pending(id: string) {
    return this.store.db.prepare('SELECT * FROM medical_pending_titles WHERE meeting_id=?').get(id) as Request | undefined
  }

  forget(contact: string) {
    this.store.db.prepare('DELETE FROM medical_plans WHERE contact_id=?').run(contact)
    this.store.db.prepare('DELETE FROM medical_pending_titles WHERE contact_id=?').run(contact)
  }

  // Un cambio del destinatario viaja como pedido al autor. Solo su
  // actualización firmada confirma el título o resuelve un conflicto.
  propose(id: string, title: string) {
    const info = this.bridge().divisionInfo(id, true)
    if (!info || info.mine) return
    const previous = this.bridge().vaultExportLegacySessions([id], true).find(s => s.id === id)?.title
    const contact = info.participants[0]?.id
    if (previous === undefined || !contact || !this.active(contact) || info.participants.length !== 1) {
      throw new Error('El contacto ya no está vinculado.')
    }
    if (this.pending(id)) throw new Error('Esperá a que se confirme el título anterior.')
    if (previous === title) return
    this.store.db.prepare('INSERT INTO medical_pending_titles VALUES (?,?,?,?)').run(id, contact, previous, title)
  }

  reconcile(id: string, current: string) {
    const p = this.pending(id)
    if (!p) return current
    if (current === p.previous_title) return p.title
    this.store.db.prepare('DELETE FROM medical_pending_titles WHERE meeting_id=?').run(id)
    return current
  }

  flush(share: (id: string, ids: string[]) => void) {
    const db = this.store.db
    let changed = false
    for (const row of db.prepare('SELECT * FROM medical_plans').all() as Planned[]) {
      const m = this.store.meeting(row.meeting_id)
      if (m?.state === 'done' && this.finish(m.id, share)) changed = true
    }
    const requests = db.prepare(`SELECT p.* FROM medical_pending_titles p LEFT JOIN medical_title_sent s USING(meeting_id)
      WHERE s.sent_at IS NULL OR s.sent_at<?`).all(Date.now() - 86400000) as Request[]
    if (!requests.length) return changed
    const sessions = this.bridge().vaultExportLegacySessions(requests.map(p => p.meeting_id))
    for (const p of requests) {
      const id = p.meeting_id
      const m = this.store.meeting(id)
      const session = sessions.find(s => s.id === id)
      if (!session || session.isMine || !m || m.trashedAt != null || !this.active(p.contact_id)) continue
      const title = this.reconcile(id, session.title)
      if (title !== m.title) {
        this.store.updateMeeting(id, { title })
        changed = true
      }
      if (session.title !== p.previous_title) continue
      this.bridge().syncRequestTitle(id, p.contact_id, p.previous_title, p.title)
      db.prepare('INSERT OR REPLACE INTO medical_title_sent VALUES (?,?)').run(id, Date.now())
    }
    return changed
  }

  estimates(id: string) {
    const rows = this.store.db.prepare('SELECT seq,assigned FROM medical_voice_review WHERE meeting_id=?').all(id)
    return new Map(rows.map(row => [Number(row.seq), String(row.assigned)]))
  }

  reviewed(id: string, seq: number) {
    this.store.db.prepare('DELETE FROM medical_voice_review WHERE meeting_id=? AND seq=?').run(id, seq)
  }
}
