import type { DatabaseSync } from 'node:sqlite'
import { segmentSpeaker } from '../main/speakerName'
import { Store as YogurtStore, type Meeting, type Segment } from '../main/store'
import { genericTitle, sourceOf } from '../main/titles'

export * from '../main/store'

export type DbFactory = (file: string) => DatabaseSync

declare module '../main/store' {
  /** What Medical's store adds, known wherever Yogurt's is named: the one that runs is always Medical's. */
  interface Store {
    readonly correctionsUnmarked: boolean
    atomically<T>(write: () => T): T
    hasCorrections(id: string): boolean
    deferAsrCleanup(ids: number[]): void
    retryAsrCleanup(meetingId: string): void
    commitTranscriptionDraft(id: string, fromMs: number): void
  }
}

/**
 * Yogurt's store with what Medical keeps besides: which lines a person corrected, which ones came after audio that could
 * not be read, and writes that nest, so a session is saved whole or not at all.
 */
export class Store extends YogurtStore {
  /** Opened for the first time by a version that tells a corrected line apart: the ones from before, only the vault knows. */
  readonly correctionsUnmarked: boolean = false

  constructor(file: string, options: { open?: DbFactory; readOnly?: boolean } = {}) {
    super(file, options)
    if (options.readOnly) return
    const columns = this.db.prepare('PRAGMA table_info(segments)').all().map(row => row.name)
    this.correctionsUnmarked = !columns.includes('corrected')
    for (const name of ['corrected', 'after_gap']) {
      if (!columns.includes(name)) this.db.exec(`ALTER TABLE segments ADD COLUMN ${name} INTEGER NOT NULL DEFAULT 0`)
    }
    // «Ask» reads a meeting again when its counts change, and a corrected line can keep them all (50 mg, 25 mg)
    this.db.exec(`CREATE TRIGGER IF NOT EXISTS library_segments_au AFTER UPDATE OF text, speaker ON segments BEGIN
        UPDATE library_sources SET signature = '' WHERE meeting_id = old.meeting_id; END;
      CREATE TRIGGER IF NOT EXISTS library_segments_ad AFTER DELETE ON segments BEGIN
        UPDATE library_sources SET signature = '' WHERE meeting_id = old.meeting_id; END;`)
  }

  /** All or nothing, also inside another one of these. */
  atomically<T>(write: () => T): T {
    this.db.exec('SAVEPOINT medical_write')
    try {
      const result = write()
      this.db.exec('RELEASE medical_write')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK TO medical_write; RELEASE medical_write')
      throw error
    }
  }

  override createMeeting(m: Parameters<YogurtStore['createMeeting']>[0], id?: string): Meeting {
    // Capture the source once. Later calendar refreshes only change eventTitle.
    let titleSource = m.titleSource ?? sourceOf(m.title, m.eventId)
    if (m.eventId && titleSource === 'generic' && m.eventTitle?.trim() && m.title === m.eventTitle) titleSource = 'calendar'
    if (m.state === 'prepared' && titleSource === 'calendar' && m.eventTitle === '' && genericTitle(m.title)) titleSource = 'generic'
    return super.createMeeting({ ...m, titleSource }, id)
  }

  override updateMeeting(id: string, patch: Parameters<YogurtStore['updateMeeting']>[1]) {
    super.updateMeeting(id, patch)
    // a session someone shares goes from live to finished
    if (patch.source !== undefined) this.db.prepare('UPDATE meetings SET source = ? WHERE id = ?').run(patch.source, id)
    if (patch.transcriptionPending === false) {
      // everything was read, and its audio may go: no later reading may take these lines out (deferAsrCleanup)
      this.db.prepare('UPDATE segments SET after_gap = 0 WHERE meeting_id = ? AND after_gap = 1').run(id)
      // who talked when has served to name the lines: a session does not keep it
      this.clearRecordingSpeakers(id)
    }
  }

  /** The new lines' ids, in the order given. */
  override addSegments(lines: Omit<Segment, 'id'>[]): number[] {
    const insert = this.db.prepare('INSERT INTO segments (meeting_id, track, start_ms, end_ms, text, speaker, hidden, echo_confident) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    return this.atomically(() => lines.map(s => {
      const { lastInsertRowid } = insert.run(s.meetingId, s.track, s.startMs, s.endMs, s.text, segmentSpeaker(s.speaker), s.hidden ? 1 : 0, s.hidden && s.echoConfident ? 1 : 0)
      // a hidden line is not for search
      if (s.hidden) this.db.prepare("INSERT INTO segments_fts(segments_fts, rowid, text) VALUES ('delete', ?, ?)").run(lastInsertRowid, s.text)
      return Number(lastInsertRowid)
    }))
  }

  override deleteSegments(ids: number[]) {
    const remove = this.db.prepare('DELETE FROM segments WHERE id = ?')
    if (ids.length) this.atomically(() => { for (const id of ids) remove.run(id) })
  }

  override setSegmentSpeakers(lines: { id: number; speaker: string | null }[]) {
    const name = this.db.prepare('UPDATE segments SET speaker = ? WHERE id = ?')
    this.atomically(() => { for (const s of lines) name.run(segmentSpeaker(s.speaker), s.id) })
  }

  /** The lines from before the recording's sound, which starts at fromMs, stay: it has nothing to replace them with. */
  override commitTranscriptionDraft(id: string, fromMs = 0) {
    this.atomically(() => {
      this.db.prepare('DELETE FROM segments WHERE meeting_id = ? AND start_ms + end_ms >= ?').run(id, 2 * fromMs)
      this.addSegments(this.transcriptionDraft(id).map(line => ({ ...line, meetingId: id })))
      this.clearTranscriptionDraft(id)
      this.updateMeeting(id, { transcriptionAgain: false, transcriptionPending: false, transcriptionDeferred: false, transcriptionState: 'done', transcriptionSpoken: null })
    })
  }

  /** The person corrected words of this transcript, or told two voices apart within a line: reading the recording again would lose that. */
  hasCorrections(id: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM segments WHERE meeting_id = ? AND (corrected = 1 OR speaker LIKE '% / %')").get(id)
  }

  /** Lines saved after audio that got none: they are not where the next reading goes on from, so it takes them out first. */
  deferAsrCleanup(ids: number[]) {
    const mark = this.db.prepare('UPDATE segments SET after_gap = 1 WHERE id = ?')
    this.atomically(() => { for (const id of ids) mark.run(id) })
  }

  retryAsrCleanup(meetingId: string) {
    const rows = this.db.prepare('SELECT id FROM segments WHERE meeting_id = ? AND after_gap = 1').all(meetingId)
    if (rows.length) this.deleteSegments(rows.map(row => Number(row.id)))
  }

  /** Stopped meetings whose notes a quit or crash came before: none, or still those from before it was resumed */
  override unenhancedMeetings(): Meeting[] {
    return this.db.prepare(`SELECT id FROM meetings m WHERE state = 'stopped' AND trashed_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM notes n WHERE n.meeting_id = m.id AND n.enhanced IS NOT NULL AND n.edited = 1) ORDER BY started_at`)
      .all().map(row => this.meeting(String(row.id))!)
  }
}

export const openStore = (file: string, open?: DbFactory): Store => new Store(file, { open })
