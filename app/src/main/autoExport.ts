import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, openSync, readFileSync, readSync, renameSync, writeFileSync } from 'node:fs'
import { copyFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { toMarkdownFile } from '../shared/exportNotes'
import { t } from '../shared/i18n'
import type { Meeting, Notes, Segment, Store } from './store'

/**
 * A copy of each meeting in a folder the person picked (Obsidian, Dropbox, Google Drive): one Markdown file per meeting,
 * written again when it changes. One way only, so the database never sits in a synced folder. Changes are read from the
 * phone's change log (store.ts), so every write path counts. Files are never deleted: they are the person's copy.
 * When asked for, each side of the meeting's recording goes next to its file, as it was recorded, and is linked from it.
 */

const pad = (n: number) => String(n).padStart(2, '0')
/** under ext4's 255 bytes with " (99).md" and a temp prefix to spare */
const STEM_BYTES = 200
const TITLE_CHARS = 100

/** "YYYY-MM-DD HHmm Title": the date first, so no title can make a reserved Windows name (CON, NUL…) */
export function exportStem(title: string, startedAt: number): string {
  const d = new Date(startedAt)
  const when = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}${pad(d.getMinutes())}`
  const clean = title.normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
  let short = Array.from(clean).slice(0, TITLE_CHARS)
  while (short.length && Buffer.byteLength(`${when} ${short.join('')}`) > STEM_BYTES) short.pop()
  // Windows drops trailing dots and spaces, which would make two names one
  const name = short.join('').replace(/[. ]+$/, '').replace(/^\.+/, '').trim()
  return `${when} ${name || t('Meeting')}`
}

/**
 * The first free name for this meeting: past names other meetings have (any case, as Mac and Windows ignore it) and
 * files someone else put there. onDisk: undefined when no file, else the meeting id in its front matter (null: not ours).
 */
export function pickName(stem: string, id: string, taken: Set<string>, onDisk: (name: string) => string | null | undefined): string {
  for (let i = 1; ; i++) {
    const name = i === 1 ? `${stem}.md` : `${stem} (${i}).md`
    if (taken.has(name.toLowerCase())) continue
    const owner = onDisk(name)
    if (owner === undefined || owner === id) return name
  }
}

/** the meeting id a file of ours carries in its front matter, wherever in it the person put it */
export function idInFile(head: string): string | null {
  const front = frontMatter(head)
  return front ? /^yogurt-id: *([\w-]+) *$/m.exec(front)?.[1] ?? null : null
}

/** the lines of a file's front matter, or undefined when it has none or the one it has never closes */
function frontMatter(text: string): string | undefined {
  return /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1]
}

/** The generated text, keeping the properties the person added to the file of ours it replaces */
export function keepFrontMatter(previous: string, generated: string): string {
  const old = frontMatter(previous)
  const fresh = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(generated)
  if (old === undefined || !fresh || !/^yogurt-id:/m.test(old)) return generated
  // ours: the id, and the folders with the list under them
  let ours = false
  const kept = old.split(/\r?\n/).filter((line) => !(ours = /^(yogurt-id|folders):/.test(line) || (ours && /^[\s-]/.test(line))))
  return ['---', fresh[1], ...kept, '---', fresh[2]].join('\n')
}

const TRACKS = ['me', 'them'] as const
type Track = (typeof TRACKS)[number]
/** the names of a meeting's recordings in the folder, by side */
export type AudioCopies = Partial<Record<Track, string>>

/** "<the note's name> - me.m4a": next to its note in any file list, in the kind of file it was recorded as */
export function audioName(noteName: string, track: Track, source: string): string {
  return `${noteName.slice(0, -'.md'.length)} - ${track}${extname(source)}`
}

/**
 * "Recording: You · Them", each a standard Markdown link to the file beside the note: Obsidian plays those like its
 * own [[links]], and every other Markdown app follows them too. Encoded whole, so no title can end the link early.
 */
export function recordingLine(audio: AudioCopies): string {
  const href = (name: string) => encodeURIComponent(name).replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29'))
  const links = TRACKS.flatMap((track) => (audio[track] ? [`[${track === 'me' ? t('You') : t('Them')}](${href(audio[track])})`] : []))
  return links.length ? `${t('Recording')}: ${links.join(' · ')}` : ''
}

/** Export Markdown's file, with the meeting's id and its folders' names up front (Obsidian shows them as properties) and the person's own notes under the summary */
export function exportMarkdown(m: Meeting, notes: Notes, segments: Segment[], credit: boolean, audio: AudioCopies = {}, folders: string[] = []): string {
  const summary = notes.enhanced != null
  const body = toMarkdownFile(m, summary ? notes.enhanced! : notes.mine, segments, credit, summary ? notes.mine : '', recordingLine(audio))
  // quoted the JSON way, which YAML reads too: no name can end the front matter
  const inFolders = folders.length ? `folders:\n${folders.map((f) => `  - ${JSON.stringify(f)}\n`).join('')}` : ''
  return `---\nyogurt-id: ${m.id}\n${inFolders}---\n\n${body}`
}

/** Write once a meeting has been quiet for quietMs, but at least every maxMs while it keeps changing */
export class Debounce {
  private first = new Map<string, number>()
  private last = new Map<string, number>()
  constructor(private quietMs: number, private maxMs: number) {}
  touch(id: string, now: number) {
    if (!this.first.has(id)) this.first.set(id, now)
    this.last.set(id, now)
  }
  due(now: number): string[] {
    const out = [...this.last].filter(([id, last]) => now - last >= this.quietMs || now - this.first.get(id)! >= this.maxMs).map(([id]) => id)
    for (const id of out) { this.first.delete(id); this.last.delete(id) }
    return out
  }
}

type Entry = { name: string; stem: string; hash: string; audio?: AudioCopies; folders?: string[] }
type Index = { folder?: string; cursor: number; files: Record<string, Entry> }
export type AutoExportStatus = { failed: boolean }

const ENTITIES = new Set(['meeting', 'notes', 'segments'])
/** logged under the folder's id: a new name, or a meeting put in or taken out */
const FOLDER_ENTITIES = new Set(['folder', 'folderMembers'])

export function createAutoExporter(d: {
  store: Pick<Store, 'meeting' | 'notes' | 'segments' | 'foldersOf' | 'folderMeetingIds'> & { db: DatabaseSync }
  /** in app data, never in the folder */
  indexFile: string
  /** the chosen folder while turned on */
  folder: () => string | undefined
  credit: () => boolean
  /** its notes are being written: wait for them */
  busy: (id: string) => boolean
  /** the meeting's finished recordings; none while recordings are not asked for */
  audio: (id: string) => Promise<Array<{ track: Track; path: string }>>
  now?: () => number
  quietMs?: number
  maxWaitMs?: number
  status?: (s: AutoExportStatus) => void
}) {
  const now = d.now ?? Date.now
  const debounce = new Debounce(d.quietMs ?? 4000, d.maxWaitMs ?? 60_000)
  /** recording, or notes being written: looked at again each tick */
  const waiting = new Set<string>()
  /** the folder failed: tried again on the next change */
  const retry = new Set<string>()
  let failed = false
  let running: Promise<unknown> = Promise.resolve()

  const load = (): Index => {
    try {
      const j = JSON.parse(readFileSync(d.indexFile, 'utf8'))
      return { folder: typeof j.folder === 'string' ? j.folder : undefined, cursor: Number(j.cursor) || 0, files: j.files && typeof j.files === 'object' ? j.files : {} }
    } catch { return { cursor: 0, files: {} } }
  }
  let index = load()
  const save = () => {
    const tmp = `${d.indexFile}.${randomUUID()}.tmp`
    writeFileSync(tmp, JSON.stringify(index))
    renameSync(tmp, d.indexFile)
  }
  const head = () => Number(d.store.db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM companion_changes').get()?.seq ?? 0)
  const setFailed = (on: boolean, err?: unknown) => {
    if (on && !failed) console.error('auto export: could not save to the folder', err)
    if (on !== failed) { failed = on; d.status?.({ failed }) }
  }
  /** a new folder starts with no files of ours */
  const forFolder = (folder: string) => {
    if (index.folder !== folder) { index = { folder, cursor: index.cursor, files: {} }; save() }
  }

  /** whose file this is: undefined when there is none, null when it isn't one of ours (or can't be read) */
  const owner = (folder: string, name: string): string | null | undefined => {
    let fd: number
    try { fd = openSync(join(folder, name), 'r') } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : null }
    try {
      const buf = Buffer.alloc(2048) // the front matter, with the person's own properties in it
      return idInFile(buf.subarray(0, readSync(fd, buf, 0, 2048, 0)).toString('utf8'))
    } catch { return null } finally { closeSync(fd) }
  }

  /** a whole file or none: a syncing app never sees half of one */
  async function whole(file: string, put: (tmp: string) => Promise<void>) {
    const tmp = join(dirname(file), `.${randomUUID()}.yogurt-tmp`)
    try {
      await put(tmp)
      await rename(tmp, file)
    } catch (e) { await rm(tmp, { force: true }).catch(() => {}); throw e }
  }

  /**
   * Each side's recording beside the note, copied again only when its size changed (a resumed meeting). A copy stays,
   * with its link, after its recording is deleted in Yogurt. A file of that name that isn't ours is left alone,
   * unless it is the same size: then it is ours from before the index was lost.
   */
  async function copyAudio(dir: string, id: string, noteName: string, was: AudioCopies = {}): Promise<AudioCopies> {
    const sources = await d.audio(id)
    const out: AudioCopies = {}
    const size = (file: string) => stat(file).then((s) => s.size, () => undefined)
    for (const track of TRACKS) {
      const source = sources.find((s) => s.track === track)?.path
      const had = was[track]
      const bytes = source && await size(source)
      if (!source || bytes === undefined) {
        if (had && (await size(join(dir, had))) !== undefined) out[track] = had
        continue
      }
      const name = audioName(noteName, track, source), file = join(dir, name)
      let there = await size(file)
      let ours = had === name
      // a new title: the copy moves with its note
      if (had && !ours && there === undefined) {
        ours = await rename(join(dir, had), file).then(() => true, () => false)
        there = await size(file)
      }
      if (there !== bytes) {
        if (there !== undefined && !ours) continue
        await whole(file, (tmp) => copyFile(source, tmp, constants.COPYFILE_FICLONE))
      }
      out[track] = name
    }
    return out
  }

  /** false: not ready yet (or gone); throws when the folder can't be written */
  async function write(folder: string, id: string): Promise<boolean> {
    const m = d.store.meeting(id)
    if (!m || m.trashedAt != null || m.state === 'prepared') return false
    if (m.state === 'recording' || d.busy(id)) { waiting.add(id); return false }
    waiting.delete(id)
    if (!(await stat(folder)).isDirectory()) throw new Error('not a folder')
    const stem = exportStem(m.title, m.startedAt)
    const was = index.files[id]
    // the same title keeps its name (and its " (2)"), unless someone else's file has taken that name since
    const held = was && owner(folder, was.name)
    let name = was?.stem === stem && (held === undefined || held === id) ? was.name : undefined
    if (!name) {
      const taken = new Set(Object.entries(index.files).filter(([k]) => k !== id).map(([, e]) => e.name.toLowerCase()))
      name = pickName(stem, id, taken, (n) => owner(folder, n))
    }
    if (basename(name) !== name) throw new Error('bad name')
    const file = join(folder, name)
    const audio = await copyAudio(folder, id, name, was?.audio)
    // the file of ours that is about to be replaced, so the properties the person added to it survive
    const before = was && owner(folder, was.name) === id ? readFileSync(join(folder, was.name), 'utf8') : ''
    const folders = d.store.foldersOf(id)
    const text = exportMarkdown(m, d.store.notes(id), d.store.segments(id), d.credit(), audio, folders.map((f) => f.name))
    const hash = createHash('sha256').update(text).digest('hex')
    // the person's own properties are left out of the hash, so editing them never writes the file again
    if (was?.name === name && was.hash === hash && owner(folder, name) === id) return true
    // a new title: move the old file, so links and sync history follow it
    if (was && was.name !== name && owner(folder, was.name) === id) await rename(join(folder, was.name), file).catch(() => {})
    const kept = before ? keepFrontMatter(before, text) : text
    await whole(file, (tmp) => writeFile(tmp, kept, 'utf8'))
    index.files[id] = { name, stem, hash, audio, folders: folders.map((f) => f.id) }
    save()
    return true
  }

  async function run(folder: string, ids: string[], progress?: (done: number, total: number) => void) {
    let saved = 0
    for (const [i, id] of ids.entries()) {
      try {
        const wrote = await write(folder, id)
        retry.delete(id)
        if (wrote) { saved++; setFailed(false) }
      } catch (e) {
        for (const rest of ids.slice(i)) retry.add(rest)
        setFailed(true, e)
        return { saved, failed: true }
      }
      progress?.(i + 1, ids.length)
    }
    return { saved, failed: false }
  }

  const serial = <T>(f: () => Promise<T>): Promise<T> => {
    const p = running.then(f, f)
    running = p.catch(() => {})
    return p
  }

  return {
    /** turned on, or a new folder: only changes from now on (earlier meetings come with saveEarlier) */
    start() {
      const folder = d.folder()
      if (!folder) return
      forFolder(folder)
      index.cursor = head()
      waiting.clear(); retry.clear()
      save()
      setFailed(false)
    },
    /** read new changes and write what is due; called every couple of seconds */
    tick: () => serial(async () => {
      const folder = d.folder()
      if (!folder) return
      forFolder(folder)
      const top = head()
      // a log made again from scratch numbers from 1: take it from here
      if (top < index.cursor) { index.cursor = top; save() }
      let moved = false
      if (top > index.cursor) {
        const rows = d.store.db.prepare('SELECT entity, entity_id FROM companion_changes WHERE seq > ? AND seq <= ?').all(index.cursor, top)
        for (const r of rows) {
          const entity = String(r.entity), id = String(r.entity_id)
          // a folder's change reaches the meetings in it now, and those whose file still names it
          const ids = ENTITIES.has(entity) ? [id] : !FOLDER_ENTITIES.has(entity) ? []
            : [...d.store.folderMeetingIds(id), ...Object.keys(index.files).filter((k) => index.files[k].folders?.includes(id))]
          for (const m of ids) { debounce.touch(m, now()); moved = true }
        }
        index.cursor = top
        save()
      }
      const due = new Set([...debounce.due(now()), ...waiting, ...(moved ? retry : [])])
      if (due.size) await run(folder, [...due])
    }),
    /** every meeting outside the Trash, oldest first */
    saveEarlier: (progress?: (done: number, total: number) => void) => serial(async () => {
      const folder = d.folder()
      if (!folder) return { saved: 0, failed: false }
      forFolder(folder)
      const ids = d.store.db.prepare("SELECT id FROM meetings WHERE trashed_at IS NULL AND state != 'prepared' ORDER BY started_at, rowid").all().map((r) => String(r.id))
      return run(folder, ids, progress)
    }),
    status: (): AutoExportStatus => ({ failed }),
  }
}
