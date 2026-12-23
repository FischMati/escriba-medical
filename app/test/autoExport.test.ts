import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore, type Store } from '../src/main/store'
import { audioName, createAutoExporter, Debounce, exportMarkdown, exportStem, idInFile, keepFrontMatter, pickName, recordingLine } from '../src/main/autoExport'
import type { Meeting, Segment } from '../src/shared/types'

const at = new Date(2026, 2, 7, 9, 5).getTime()

describe('exportStem', () => {
  it('starts with the local date and time, then the title', () => {
    expect(exportStem('Weekly sync', at)).toBe('2026-03-07 0905 Weekly sync')
  })
  it('takes out what Windows, Mac or Linux cannot hold in a name', () => {
    expect(exportStem('a/b\\c:d*e?f"g<h>i|j\u0001k', at)).toBe('2026-03-07 0905 a b c d e f g h i j k')
  })
  it('never ends in a dot or space, which Windows drops', () => {
    expect(exportStem('Plans...  ', at)).toBe('2026-03-07 0905 Plans')
  })
  it('a reserved Windows name is safe after the date', () => {
    expect(exportStem('CON', at)).toBe('2026-03-07 0905 CON')
    expect(exportStem('nul.txt', at)).toBe('2026-03-07 0905 nul.txt')
  })
  it('a blank title is called Meeting', () => {
    expect(exportStem('  ', at)).toBe('2026-03-07 0905 Meeting')
    expect(exportStem('///', at)).toBe('2026-03-07 0905 Meeting')
  })
  it('caps long titles by whole characters, under every file system’s limit', () => {
    const stem = exportStem('😀'.repeat(200), at)
    expect(Buffer.byteLength(stem + ' (99).md')).toBeLessThanOrEqual(255)
    expect(stem).not.toMatch(/�/)
    expect(Array.from(stem.slice(16)).every((c) => c === '😀')).toBe(true)
  })
  it('composes accents the same way on every computer', () => {
    expect(exportStem('Café', at)).toBe('2026-03-07 0905 Café')
  })
})

describe('pickName', () => {
  const none = () => undefined
  it('uses the stem when free', () => {
    expect(pickName('2026 A', 'm1', new Set(), none)).toBe('2026 A.md')
  })
  it('counts up past names other meetings have, ignoring case', () => {
    expect(pickName('2026 A', 'm1', new Set(['2026 a.md']), none)).toBe('2026 A (2).md')
    expect(pickName('2026 A', 'm1', new Set(['2026 a.md', '2026 a (2).md']), none)).toBe('2026 A (3).md')
  })
  it('never takes over a file someone else put there', () => {
    expect(pickName('2026 A', 'm1', new Set(), (n) => (n === '2026 A.md' ? null : undefined))).toBe('2026 A (2).md')
  })
  it('takes back its own file when the index was lost', () => {
    expect(pickName('2026 A', 'm1', new Set(), (n) => (n === '2026 A.md' ? 'm1' : undefined))).toBe('2026 A.md')
    expect(pickName('2026 A', 'm1', new Set(), (n) => (n === '2026 A.md' ? 'm2' : undefined))).toBe('2026 A (2).md')
  })
})

describe('idInFile', () => {
  it('reads the meeting id from the front matter', () => {
    expect(idInFile('---\nyogurt-id: abc-123\n---\n\n# Hi')).toBe('abc-123')
    expect(idInFile('---\r\nyogurt-id: abc\r\n---')).toBe('abc')
  })
  it('is null for any other file', () => {
    expect(idInFile('# Notes\nyogurt-id: abc')).toBeNull()
    expect(idInFile('')).toBeNull()
  })
  it('finds it wherever the person put it, such as after a property they added', () => {
    expect(idInFile('---\nproject: Atlas\nyogurt-id: abc-123\ntags: [work]\n---\n\n# Hi')).toBe('abc-123')
    expect(idInFile('---\nproject: Atlas\n---\n\nyogurt-id: abc')).toBeNull()
  })
})

describe('keepFrontMatter', () => {
  const generated = '---\nyogurt-id: m1\n---\n\n# Roadmap\n'
  it('keeps the properties the person added, and only one yogurt-id', () => {
    const kept = keepFrontMatter('---\nproject: Atlas\nyogurt-id: m1\nstatus: draft\n---\n\n# Old\n', generated)
    expect(kept).toBe('---\nyogurt-id: m1\nproject: Atlas\nstatus: draft\n---\n\n# Roadmap\n')
  })
  it('the folders in the file are Yogurt’s too: the generated ones take their place', () => {
    const kept = keepFrontMatter('---\nyogurt-id: m1\nfolders:\n  - "Old"\n  - "Older"\nstatus: draft\n---\n\n# Old\n', '---\nyogurt-id: m1\nfolders:\n  - "New"\n---\n\n# Roadmap\n')
    expect(kept).toBe('---\nyogurt-id: m1\nfolders:\n  - "New"\nstatus: draft\n---\n\n# Roadmap\n')
    expect(keepFrontMatter('---\nfolders: [Old]\nyogurt-id: m1\ntags:\n  - work\n---\n\n# Old\n', generated)).toBe('---\nyogurt-id: m1\ntags:\n  - work\n---\n\n# Roadmap\n')
  })
  it('takes the generated body and the generated id when the file had none', () => {
    expect(keepFrontMatter('# Notes\n', generated)).toBe(generated)
    expect(keepFrontMatter('---\nproject: Atlas\n---\n\n# Old\n', generated)).toBe(generated)
  })
})

const meeting = (over: Partial<Meeting> = {}): Meeting => ({ id: 'm1', title: 'Roadmap', startedAt: at, endedAt: at + 60_000, eventId: null, app: 'Zoom',
  attendees: [{ name: 'Ada', email: null }, { name: 'Lin', email: null }], state: 'done', language: null, titleSource: 'manual', ...over } as Meeting)
const seg = (startMs: number, track: 'me' | 'them', text: string, speaker: string | null = null): Segment => ({ id: startMs, meetingId: 'm1', track, startMs, endMs: startMs + 1000, text, speaker })

describe('exportMarkdown', () => {
  const segments = [seg(0, 'me', 'Hello there.'), seg(65_000, 'them', 'Hi!', 'Ada')]
  it('has the id up front, then title, date, people, summary, own notes and the transcript with names and times', () => {
    const out = exportMarkdown(meeting(), { mine: 'call the bank', enhanced: '## Summary\n- ship it', edited: false }, segments, false)
    expect(out.startsWith('---\nyogurt-id: m1\n---\n\n# Roadmap\n')).toBe(true)
    expect(out).toContain('With: Ada, Lin')
    expect(out.indexOf('## Summary')).toBeLessThan(out.indexOf('## My notes'))
    expect(out.indexOf('call the bank')).toBeGreaterThan(out.indexOf('## My notes'))
    expect(out.indexOf('## Transcript')).toBeGreaterThan(out.indexOf('call the bank'))
    expect(out).toContain('**You** (0:00)')
    expect(out).toContain('**Ada** (1:05)')
    expect(out).not.toContain('Recorded with')
  })
  it('the person’s notes are the notes when there is no summary', () => {
    const out = exportMarkdown(meeting(), { mine: 'just mine', enhanced: null, edited: false }, [], false)
    expect(out).toContain('just mine')
    expect(out).not.toContain('## My notes')
    expect(out).not.toContain('## Transcript')
  })
  it('names the meeting’s folders under the id, each as text whatever it holds, and has no such lines without any', () => {
    const out = exportMarkdown(meeting(), { mine: 'x', enhanced: null, edited: false }, [], false, {}, ['Client work', 'a: "b"\n---'])
    expect(out.startsWith('---\nyogurt-id: m1\nfolders:\n  - "Client work"\n  - "a: \\"b\\"\\n---"\n---\n\n# Roadmap\n')).toBe(true)
    expect(exportMarkdown(meeting(), { mine: 'x', enhanced: null, edited: false }, [], false).startsWith('---\nyogurt-id: m1\n---\n\n# Roadmap\n')).toBe(true)
  })
  it('adds the credit when the setting is on, like Export Markdown', () => {
    expect(exportMarkdown(meeting(), { mine: '', enhanced: null, edited: false }, [], true)).toContain('Recorded with')
  })
})

describe('the recording next to a note', () => {
  it('is named after the note, the side and the kind of file it was recorded as', () => {
    expect(audioName('2026-03-07 0905 Sync (2).md', 'me', '/x/meetings/m1/me.m4a')).toBe('2026-03-07 0905 Sync (2) - me.m4a')
    expect(audioName('2026-03-07 0905 Sync.md', 'them', 'C:\\x\\them.ogg')).toBe('2026-03-07 0905 Sync - them.ogg')
  })
  it('even the longest note name leaves room for it on every file system', () => {
    const name = audioName(`${exportStem('😀'.repeat(200), at)} (99).md`, 'them', 'them.m4a')
    expect(Buffer.byteLength(name)).toBeLessThanOrEqual(255)
  })
  it('is linked the standard Markdown way, which Obsidian and other viewers both open', () => {
    expect(recordingLine({ me: 'A b - me.m4a', them: 'A b - them.m4a' })).toBe('Recording: [You](A%20b%20-%20me.m4a) · [Them](A%20b%20-%20them.m4a)')
    expect(recordingLine({ them: 'A - them.ogg' })).toBe('Recording: [Them](A%20-%20them.ogg)')
  })
  it('a name with brackets, a hash or other letters still makes one whole link', () => {
    expect(recordingLine({ me: 'Café (plan #2 [draft] - me.m4a' })).toBe('Recording: [You](Caf%C3%A9%20%28plan%20%232%20%5Bdraft%5D%20-%20me.m4a)')
  })
  it('no recording, no line', () => {
    expect(recordingLine({})).toBe('')
  })
  it('sits under the date and people, above the notes', () => {
    const out = exportMarkdown(meeting(), { mine: 'call the bank', enhanced: null, edited: false }, [], false, { me: 'R - me.m4a' })
    expect(out.indexOf('Recording: [You](R%20-%20me.m4a)')).toBeGreaterThan(out.indexOf('With: Ada, Lin'))
    expect(out.indexOf('Recording: ')).toBeLessThan(out.indexOf('call the bank'))
    expect(exportMarkdown(meeting(), { mine: 'x', enhanced: null, edited: false }, [], false)).not.toContain('Recording')
  })
})

describe('Debounce', () => {
  it('waits until changes stop for a while', () => {
    const d = new Debounce(1000, 10_000)
    d.touch('a', 0); d.touch('a', 800)
    expect(d.due(1500)).toEqual([])
    expect(d.due(1800)).toEqual(['a'])
    expect(d.due(5000)).toEqual([])
  })
  it('still writes during a long run of changes', () => {
    const d = new Debounce(1000, 3000)
    for (let t = 0; t <= 3000; t += 500) d.touch('a', t)
    expect(d.due(3000)).toEqual(['a'])
  })
  it('keeps each meeting apart', () => {
    const d = new Debounce(1000, 10_000)
    d.touch('a', 0); d.touch('b', 900)
    expect(d.due(1000)).toEqual(['a'])
    expect(d.due(1900)).toEqual(['b'])
  })
})

describe('createAutoExporter', () => {
  let store: Store, root: string, folder: string, on: boolean, busy: Set<string>, now: number
  const statuses: boolean[] = []
  /** made-up recordings: the option is on while this is set */
  let recordings: string | undefined
  const record = (id: string, track: 'me' | 'them', bytes: string, ext = 'm4a') => {
    mkdirSync(join(recordings!, id), { recursive: true })
    writeFileSync(join(recordings!, id, `${track}.${ext}`), bytes)
  }
  const audio = async (id: string) => (['me', 'them'] as const).flatMap((track) => {
    const path = recordings && ['m4a', 'ogg'].map((ext) => join(recordings!, id, `${track}.${ext}`)).find((f) => existsSync(f))
    return path ? [{ track, path }] : []
  })
  const make = () => createAutoExporter({ store, indexFile: join(root, 'auto-export.json'), folder: () => (on ? folder : undefined), credit: () => false, audio,
    busy: (id) => busy.has(id), now: () => now, quietMs: 1000, maxWaitMs: 5000, status: (s) => statuses.push(s.failed) })
  const files = () => readdirSync(folder).sort()
  const add = (title: string, over: Partial<Meeting> = {}) => store.createMeeting({ title, startedAt: at, endedAt: at + 1000, eventId: null, app: null, attendees: [], state: 'done', ...over })
  const settle = async (x: ReturnType<typeof make>) => { await x.tick(); now += 2000; await x.tick() }

  beforeEach(() => {
    store = openStore(':memory:')
    root = mkdtempSync(join(tmpdir(), 'yogurt-auto-export-'))
    folder = join(root, 'Notes'); mkdirSync(folder)
    on = true; busy = new Set(); now = 0; statuses.length = 0; recordings = undefined
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => { vi.restoreAllMocks(); try { chmodSync(folder, 0o755) } catch { /* gone */ } rmSync(root, { recursive: true, force: true }) })

  it('writes a meeting once its changes settle, and nothing from before it was turned on', async () => {
    add('Before')
    const x = make(); x.start()
    const m = add('Standup')
    store.setNotes(m.id, { mine: 'one' })
    await x.tick()
    expect(files()).toEqual([])
    now += 2000; await x.tick()
    expect(files()).toEqual(['2026-03-07 0905 Standup.md'])
    expect(readFileSync(join(folder, files()[0]), 'utf8')).toContain('one')
  })

  it('updates the same file when the notes change, and renames it when the title does', async () => {
    const x = make(); x.start()
    const m = add('Standup')
    await settle(x)
    store.setNotes(m.id, { mine: 'later' }); await settle(x)
    expect(files()).toEqual(['2026-03-07 0905 Standup.md'])
    expect(readFileSync(join(folder, files()[0]), 'utf8')).toContain('later')
    store.updateMeeting(m.id, { title: 'Daily' }); await settle(x)
    expect(files()).toEqual(['2026-03-07 0905 Daily.md'])
  })

  it('keeps the properties the person added to the file when the meeting changes', async () => {
    const x = make(); x.start()
    const m = add('Standup')
    await settle(x)
    const file = join(folder, files()[0])
    writeFileSync(file, readFileSync(file, 'utf8').replace(`yogurt-id: ${m.id}`, `project: Atlas\nyogurt-id: ${m.id}\nstatus: draft`))
    await settle(x)
    expect(readFileSync(file, 'utf8')).toContain('project: Atlas')
    store.setNotes(m.id, { mine: 'later' }); await settle(x)
    const after = readFileSync(file, 'utf8')
    expect(after).toContain('project: Atlas')
    expect(after).toContain('status: draft')
    expect(after).toContain('later')
    expect(after.match(/^yogurt-id:/gm)).toHaveLength(1)
  })

  it('leaves a file whose front matter never closes as it is, and writes beside it', async () => {
    const x = make(); x.start()
    const m = add('Standup')
    await settle(x)
    const file = join(folder, files()[0])
    writeFileSync(file, `---\nproject: Atlas\nyogurt-id: ${m.id}\n\n# Half written\n`)
    store.setNotes(m.id, { mine: 'later' }); await settle(x)
    expect(readFileSync(file, 'utf8')).toContain('Half written')
    expect(files().some((name) => name.includes('(2)'))).toBe(true)
  })

  it('keeps the file name across restarts, and two meetings with one name get two files', async () => {
    let x = make(); x.start()
    add('Sync'); await settle(x)
    const b = add('Sync'); await settle(x)
    expect(files()).toEqual(['2026-03-07 0905 Sync (2).md', '2026-03-07 0905 Sync.md'])
    x = make()
    store.setNotes(b.id, { mine: 'b notes' }); await settle(x)
    expect(files()).toEqual(['2026-03-07 0905 Sync (2).md', '2026-03-07 0905 Sync.md'])
    expect(readFileSync(join(folder, '2026-03-07 0905 Sync (2).md'), 'utf8')).toContain('b notes')
  })

  it('waits for a recording to end and for notes being written', async () => {
    const x = make(); x.start()
    const m = add('Call', { state: 'recording', endedAt: null })
    await settle(x)
    expect(files()).toEqual([])
    busy.add(m.id)
    store.updateMeeting(m.id, { state: 'done', endedAt: at + 5000 }); await settle(x)
    expect(files()).toEqual([])
    busy.delete(m.id)
    now += 2000; await x.tick()
    expect(files()).toEqual(['2026-03-07 0905 Call.md'])
  })

  it('keeps the file when a meeting is trashed or deleted', async () => {
    const x = make(); x.start()
    const m = add('Old'); await settle(x)
    store.trashMeeting(m.id); await settle(x)
    store.deleteMeeting(m.id); await settle(x)
    expect(files()).toEqual(['2026-03-07 0905 Old.md'])
  })

  it('leaves no half-written or temporary files behind', async () => {
    const x = make(); x.start()
    add('A'); await settle(x)
    expect(files().filter((f) => !f.endsWith('.md') || f.startsWith('.'))).toEqual([])
  })

  it('a missing folder is reported once, never created, and the meeting is written on the next change after it is back', async () => {
    const x = make(); x.start()
    rmSync(folder, { recursive: true })
    const m = add('Trip'); await settle(x)
    expect(existsSync(folder)).toBe(false)
    expect(x.status().failed).toBe(true)
    expect(console.error).toHaveBeenCalledTimes(1)
    mkdirSync(folder)
    add('Other'); await settle(x)
    expect(files()).toEqual(['2026-03-07 0905 Other.md', '2026-03-07 0905 Trip.md'])
    expect(x.status().failed).toBe(false)
    expect(statuses).toEqual([true, false])
    expect(m.id).toBeTruthy()
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a folder it cannot write to is reported, not thrown', async () => {
    const x = make(); x.start()
    chmodSync(folder, 0o555)
    add('Locked'); await settle(x)
    expect(x.status().failed).toBe(true)
  })

  it('does nothing while turned off', async () => {
    on = false
    const x = make(); x.start()
    add('Quiet'); await settle(x)
    expect(files()).toEqual([])
  })

  it('saves earlier meetings on request, skipping the Trash, and says how far along it is', async () => {
    add('One'); add('Two', { startedAt: at + 60_000 }); const t = add('Gone'); store.trashMeeting(t.id)
    const x = make(); x.start()
    const seen: Array<[number, number]> = []
    const r = await x.saveEarlier((done, total) => seen.push([done, total]))
    expect(r).toEqual({ saved: 2, failed: false })
    expect(files()).toEqual(['2026-03-07 0905 One.md', '2026-03-07 0906 Two.md'])
    expect(seen.at(-1)).toEqual([2, 2])
  })

  it('a file someone put in place of ours is left alone', async () => {
    const x = make(); x.start()
    const m = add('Plan'); await settle(x)
    writeFileSync(join(folder, '2026-03-07 0905 Plan.md'), 'replaced by hand')
    store.setNotes(m.id, { mine: 'new' }); await settle(x)
    expect(readFileSync(join(folder, '2026-03-07 0905 Plan.md'), 'utf8')).toBe('replaced by hand')
    expect(readFileSync(join(folder, '2026-03-07 0905 Plan (2).md'), 'utf8')).toContain('new')
  })

  it('never overwrites a file it did not write, and starts fresh in a new folder', async () => {
    writeFileSync(join(folder, '2026-03-07 0905 Mine.md'), 'my own file')
    const x = make(); x.start()
    add('Mine'); await settle(x)
    expect(readFileSync(join(folder, '2026-03-07 0905 Mine.md'), 'utf8')).toBe('my own file')
    expect(files()).toContain('2026-03-07 0905 Mine (2).md')
    const other = join(root, 'Elsewhere'); mkdirSync(other); folder = other
    x.start()
    await x.saveEarlier()
    expect(files()).toEqual(['2026-03-07 0905 Mine.md'])
  })

  it('keeps the folders named in a file up as the meeting moves between them and as they are renamed or deleted', async () => {
    const head = () => readFileSync(join(folder, '2026-03-07 0905 Plan.md'), 'utf8').split('\n---\n')[0]
    let x = make(); x.start()
    const m = add('Plan'); await settle(x)
    expect(head()).not.toContain('folders')
    const a = store.createFolder('Acme'), b = store.createFolder('Client work')
    store.addToFolder(a.id, m.id); store.addToFolder(b.id, m.id); await settle(x)
    expect(head()).toContain('folders:\n  - "Acme"\n  - "Client work"')
    store.renameFolder(a.id, 'Acme Corp'); await settle(x)
    expect(head()).toContain('folders:\n  - "Acme Corp"\n  - "Client work"')
    x = make()
    store.removeFromFolder(a.id, m.id); await settle(x)
    expect(head()).toContain('folders:\n  - "Client work"')
    store.deleteFolder(b.id); await settle(x)
    expect(head()).not.toContain('folders')
  })

  describe('with recordings saved too', () => {
    const note = (name: string) => readFileSync(join(folder, name), 'utf8')
    beforeEach(() => { recordings = join(root, 'meetings') })

    it('puts each side next to the note and links both from it', async () => {
      const x = make(); x.start()
      const m = add('Sync'); record(m.id, 'me', 'my voice'); record(m.id, 'them', 'their voices', 'ogg')
      await settle(x)
      expect(files()).toEqual(['2026-03-07 0905 Sync - me.m4a', '2026-03-07 0905 Sync - them.ogg', '2026-03-07 0905 Sync.md'])
      expect(note('2026-03-07 0905 Sync - them.ogg')).toBe('their voices')
      expect(note('2026-03-07 0905 Sync.md')).toContain('Recording: [You](2026-03-07%200905%20Sync%20-%20me.m4a) · [Them](2026-03-07%200905%20Sync%20-%20them.ogg)')
    })

    it('a meeting without a recording gets its note and no link', async () => {
      const x = make(); x.start()
      add('Quiet'); await settle(x)
      expect(files()).toEqual(['2026-03-07 0905 Quiet.md'])
      expect(note('2026-03-07 0905 Quiet.md')).not.toContain('Recording')
    })

    it('does not write an unchanged recording again, and writes a changed one', async () => {
      const x = make(); x.start()
      const m = add('Sync'); record(m.id, 'me', 'my voice'); await settle(x)
      const file = join(folder, '2026-03-07 0905 Sync - me.m4a')
      utimesSync(file, 1, 1)
      store.setNotes(m.id, { mine: 'later' }); await settle(x)
      expect(note('2026-03-07 0905 Sync.md')).toContain('later')
      expect(statSync(file).mtimeMs).toBe(1000)
      record(m.id, 'me', 'my voice, and more after resuming')
      store.setNotes(m.id, { mine: 'latest' }); await settle(x)
      expect(note('2026-03-07 0905 Sync - me.m4a')).toBe('my voice, and more after resuming')
      expect(files().filter((f) => f.startsWith('.'))).toEqual([])
    })

    it('a new title moves the recording with its note', async () => {
      const x = make(); x.start()
      const m = add('Standup'); record(m.id, 'me', 'my voice'); await settle(x)
      store.updateMeeting(m.id, { title: 'Daily' }); await settle(x)
      expect(files()).toEqual(['2026-03-07 0905 Daily - me.m4a', '2026-03-07 0905 Daily.md'])
      expect(note('2026-03-07 0905 Daily.md')).toContain('(2026-03-07%200905%20Daily%20-%20me.m4a)')
    })

    it('keeps the copy and its link after the recording is deleted in Yogurt, or the option is turned off', async () => {
      const x = make(); x.start()
      const m = add('Sync'); record(m.id, 'me', 'my voice'); await settle(x)
      rmSync(join(recordings!, m.id), { recursive: true })
      store.setNotes(m.id, { mine: 'later' }); await settle(x)
      recordings = undefined
      store.setNotes(m.id, { mine: 'latest' }); await settle(x)
      expect(note('2026-03-07 0905 Sync - me.m4a')).toBe('my voice')
      expect(note('2026-03-07 0905 Sync.md')).toContain('latest')
      expect(note('2026-03-07 0905 Sync.md')).toContain('Recording: [You]')
    })

    it('never overwrites an audio file it did not write', async () => {
      writeFileSync(join(folder, '2026-03-07 0905 Sync - me.m4a'), 'someone else’s song')
      const x = make(); x.start()
      const m = add('Sync'); record(m.id, 'me', 'my voice'); record(m.id, 'them', 'their voices'); await settle(x)
      expect(note('2026-03-07 0905 Sync - me.m4a')).toBe('someone else’s song')
      expect(note('2026-03-07 0905 Sync.md')).toContain('Recording: [Them](2026-03-07%200905%20Sync%20-%20them.m4a)\n')
    })

    it('saving earlier meetings adds recordings to notes already in the folder', async () => {
      const m = add('One'); record(m.id, 'me', 'my voice')
      const x = make(); x.start()
      recordings = undefined
      await x.saveEarlier()
      expect(files()).toEqual(['2026-03-07 0905 One.md'])
      recordings = join(root, 'meetings')
      expect(await x.saveEarlier()).toEqual({ saved: 1, failed: false })
      expect(files()).toEqual(['2026-03-07 0905 One - me.m4a', '2026-03-07 0905 One.md'])
      expect(note('2026-03-07 0905 One.md')).toContain('Recording: [You]')
    })
  })
})
