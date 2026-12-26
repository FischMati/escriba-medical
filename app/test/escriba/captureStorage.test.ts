import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { createCaptureStorage, discardAbandonedJoins } from '../../src/escriba/captureStorage'
import { loadEscribaBridge } from '../../src/escriba/bridge'
import { openVaultDatabase } from '../../src/escriba/encryptedDb'
import { createEncryptedAudioHandler, decryptedTrackIterable } from '../../src/escriba/encryptedAudio'
import { exportBackup } from '../../src/main/backup'
import { Capture, hookCapture, joinParts, recordingFinished, type CaptureOpts } from '../../src/main/capture'
import { deleteRecording } from '../../src/main/deleteRecording'
import { deleteMeeting } from '../../src/main/deleteMeeting'
import { wavOf } from '../../src/main/fakeCapture'
import { helperFile } from '../../src/shared/platform'
import { openStore, type Store } from '../../src/escriba/medicalStore'
import { unpack } from '../../src/main/zip'

const tone = (hz: number) => wavOf([Float32Array.from({ length: 16_000 }, (_, i) => Math.sin(i * 2 * Math.PI * hz / 16_000) * 0.2)])
const tracks = ['me', 'them'] as const
const first = [tone(220), tone(330)]
const second = [tone(440), tone(550)]
let data: string, root: string, dir: string, id: string, store: Store
const bridge = loadEscribaBridge()
const storage = (options: Partial<Parameters<typeof createCaptureStorage>[0]> = {}) =>
  createCaptureStorage({ meetingsDir: root, encrypted: true, format: 'wav', ...options })
const plain = (file: string) => bridge.decryptAudioRange(file, 0, bridge.audioEncMeta(file).plainSize - 1)

beforeEach(async () => {
  vi.stubEnv('ESCRIBA_TEST_DEVICE_SECRET', randomUUID())
  vi.stubEnv('ESCRIBA_FAST_KDF_FOR_TESTS', '1')
  vi.stubEnv('YOGURT_FAKE', '1')
  data = mkdtempSync(join(tmpdir(), 'escriba-storage-'))
  // La limpieza de copias temporales borra carpetas: nunca sobre la carpeta temporal real de quien corre las pruebas.
  const temp = join(data, 'temp')
  mkdirSync(temp)
  for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, temp)
  await bridge.vaultCreate(data, 'Prueba', randomUUID())
  store = openStore(join(data, 'test.db'), file => openVaultDatabase(file))
  id = store.createMeeting({ title: 'Tonos', startedAt: 1, endedAt: 2001, state: 'done', app: null, eventId: null, attendees: [] }).id
  root = join(data, 'meetings')
  dir = join(root, id)
  mkdirSync(dir, { recursive: true })
})
afterEach(() => {
  store?.close()
  bridge.vaultLock()
  vi.unstubAllEnvs()
  rmSync(data, { recursive: true, force: true })
})

function parts(folder: string, part = 0) {
  if (part) writeFileSync(join(folder, 'part.' + part + '.json'), JSON.stringify({ startMs: part * 1000 }))
  tracks.forEach((track, i) => writeFileSync(join(folder, track + (part ? '.' + part : '') + '.wav'), (part ? second : first)[i]))
}

async function backupFiles() {
  const out = join(data, 'backup.zip')
  await exportBackup({ db: store.db, meetingsDir: root, out, appVersion: 'test' })
  const read = mkdtempSync(join(data, 'read-'))
  await unpack(out, read)
  const saved = join(read, 'meetings', id)
  const files = readdirSync(saved).sort()
  for (const file of files) {
    expect(readFileSync(join(saved, file)).subarray(0, 8).toString()).toBe('ESCAUD01')
    expect(plain(join(saved, file)).equals(plain(join(dir, file)))).toBe(true)
  }
  return files
}

function checkBothTones() {
  tracks.forEach((track, i) => {
    const audio = plain(join(dir, track + '.wav.enc')).subarray(44)
    expect(audio.equals(Buffer.concat([first[i].subarray(44), second[i].subarray(44)]))).toBe(true)
  })
}

async function expectRetained(audio: ReturnType<typeof storage>) {
  store.addSegments([{ meetingId: id, track: 'me', startMs: 0, endMs: 800, text: 'Texto de prueba', speaker: 'me' }])
  store.setNotes(id, { enhanced: 'Resumen' })
  const removed = vi.fn()
  const deps = { store, dirOf: () => dir, settle: async () => audio.assertComplete(dir), removed }
  expect(await deleteRecording(id, { ...deps, busy: () => false, keep: () => false })).toBe('failed')
  expect(await deleteMeeting(id, { ...deps, cancel: () => {} })).toBe('failed')
  expect(removed).not.toHaveBeenCalled()
  expect(store.meeting(id)).toBeDefined()
  expect(readdirSync(dir).sort()).toEqual(['me.1.wav.enc', 'me.wav.enc', 'part.1.json', 'them.1.wav.enc', 'them.wav.enc'])
  tracks.forEach((track, i) => {
    expect(plain(join(dir, track + '.wav.enc')).equals(first[i])).toBe(true)
    expect(plain(join(dir, track + '.1.wav.enc')).equals(second[i])).toBe(true)
  })
}

it('uses the unmodified start/stop hooks, keeps the previous ciphertext during resume, and recovers a swallowed join error', async () => {
  let work = '', temp = ''
  const start = vi.fn((folder: string, opts?: CaptureOpts) => {
    work = folder
    const stdin = new PassThrough()
    return new Capture({
      stdin, stdout: new PassThrough(), kill: () => false,
      on: (_event, exit) => stdin.once('data', () => { parts(folder, opts?.part); exit(0, null) }),
    }, opts)
  })
  const audio = storage({ start, join: async folder => {
    temp = folder
    await joinParts(folder)
    // Even if a helper has replaced both files and removed its own markers, an error is not a commit.
    throw new Error('helper failed')
  } })
  type Hooks = Parameters<typeof hookCapture>[0]
  let begin!: Parameters<Hooks['onStart']>[0], stop!: Parameters<Hooks['onStop']>[0]
  hookCapture({ dirOf: () => dir, start: audio.start, join: audio.join, stopMeeting: vi.fn(),
    onStart: fn => { begin = fn }, onStop: fn => { stop = fn } })
  const finish = async () => { stop({ id }); await recordingFinished(id); await audio.close(dir) }
  begin({ id })
  expect(work.startsWith(root)).toBe(false)
  await finish()
  expect(readdirSync(dir).sort()).toEqual(['me.wav.enc', 'them.wav.enc'])
  const before = readFileSync(join(dir, 'me.wav.enc'))
  const append = await audio.prepareAppend(dir)
  expect(append).toEqual({ part: 1, startMs: 1000 })
  begin({ id, resume: { ...append, startedAt: 1, capturedMs: 1000 } })
  expect(readFileSync(join(dir, 'me.wav.enc')).equals(before)).toBe(true)
  expect(start.mock.calls[1][1]).toMatchObject(append)
  await finish()
  expect(temp).not.toBe('')
  expect(existsSync(temp)).toBe(false)
  expect(existsSync(work)).toBe(false)
  await expectRetained(audio)
  expect(await backupFiles()).toEqual(['me.wav.enc', 'them.wav.enc'])
  const restarted = storage()
  await restarted.recover(() => true, () => false)
  restarted.assertComplete(dir)
  checkBothTones()
  expect(readdirSync(join(dir, 'original'))).toHaveLength(4)
  expect(readdirSync(join(dir, 'original')).every(name => name.endsWith('.enc'))).toBe(true)
  expect(await backupFiles()).toEqual(['me.wav.enc', 'them.wav.enc'])
  expect(await restarted.prepareAppend(dir)).toEqual({ part: 1, startMs: 2000 })
})

it('retains both inputs if encryption of the second joined track fails, and retries before another append', async () => {
  parts(dir)
  parts(dir, 1)
  let fail = true
  const audio = storage({ bridge: {
    decryptAudioToFile: bridge.decryptAudioToFile,
    encryptAudioFile: async (file, target, ext) => {
      if (fail && basename(dirname(target)) === '.escriba-joining' && basename(target) === 'them.wav.enc') throw new Error('disk full')
      return bridge.encryptAudioFile(file, target, ext)
    },
  } })
  await expect(audio.join(dir)).rejects.toThrow('disk full')
  await expectRetained(audio)
  fail = false
  expect((await audio.prepareAppend(dir)).startMs).toBe(2000)
  checkBothTones()
})

it('never offers a partial decryption to the helper and keeps the previous playback copy', async () => {
  parts(dir)
  writeFileSync(join(dir, 'me-clean.wav'), first[0])
  await storage().close(dir)
  const prepare = vi.fn()
  let temp = ''
  const audio = storage({ prepare, bridge: {
    encryptAudioFile: bridge.encryptAudioFile,
    decryptAudioToFile: async (file, dest) => {
      temp = dirname(dest)
      if (basename(file) === 'them.wav.enc') { writeFileSync(dest, 'incomplete'); throw new Error('bad block') }
      return bridge.decryptAudioToFile(file, dest)
    },
  } })
  await expect(audio.prepareAppend(dir)).rejects.toThrow('bad block')
  expect(prepare).not.toHaveBeenCalled()
  expect(existsSync(temp)).toBe(false)
  expect(readdirSync(dir).sort()).toEqual(['me-clean.wav.enc', 'me.wav.enc', 'them.wav.enc'])
  await expect(storage({ format: 'm4a' }).prepareAppend(dir)).rejects.toThrow('capturador')
  const serve = createEncryptedAudioHandler({ dirOf: () => dir, known: () => true, ready: async () => {}, exts: ['m4a'] })
  const res = await serve(new Request('yogurt-audio://' + id + '/me'))
  expect(Buffer.from(await res.arrayBuffer()).equals(first[0])).toBe(true)
})

it('keeps the numbered tracks if something outside deletes their decrypted copies before the join', async () => {
  parts(dir)
  parts(dir, 1)
  const audio = storage({ bridge: {
    encryptAudioFile: bridge.encryptAudioFile,
    decryptAudioToFile: async (file, dest) => {
      for (const copy of readdirSync(dirname(dest))) rmSync(join(dirname(dest), copy))
      return bridge.decryptAudioToFile(file, dest)
    },
  } })
  await expect(audio.join(dir)).rejects.toThrow()
  await expectRetained(audio)
})

it('excludes legacy hard links, partial and joined files from the ZIP even before startup repair', async () => {
  parts(dir)
  await storage().close(dir)
  mkdirSync(join(dir, 'original'))
  mkdirSync(join(dir, '.resume-a12345'))
  writeFileSync(join(dir, '.resume-a12345', 'me.wav'), first[0])
  writeFileSync(join(dir, 'them.joined.m4a'), first[1])
  linkSync(join(dir, 'them.joined.m4a'), join(dir, 'original', 'old-them.1.m4a'))
  writeFileSync(join(dir, 'me.wav.joined'), first[0])
  writeFileSync(join(dir, 'me.joined.ogg'), second[0])
  writeFileSync(join(dir, 'me.wav.enc.tmp'), 'incomplete')
  expect(await backupFiles()).toEqual(['me.wav.enc', 'them.wav.enc'])
  await storage().recover(() => true, () => false)
  expect(readdirSync(dir).every(name => name.endsWith('.enc') || name.endsWith('.enc.tmp') || name === 'original')).toBe(true)
  const originals = readdirSync(join(dir, 'original'))
  expect(originals).toHaveLength(4)
  for (const file of originals) expect(plain(join(dir, 'original', file)).length).toBeGreaterThan(44)
  expect(await backupFiles()).toEqual(['me.wav.enc', 'them.wav.enc'])
})

it('protects a legacy temporary join even while original/ cannot be created', async () => {
  const audio = storage()
  parts(dir)
  await audio.close(dir)
  const original = join(dir, 'original')
  writeFileSync(original, 'unavailable')
  writeFileSync(join(dir, 'me.joined.m4a'), second[0])
  writeFileSync(join(dir, 'them.ogg.tmp'), second[1])
  await audio.recover(() => true, () => false)
  const pending = join(dir, '.escriba-originals')
  expect(readdirSync(dir).sort()).toEqual(['.escriba-originals', 'me.wav.enc', 'original', 'them.wav.enc'])
  expect(readdirSync(pending)).toHaveLength(2)
  for (const file of readdirSync(pending)) expect(plain(join(pending, file)).equals(second[file.includes('me.joined') ? 0 : 1])).toBe(true)
  expect(() => audio.assertComplete(dir)).toThrow('pendiente')
  expect(await backupFiles()).toEqual(['me.wav.enc', 'them.wav.enc'])
  rmSync(original)
  await audio.recover(() => true, () => false)
  expect(existsSync(pending)).toBe(false)
  expect(readdirSync(original)).toHaveLength(2)
  audio.assertComplete(dir)
})

it('cleans abandoned decrypted copies only for the profile being reopened', async () => {
  const abandoned: string[] = []
  const prepare = async (temp: string) => {
    abandoned.push(temp)
    return { part: 1, startMs: 0 }
  }
  const other = join(data, 'other', 'meetings')
  await storage({ prepare }).prepareAppend(dir)
  await storage({ prepare, meetingsDir: other }).prepareAppend(join(other, id))
  try {
    for (const temp of abandoned) {
      expect(existsSync(temp)).toBe(false)
      mkdirSync(join(temp, 'original'), { recursive: true, mode: 0o700 })
      writeFileSync(join(temp, 'original', 'old.wav'), first[0])
    }
    discardAbandonedJoins(root)
    expect(existsSync(abandoned[0])).toBe(false)
    expect(existsSync(abandoned[1])).toBe(true)
  } finally {
    for (const temp of abandoned) rmSync(temp, { recursive: true, force: true })
  }
})

it('al abrir borra la copia descifrada que dejó una lectura cortada, solo la de este perfil', async () => {
  const other = join(data, 'other', 'meetings', id)
  mkdirSync(other, { recursive: true })
  const left: string[] = []
  for (const folder of [dir, other]) {
    const wav = join(data, 'me.wav')
    writeFileSync(wav, first[0])
    await bridge.encryptAudioFile(wav, join(folder, 'me.wav.enc'), 'wav')
    const read = decryptedTrackIterable(join(folder, 'me.wav.enc'), async function* (copy) {
      left.push(dirname(copy))
      yield new Float32Array(1)
    })
    for await (const _ of read) break
  }
  for (const copy of left) {
    expect(dirname(copy)).toBe(join(data, 'temp'))
    expect(existsSync(copy)).toBe(false)
    // Como si la app se hubiera cerrado de golpe en medio de la lectura.
    mkdirSync(copy)
    writeFileSync(join(copy, 'me.wav'), first[0])
  }
  discardAbandonedJoins(root)
  expect(left.map(copy => existsSync(copy))).toEqual([false, true])
})

it('borra las copias que dejaron las versiones anteriores, y nada que solo se les parezca', () => {
  const temp = join(data, 'temp'), outside = join(data, 'outside')
  const old = 'escriba-audio-stream-aB3xY9', link = 'escriba-audio-stream-Zz9Yy8', file = 'escriba-audio-stream-aaaaaa'
  const similar = ['escriba-audio-stream-', 'escriba-audio-stream-notas', 'escriba-audio-stream-aB3xY9-2', 'mi-escriba-audio-stream-aB3xY9', 'escriba-audio-aB3xY9']
  for (const folder of [outside, ...[old, ...similar].map(name => join(temp, name))]) {
    mkdirSync(folder)
    writeFileSync(join(folder, 'me.wav'), first[0])
  }
  symlinkSync(outside, join(temp, link), 'junction')
  symlinkSync(outside, join(temp, old, 'afuera'), 'junction')
  writeFileSync(join(temp, file), '')
  discardAbandonedJoins(root)
  expect(readdirSync(temp).sort()).toEqual([link, file, ...similar].sort())
  expect(readdirSync(outside)).toEqual(['me.wav'])
})

it('refuses a raw hard link disguised as a final encrypted track and keeps the previous ZIP', async () => {
  parts(dir)
  await storage().close(dir)
  await backupFiles()
  const out = join(data, 'backup.zip'), previous = readFileSync(out)
  mkdirSync(join(dir, 'original'))
  writeFileSync(join(dir, 'original', 'old.m4a'), first[0])
  linkSync(join(dir, 'original', 'old.m4a'), join(dir, 'me.m4a.enc'))
  await expect(exportBackup({ db: store.db, meetingsDir: root, out, appVersion: 'test' })).rejects.toThrow()
  expect(readFileSync(out).equals(previous)).toBe(true)
  rmSync(join(dir, 'me.m4a.enc'))
  appendFileSync(join(dir, 'me.wav.enc'), first[1])
  await expect(exportBackup({ db: store.db, meetingsDir: root, out, appVersion: 'test' })).rejects.toThrow('cabecera')
  expect(readFileSync(out).equals(previous)).toBe(true)
})

it('finishes an interrupted encrypted replacement without appending either track twice', async () => {
  parts(dir)
  parts(dir, 1)
  const blocked = storage()
  const original = join(dir, 'original')
  writeFileSync(original, 'unavailable')
  await expect(blocked.join(dir)).rejects.toThrow()
  const staged = join(dir, '.escriba-joined')
  expect(readdirSync(staged).sort()).toEqual(['me.wav.enc', 'them.wav.enc'])
  rmSync(original)
  // A transient error disappearing before onMeetingStop runs must not release the deletion guard.
  await blocked.close(dir)
  expect(() => blocked.assertComplete(dir)).toThrow('pendiente')
  expect(plain(join(dir, 'me.wav.enc')).equals(first[0])).toBe(true)
  expect(existsSync(join(dir, 'part.1.json'))).toBe(true)
  mkdirSync(original)
  // Simulate a kill after replacing only the first encrypted output.
  renameSync(join(dir, 'me.wav.enc'), join(original, 'old-me.wav.enc'))
  renameSync(join(staged, 'me.wav.enc'), join(dir, 'me.wav.enc'))
  const again = vi.fn()
  const recovered = storage({ join: again })
  await recovered.recover(() => true, () => false)
  recovered.assertComplete(dir)
  expect(again).not.toHaveBeenCalled()
  checkBothTones()
  expect(readdirSync(dir).sort()).toEqual(['me.wav.enc', 'original', 'them.wav.enc'])
  expect(readdirSync(original)).toHaveLength(4)
})

it('never selects a partial clean mic if interrupted after committing a resumed recording', async () => {
  const start = vi.fn(() => new Capture({ stdin: new PassThrough(), stdout: new PassThrough(), kill: () => false, on: () => {} }))
  const audio = storage({ start })
  parts(dir)
  writeFileSync(join(dir, 'me-clean.wav'), first[0])
  await audio.close(dir)
  const live = audio.writerDir(dir)
  audio.start(dir, { part: 1, startMs: 900 })
  parts(live, 1)
  expect(() => audio.start(dir, { part: 1, startMs: 900 })).toThrow('Ya existe')
  expect(start).toHaveBeenCalledOnce()
  await audio.join(dir)
  writeFileSync(join(live, 'me-clean.wav'), second[0])
  const recovered = storage()
  await recovered.recover(() => true, () => false)
  recovered.assertComplete(dir)
  expect(existsSync(live)).toBe(false)
  expect(existsSync(join(dir, 'me-clean.wav.enc'))).toBe(false)
  checkBothTones()
})

it('fails closed on an incomplete input without stranding the unaffected track or mic in plaintext', async () => {
  const helper = vi.fn()
  const broken = storage({ join: helper, bridge: {
    decryptAudioToFile: bridge.decryptAudioToFile,
    encryptAudioFile: async (file, target, ext) => {
      if (basename(file) === 'me.wav') throw new Error('bad input')
      return bridge.encryptAudioFile(file, target, ext)
    },
  } })
  const live = broken.writerDir(dir)
  parts(live)
  parts(live, 1)
  writeFileSync(join(live, 'me-clean.wav.part'), second[0])
  await expect(broken.join(dir)).rejects.toThrow('bad input')
  await expect(broken.close(dir)).rejects.toThrow('bad input')
  expect(helper).not.toHaveBeenCalled()
  expect(readdirSync(live)).toEqual(['me.wav'])
  expect(plain(join(dir, 'them.wav.enc')).equals(first[1])).toBe(true)
  expect(() => broken.assertComplete(dir)).toThrow('pendiente')
  await broken.recover(() => true, () => false)
  expect(helper).not.toHaveBeenCalled()
  const recovered = storage()
  await recovered.recover(() => true, () => false)
  recovered.assertComplete(dir)
  checkBothTones()
})

it('encrypts before locking or quitting what could not be encrypted at Stop, and keeps the original if it fails again', async () => {
  let full = true
  const audio = storage({ bridge: {
    decryptAudioToFile: bridge.decryptAudioToFile,
    encryptAudioFile: async (file, target, ext) => {
      if (full && basename(file) === 'me.wav') throw new Error('disk full')
      return bridge.encryptAudioFile(file, target, ext)
    },
  } })
  const live = audio.writerDir(dir)
  parts(live)
  await expect(audio.close(dir)).rejects.toThrow('disk full')
  await audio.retryClose()
  expect(readFileSync(join(live, 'me.wav')).equals(first[0])).toBe(true)
  full = false
  await audio.retryClose()
  expect(existsSync(live)).toBe(false)
  tracks.forEach((track, i) => expect(plain(join(dir, track + '.wav.enc')).equals(first[i])).toBe(true))
  audio.assertComplete(dir)
  // resumed: these files belong to a recorder that is still writing
  await audio.prepareAppend(dir)
  parts(audio.writerDir(dir), 1)
  await audio.retryClose()
  expect(readdirSync(live).sort()).toEqual(['me.1.wav', 'part.1.json', 'them.1.wav'])
})

it('locking while quitting encrypts each track only once', async () => {
  let full = true
  const encrypted: string[] = []
  const audio = storage({ bridge: {
    decryptAudioToFile: bridge.decryptAudioToFile,
    encryptAudioFile: async (file, target, ext) => {
      if (full) throw new Error('disk full')
      encrypted.push(basename(file))
      return bridge.encryptAudioFile(file, target, ext)
    },
  } })
  parts(audio.writerDir(dir))
  await expect(audio.close(dir)).rejects.toThrow('disk full')
  full = false
  await Promise.all([audio.retryClose(), audio.retryClose()])
  expect(encrypted.sort()).toEqual(['me.wav', 'them.wav'])
  tracks.forEach((track, i) => expect(plain(join(dir, track + '.wav.enc')).equals(first[i])).toBe(true))
  audio.assertComplete(dir)
})

it.each(['at Stop', 'at the next launch'])('a continued recording that ended before any sound leaves the session as it was (%s)', async when => {
  parts(dir)
  await storage().close(dir)
  const before = tracks.map(track => readFileSync(join(dir, track + '.wav.enc')))
  const audio = storage()
  // the recorder notes when the part starts, and removes both tracks if nothing reached them
  writeFileSync(join(audio.writerDir(dir), 'part.1.json'), JSON.stringify({ startMs: 1000 }))
  if (when === 'at Stop') { await audio.join(dir); await audio.close(dir) }
  else await audio.recover(() => true, () => false)
  audio.assertComplete(dir)
  expect(readdirSync(dir).sort()).toEqual(['me.wav.enc', 'them.wav.enc'])
  tracks.forEach((track, i) => expect(readFileSync(join(dir, track + '.wav.enc')).equals(before[i])).toBe(true))
  expect(await audio.prepareAppend(dir)).toEqual({ part: 1, startMs: 1000 })
})

// A recorder killed before its first save (every 5 s) leaves an m4a without its index (moov), or an empty one: nothing can open it.
const m4a = (text: string) => Buffer.from('ftyp moov ' + text), cut = (text: string) => Buffer.from('ftyp mdat ' + text)
it.each([
  ['the second part', { 'me.m4a': m4a('A'), 'them.m4a': m4a('a'), 'me.1.m4a': cut('B'), 'them.1.m4a': cut('b'), 'me.2.m4a': m4a('C'), 'them.2.m4a': m4a('c') }, ['ftyp moov Aftyp moov C', 'ftyp moov aftyp moov c']],
  ['the last part', { 'me.m4a': m4a('A'), 'them.m4a': m4a('a'), 'me.1.m4a': cut('B'), 'them.1.m4a': Buffer.alloc(0) }, ['ftyp moov A', 'ftyp moov a']],
  ['the first part', { 'me.m4a': cut('A'), 'them.m4a': Buffer.alloc(0), 'me.1.m4a': m4a('B'), 'them.1.m4a': m4a('b') }, ['ftyp moov B', 'ftyp moov b']],
  ['one side of the first part, with nothing after it', { 'me.m4a': cut('A'), 'them.m4a': m4a('a'), 'them.1.m4a': m4a('b') }, [null, 'ftyp moov aftyp moov b']],
])('a part cut before its first save does not hold back the rest: %s', async (_which, files, joined) => {
  // as the real helper: one file it cannot open and it does nothing
  const read = (temp: string) => readdirSync(temp).filter(name => name.endsWith('.m4a')).map(name => {
    if (!readFileSync(join(temp, name)).includes('moov')) throw new Error('unreadable ' + name)
    return name
  })
  const audio = storage({ format: 'm4a',
    join: async temp => {
      read(temp)
      for (const track of tracks) {
        const main = join(temp, track + '.m4a'), rest = [1, 2].map(part => join(temp, `${track}.${part}.m4a`)).filter(file => existsSync(file))
        if (!rest.length) continue
        writeFileSync(main, Buffer.concat([main, ...rest].filter(file => existsSync(file)).map(file => readFileSync(file))))
        rest.forEach(file => rmSync(file))
      }
    },
    prepare: async temp => ({ part: 1, startMs: read(temp).length }) })
  for (const [name, bytes] of Object.entries(files)) {
    writeFileSync(join(dir, name), bytes)
    const part = /\.(\d)\./.exec(name)?.[1]
    if (part) writeFileSync(join(dir, `part.${part}.json`), JSON.stringify({ startMs: Number(part) * 1000 }))
  }
  await audio.join(dir)
  await audio.close(dir)
  audio.assertComplete(dir)
  tracks.forEach((track, i) => {
    const file = join(dir, track + '.m4a.enc')
    expect(existsSync(file) ? plain(file).toString() : null).toBe(joined[i])
  })
  expect(await audio.prepareAppend(dir)).toEqual({ part: 1, startMs: joined.filter(Boolean).length })
  // every file the recorder wrote is still there, encrypted and byte for byte
  const kept = readdirSync(join(dir, 'original')).map(name => join(dir, 'original', name)).map(file => bridge.audioEncMeta(file).plainSize ? plain(file).toString() : '')
  for (const bytes of Object.values(files)) expect([...kept, ...joined]).toContain(bytes.toString())
})

it('a session whose only recording was cut before its first save can be recorded into again', async () => {
  const prepare = vi.fn(async (temp: string) => ({ part: 1, startMs: readdirSync(temp).length }))
  const audio = storage({ format: 'm4a', prepare })
  writeFileSync(join(dir, 'me.m4a'), cut('A'))
  writeFileSync(join(dir, 'them.m4a'), cut('a'))
  expect(await audio.prepareAppend(dir)).toEqual({ part: 1, startMs: 0 })
  expect(readdirSync(join(dir, 'original'))).toHaveLength(2)
})

it('does not commit or delete on a successful helper exit with leftover numbered tracks', async () => {
  const audio = storage({ join: async () => {} })
  parts(dir)
  parts(dir, 1)
  await expect(audio.join(dir)).rejects.toThrow('sin unir')
  await audio.close(dir)
  await expectRetained(audio)
})

it('seals the live files before ASR ends and waits for the echo-free mic before reporting completion', async () => {
  const audio = storage()
  const live = audio.writerDir(dir)
  parts(live)
  let finish!: () => void
  const mic = new Promise<void>(resolve => { finish = resolve })
  let done = false
  const closing = audio.close(dir, mic).then(() => { done = true })
  await vi.waitFor(() => expect(readdirSync(dir).sort()).toEqual(['me.wav.enc', 'them.wav.enc']))
  expect(done).toBe(false)
  writeFileSync(join(live, 'me-clean.wav'), second[0])
  finish()
  await closing
  expect(existsSync(live)).toBe(false)
  expect(plain(join(dir, 'me-clean.wav.enc')).equals(second[0])).toBe(true)
  expect(await backupFiles()).toEqual(['me-clean.wav.enc', 'me.wav.enc', 'them.wav.enc'])
})

it('recovers a helper crash in the private writer directory, even when another session cannot be authenticated', async () => {
  const audio = storage()
  const broken = join(root, 'broken')
  mkdirSync(broken)
  parts(broken)
  await audio.close(broken)
  const corrupt = join(broken, 'me.wav.enc')
  const bytes = readFileSync(corrupt)
  bytes[bytes.length - 1] ^= 1
  writeFileSync(corrupt, bytes)
  parts(broken, 1)
  const live = audio.writerDir(dir)
  parts(live)
  parts(live, 1)
  const idle = join(root, 'active')
  mkdirSync(idle)
  parts(idle)
  const recovered = storage()
  await recovered.recover(() => true, key => key === 'active')
  expect(() => recovered.assertComplete(broken)).toThrow('pendiente')
  expect(readFileSync(corrupt).equals(bytes)).toBe(true)
  expect(existsSync(join(broken, 'part.1.json'))).toBe(true)
  expect(plain(join(broken, 'me.1.wav.enc')).equals(second[0])).toBe(true)
  expect(readdirSync(idle).sort()).toEqual(['me.wav', 'them.wav'])
  expect(existsSync(live)).toBe(false)
  recovered.assertComplete(dir)
  checkBothTones()
})

// writer-probe feeds synthetic WAVs through the actual encoder, without opening any devices.
// Use each helper for Work's own prepareAppend and rejoinInterrupted, even when testing Ogg on a Mac.
const mac = process.platform === 'darwin' ? process.env.YOGURT_AUDIO_TEST_BIN : undefined
for (const { label, format, helper } of [
  { label: 'legacy AAC', format: 'm4a', helper: mac },
  { label: 'HE-AAC', format: 'm4a', helper: mac },
  { label: 'Ogg Opus', format: 'ogg', helper: process.env.YOGURT_AUDIO_OGG_TEST_BIN },
] as const) {
  it.skipIf(!helper)('recovers the encrypted first second and exact originals on both tracks · ' + label, async ({ onTestFinished }) => {
    vi.stubEnv('YOGURT_FAKE', '0')
    vi.stubEnv('YOGURT_AUDIO_TEST', '1')
    const path = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
    onTestFinished(() => {
      if (path) Object.defineProperty(process, 'resourcesPath', path)
      else Reflect.deleteProperty(process, 'resourcesPath')
    })
    mkdirSync(join(data, 'bin'))
    const binary = join(data, 'bin', helperFile('audio', process.platform))
    copyFileSync(helper!, binary)
    Object.defineProperty(process, 'resourcesPath', { value: data, configurable: true })
    const originals = new Map<string, Buffer>()
    const generate = (part: boolean) => {
      const out = mkdtempSync(join(data, 'probe-'))
      const wav = tracks.map((track, i) => {
        const file = join(data, track + '.wav')
        writeFileSync(file, (part ? second : first)[i])
        return file
      })
      if (label === 'legacy AAC') {
        tracks.forEach((track, i) => execFileSync('/usr/bin/afconvert', ['-f', 'm4af', '-d', 'aac', wav[i], join(out, track + '.m4a')]))
      } else {
        execFileSync(binary, ['writer-probe', '--dir', out, '--me', wav[0], '--them', wav[1]], { input: 'finish\n', timeout: 10_000 })
      }
      for (const track of tracks) {
        const name = track + (part ? '.1' : '') + '.' + format
        renameSync(join(out, track + '.' + format), join(dir, name))
        originals.set(name, readFileSync(join(dir, name)))
      }
    }
    generate(false)
    const blocked = storage({ format, join: async temp => {
      writeFileSync(join(temp, 'original'), 'unavailable')
      execFileSync(binary, ['join', '--dir', temp], { stdio: 'pipe', timeout: 10_000 })
    } })
    await blocked.close(dir)
    const append = await blocked.prepareAppend(dir)
    expect(append.startMs).toBeGreaterThanOrEqual(950)
    expect(append.startMs).toBeLessThan(1250)
    generate(true)
    writeFileSync(join(dir, 'part.1.json'), JSON.stringify({ startMs: append.startMs }))
    await expect(blocked.join(dir)).rejects.toThrow()
    expect(readdirSync(dir).sort()).toEqual(['part.1.json', ...Array.from(originals.keys(), name => name + '.enc')].sort())
    const recovered = storage({ format })
    await recovered.recover(() => true, () => false)
    recovered.assertComplete(dir)
    expect(await backupFiles()).toEqual(tracks.map(track => track + '.' + format + '.enc'))
    const retained = join(dir, 'original'), saved = readdirSync(retained)
    expect(saved).toHaveLength(originals.size)
    for (const [name, bytes] of originals) {
      const file = saved.find(entry => entry.endsWith('-' + name + '.enc'))
      expect(file).toBeDefined()
      expect(plain(join(retained, file!)).equals(bytes)).toBe(true)
    }
    for (const [i, track] of tracks.entries()) {
      const file = join(data, track + '.' + format)
      await bridge.decryptAudioToFile(join(dir, track + '.' + format + '.enc'), file)
      const raw = execFileSync(binary, ['decode', file], { timeout: 10_000 })
      const samples = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4)
      for (const [ms, hz] of [[0, [220, 330][i]], [append.startMs, [440, 550][i]]]) {
        const span = samples.subarray((ms + 200) * 16, (ms + 700) * 16)
        const rms = Math.sqrt(span.reduce((sum, x) => sum + x * x, 0) / span.length)
        const crossings = span.reduce((n, x, j) => n + Number(j > 0 && span[j - 1] < 0 && x >= 0), 0)
        expect(rms).toBeGreaterThan(0.01)
        expect(crossings * 2).toBeCloseTo(hz, -1)
      }
    }
  }, 30_000)
}

it('removes only the derived plaintext mic when sealing that copy fails', async () => {
  parts(dir)
  await storage().close(dir)
  writeFileSync(join(dir,'me-clean.wav'), second[0])
  const broken = storage({ bridge: {
    decryptAudioToFile: bridge.decryptAudioToFile,
    encryptAudioFile: async () => { throw new Error('could not seal copy') },
  } })
  await expect(broken.close(dir)).rejects.toThrow('could not seal copy')
  expect(existsSync(join(dir,'me-clean.wav'))).toBe(false)
  expect(plain(join(dir,'me.wav.enc')).equals(first[0])).toBe(true)
  expect(plain(join(dir,'them.wav.enc')).equals(first[1])).toBe(true)
  broken.assertComplete(dir)
})
