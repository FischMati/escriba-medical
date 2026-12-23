import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { hasSessionAudio } from '../../src/escriba/encryptedAudio'
import { medicalText } from '../../src/escriba/i18n'
import { openStore, Store } from '../../src/escriba/medicalStore'
import { hookDictation, hookSharing } from '../../src/escriba/offSurfaces'
import { openStore as openYogurtStore } from '../../src/main/store'
import { splitAtPauses } from '../../src/renderer/src/escriba/SessionPause'
import es from '../../src/shared/locales/es.json'

const ipc = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, answer: (...args: unknown[]) => unknown) => { ipc.set(channel, answer) } } }))

const folders: string[] = []
const folder = () => { const dir = mkdtempSync(join(tmpdir(), 'escriba-adapters-')); folders.push(dir); return dir }
afterEach(() => { folders.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })); ipc.clear() })

const session = { title: 'Control anual', startedAt: 1, endedAt: 2, eventId: null, app: null, attendees: [], state: 'stopped' as const }
const line = (meetingId: string, startMs: number, text: string) => ({ meetingId, track: 'them' as const, startMs, endMs: startMs + 1000, text, speaker: null })

it("opens a vault that only Yogurt's store wrote, keeps every line and says once that its corrections were not marked", () => {
  const file = join(folder(), 'vault.db'), before = openYogurtStore(file)
  const id = before.createMeeting(session).id
  before.addSegments([line(id, 0, 'Refiere dolor desde el lunes.')])
  before.close()
  const first = openStore(file)
  expect(first.correctionsUnmarked).toBe(true)
  expect(first.segments(id).map(s => s.text)).toEqual(['Refiere dolor desde el lunes.'])
  expect(first.hasCorrections(id)).toBe(false)
  first.close()
  const again = openStore(file)
  expect(again.correctionsUnmarked).toBe(false)
  again.close()
})

it('changes nothing in a vault opened only to read', () => {
  const file = join(folder(), 'vault.db')
  openYogurtStore(file).close()
  new Store(file, { readOnly: true }).close()
  const db = new DatabaseSync(file, { readOnly: true })
  expect(db.prepare('PRAGMA table_info(segments)').all().map(row => row.name)).not.toContain('corrected')
  db.close()
})

it('saves a session whole or not at all, also from inside another write', () => {
  const store = openStore(':memory:'), id = store.createMeeting(session).id
  store.atomically(() => {
    store.addSegments([line(id, 0, 'Queda.')])
    expect(() => store.atomically(() => { store.addSegments([line(id, 2000, 'Se deshace.')]); throw new Error('disco lleno') })).toThrow('disco lleno')
    store.updateMeeting(id, { title: 'Control' })
  })
  expect(store.segments(id).map(s => s.text)).toEqual(['Queda.'])
  expect(store.meeting(id)?.title).toBe('Control')
  store.close()
})

it('keeps who talked when only until the recording is read', () => {
  const store = openStore(':memory:'), id = store.createMeeting(session).id
  store.saveRecordingSpeakers(id, [{ ms: 1000, speaking: ['Ana'], participants: ['Ana'], me: null }])
  store.updateMeeting(id, { transcriptionPending: true })
  expect(store.recordingSpeakers(id)).toHaveLength(1)
  store.updateMeeting(id, { transcriptionPending: false })
  expect(store.recordingSpeakers(id)).toEqual([])
  store.close()
})

it('counts a recording that is already encrypted, never an empty file or one that is not a recording', () => {
  const dir = folder()
  const has = (file: string, bytes = 'x') => { const session = join(dir, file); mkdirSync(session); writeFileSync(join(session, file), bytes); return hasSessionAudio(session) }
  for (const file of ['me.m4a', 'them.wav.enc', 'me.2.ogg.enc', 'them.1.m4a']) expect(has(file), file).toBe(true)
  for (const file of ['metadata.json', 'me-clean.wav.enc', 'part.1.json']) expect(has(file), file).toBe(false)
  expect(has('them.m4a', '')).toBe(false)
  expect(hasSessionAudio(join(dir, 'ninguna'))).toBe(false)
})

it('answers what the window may still ask about dictation and shared links, without offering either', async () => {
  const dictation = hookDictation({} as never), sharing = hookSharing({} as never)
  expect(ipc.get('dictation:settings')!()).toMatchObject({ on: false, available: false })
  expect(ipc.get('dictation:history')!()).toEqual([])
  expect(ipc.get('sharing:list')!()).toEqual([])
  for (const action of ['get', 'create', 'update', 'stop', 'copy', 'retry']) {
    expect(ipc.get('sharing:' + action)!({}, 'una-sesion')).toMatchObject({ meetingId: 'una-sesion', available: false, summary: '', title: '' })
  }
  expect(sharing.live('una-sesion')).toBe(false)
  await sharing.settled('una-sesion')
  dictation.stop(); sharing.stop()
})

it("says it Medical's way, then Yogurt's, always with Medical's name and never touching what a person wrote", () => {
  const say = (lang: string, text: string, vars?: Record<string, string>) => {
    const [tables, at, key, values] = medicalText({ es: es as never, en: {} }, lang, text, vars)
    return [tables[at][key], values]
  }
  expect(say('es', 'Meetings with {name}', { name: 'Yogurt griego' })).toEqual(['Sesiones con {name}', { name: 'Yogurt griego' }])
  expect(say('es', 'Open Yogurt')).toEqual(['Abrir Escriba Medical', undefined])
  expect(say('en', 'Recorded with {app}', { app: 'Yogurt' })).toEqual(['Recorded with {app}', { app: 'Escriba Medical' }])
})

it('starts another turn after a long pause, even if the same person goes on', () => {
  const turns = [[{ startMs: 0 }, { startMs: 1000 }, { startMs: 90_000 }], [{ startMs: 95_000 }]]
  expect(splitAtPauses(turns, new Map())).toBe(turns)
  expect(splitAtPauses(turns, new Map([[90_000, true]]))).toEqual([[{ startMs: 0 }, { startMs: 1000 }], [{ startMs: 90_000 }], [{ startMs: 95_000 }]])
})
