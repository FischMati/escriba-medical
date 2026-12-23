import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { openStore, type Store } from '../src/main/store'
import { createSharing, shareSecrets } from '../src/main/sharing'
import { newShareKey, open, parseLink, type SharedSummary, type SharedTranscript } from '../../share/src/client'
import { isShareOptions, isShareUpdate } from '../src/shared/sharing'
import { moveToTrash } from '../src/main/trash'
import { applyOp } from '../src/main/companion/records'

const token = (bytes: number) => randomBytes(bytes).toString('base64url')
const day = 86_400_000
const handlers = new Map<string, (...args: any[]) => any>()
const systemKey = randomBytes(32)
const storage = {
  isEncryptionAvailable: vi.fn(() => true),
  getSelectedStorageBackend: vi.fn(() => 'keychain'),
  encryptString: vi.fn((text: string) => {
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', systemKey, iv)
    const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), data])
  }),
  decryptString: vi.fn((value: Buffer) => {
    const decipher = createDecipheriv('aes-256-gcm', systemKey, value.subarray(0, 12))
    decipher.setAuthTag(value.subarray(12, 28))
    return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString('utf8')
  }),
}
vi.mock('electron', () => ({ ipcMain: { handle: (name: string, fn: (...args: any[]) => any) => handlers.set(name, fn) }, safeStorage: storage, clipboard: { writeText: vi.fn() } }))

let store: Store, service: ReturnType<typeof createSharing>, clock: number, meetingId: string
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>, copy: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>, busy: boolean
const opts = { days: 30 as const, transcript: false }
const makeService = () => createSharing({ store, storage, changed: vi.fn(), copy, busy: () => busy, fetch: fetcher, now: () => clock })
const body = (call = -1) => JSON.parse(fetcher.mock.calls.at(call)![1]!.body as string)
const advance = async (ms: number) => { clock += ms; await service.tick() }

beforeEach(() => {
  vi.clearAllMocks(); storage.isEncryptionAvailable.mockReturnValue(true); storage.getSelectedStorageBackend.mockReturnValue('keychain')
  clock = Date.now(); busy = false; copy = vi.fn(async () => {})
  store = openStore(':memory:')
  meetingId = store.createMeeting({ title: 'Project review', startedAt: clock - 1000, endedAt: clock, app: null, eventId: null, attendees: [{ name: 'Demo Person', email: null }], state: 'done' }).id
  store.setNotes(meetingId, { mine: 'Private working notes', enhanced: '## Plan\n\nA fictional summary.' })
  store.addSegments([{ meetingId, track: 'me', startMs: 0, endMs: 1000, text: 'Fictional transcript.', speaker: null }])
  fetcher = vi.fn<typeof fetch>(async (_url, init) => init?.method === 'POST'
    ? new Response(JSON.stringify({ id: token(16), ownerToken: token(32) }), { status: 201 }) : new Response(null, { status: 204 }))
  service = makeService()
})
afterEach(() => { store.close(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.clearAllTimers(); vi.useRealTimers() })

describe('encrypted sharing', () => {
  it('creates and copies a link, sends only ciphertext to the fixed API, and reopens locally', async () => {
    const result = await service.create(meetingId, opts), parsed = parseLink(result.url!)!
    expect(await open<SharedSummary>(parsed.key, 'summary', body().summary)).toMatchObject({ v: 1, title: 'Project review', summary: '## Plan\n\nA fictional summary.', people: ['Demo Person'], durationMs: 1000 })
    expect(body()).not.toHaveProperty('transcript')
    expect(body().expiresAt).toBe(clock + 30 * day)
    expect(fetcher.mock.calls[0][0]).toBe('https://share-api.yogurt.so/v1/shares')
    const init = fetcher.mock.calls[0][1]!
    expect(init.redirect).toBe('error'); expect(init.headers).not.toHaveProperty('Origin')
    expect(init.body).not.toContain('fictional'); expect(init.body).not.toContain(parsed.key)
    expect(copy).toHaveBeenCalledWith(result.url)
    const saved = JSON.stringify(store.db.prepare('SELECT * FROM meeting_shares').all())
    expect(saved).not.toContain(parsed.key); expect(saved).not.toContain(result.url!)
    expect(result).not.toHaveProperty('ownerToken'); expect(service.list()[0]).not.toHaveProperty('url')
    service = makeService()
    expect(service.get(meetingId).url).toBe(result.url)
    await advance(60_000)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it('seals the optional transcript separately', async () => {
    const result = await service.create(meetingId, { ...opts, transcript: true })
    const key = parseLink(result.url!)!.key
    expect(await open<SharedTranscript>(key, 'transcript', body().transcript)).toMatchObject({ v: 1, text: expect.stringContaining('Fictional transcript.') })
    await expect(open(key, 'summary', body().transcript)).rejects.toThrow()
  })
  it('debounces edits, uses the same key and link, and uploads only changed parts', async () => {
    const first = await service.create(meetingId, { ...opts, transcript: true }), key = parseLink(first.url!)!.key
    store.setNotes(meetingId, { enhanced: 'One' }); await service.tick(); await advance(500)
    store.setNotes(meetingId, { enhanced: 'Two' }); await service.tick(); await advance(1499)
    expect(fetcher).toHaveBeenCalledTimes(1)
    await advance(1)
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(fetcher.mock.calls[1][1]?.method).toBe('PUT')
    expect(body()).not.toHaveProperty('transcript'); expect(body()).not.toHaveProperty('expiresAt')
    expect(await open<SharedSummary>(key, 'summary', body().summary)).toMatchObject({ summary: 'Two' })
    expect(service.get(meetingId).url).toBe(first.url)
    expect((fetcher.mock.calls[1][1]?.headers as Record<string, string>).Authorization).toMatch(/^Bearer /)
  })
  it('ignores unchanged shared content, personal notes and unshared transcript edits', async () => {
    await service.create(meetingId, opts)
    store.setNotes(meetingId, { mine: 'More private notes' })
    store.addSegments([{ meetingId, track: 'me', startMs: 1000, endMs: 2000, text: 'Not shared', speaker: null }])
    await service.tick(); await advance(1500); await service.update(meetingId)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it('removes the transcript with null and leaves the expiry untouched', async () => {
    const first = await service.create(meetingId, { ...opts, transcript: true })
    const result = await service.update(meetingId, { transcript: false })
    expect(body()).toEqual({ transcript: null }); expect(result.share?.transcript).toBe(false)
    expect(result.url).toBe(first.url); expect(result.share?.expiresAt).toBe(first.share?.expiresAt)
    await service.update(meetingId, { transcript: false }); expect(fetcher).toHaveBeenCalledTimes(2)
    store.setNotes(meetingId, { enhanced: 'A later edit' }); await service.tick(); await advance(1500)
    expect(fetcher).toHaveBeenCalledTimes(3)
  })
  it('keeps stopped history and creates a fresh key when shared again', async () => {
    const first = await service.create(meetingId, opts)
    expect((await service.stop(meetingId)).share?.status).toBe('ended')
    expect(fetcher.mock.calls.at(-1)![1]?.method).toBe('DELETE')
    expect(service.get(meetingId).url).toBeUndefined()
    expect(JSON.stringify(store.db.prepare('SELECT * FROM meeting_shares').all())).not.toContain('secret')
    clock++
    const next = await service.create(meetingId, opts)
    expect(parseLink(next.url!)!.key).not.toBe(parseLink(first.url!)!.key)
    expect(service.list()).toHaveLength(2)
  })
  it.each(['update', 'stop'] as const)('a 404 during %s expires the link without losing local notes', async method => {
    await service.create(meetingId, opts)
    store.setNotes(meetingId, { enhanced: 'Changed' })
    fetcher.mockResolvedValueOnce(new Response(null, { status: 404 }))
    const result = await service[method](meetingId)
    expect(result.share?.status).toBe('expired'); expect(result.url).toBeUndefined()
    expect(store.notes(meetingId).enhanced).toBe('Changed')
  })
  it('expires locally without a request and cannot copy an expired link', async () => {
    await service.create(meetingId, { days: 1, transcript: false }); copy.mockClear()
    clock += day
    expect((await service.copy(meetingId)).share?.status).toBe('expired')
    expect(copy).not.toHaveBeenCalled(); expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it('preserves the last confirmed settings on a failed update and retries explicitly', async () => {
    const first = await service.create(meetingId, { ...opts, transcript: true })
    fetcher.mockRejectedValueOnce(new Error('offline'))
    const failed = await service.update(meetingId, { transcript: false })
    expect(failed.problem).toBe('network'); expect(failed.share?.transcript).toBe(true); expect(failed.url).toBe(first.url)
    await advance(60_000); expect(fetcher).toHaveBeenCalledTimes(2)
    expect((await service.update(meetingId, { transcript: false })).share?.transcript).toBe(false)
  })
  it('a failed stop remains live and retry deletes the same share', async () => {
    const first = await service.create(meetingId, opts)
    fetcher.mockResolvedValueOnce(new Response(null, { status: 500 }))
    expect((await service.stop(meetingId)).share?.status).toBe('live')
    service = makeService()
    await advance(60_000); expect(fetcher).toHaveBeenCalledTimes(2)
    expect((await service.retry(meetingId)).share?.status).toBe('ended')
    expect(fetcher.mock.calls[2][1]?.method).toBe('DELETE')
    expect(fetcher.mock.calls[1][0]).toBe(fetcher.mock.calls[2][0])
    expect(store.notes(meetingId).enhanced).toBe(first.summary)
  })
  it('retains failed settings across reopening without automatically applying them', async () => {
    await service.create(meetingId, { ...opts, transcript: true })
    fetcher.mockRejectedValueOnce(new Error('offline'))
    await service.update(meetingId, { transcript: false, days: 7 })
    service = makeService()
    store.setNotes(meetingId, { enhanced: 'An edit while the failed operation is pending' })
    await service.tick(); await advance(60_000)
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect((await service.retry(meetingId)).share).toMatchObject({ transcript: false, expiresAt: clock + 7 * day })
    expect(body()).toMatchObject({ transcript: null, expiresAt: clock + 7 * day })
  })
  it('recovers an edit missed by the debounce on startup, then sends nothing on another startup', async () => {
    const first = await service.create(meetingId, opts)
    store.setNotes(meetingId, { enhanced: 'Saved just before restart' })
    await service.tick(); await advance(1499)
    expect(fetcher).toHaveBeenCalledTimes(1)
    service = makeService()
    expect(service.get(meetingId).problem).toBe('pending')
    expect(service.list()[0].problem).toBe('pending')
    await service.tick()
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(fetcher.mock.calls[1][1]?.method).toBe('PUT')
    expect(await open<SharedSummary>(parseLink(first.url!)!.key, 'summary', body().summary)).toMatchObject({ summary: 'Saved just before restart' })
    expect(body()).not.toHaveProperty('expiresAt'); expect(body()).not.toHaveProperty('transcript')
    expect(service.get(meetingId)).toMatchObject({ url: first.url, share: { expiresAt: first.share!.expiresAt } })
    expect(service.get(meetingId).problem).toBeUndefined()
    service = makeService(); await advance(60_000)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
  it('recovers an offline transcript update on startup without uploading the unchanged summary', async () => {
    const first = await service.create(meetingId, { ...opts, transcript: true })
    store.addSegments([{ meetingId, track: 'me', startMs: 1000, endMs: 2000, text: 'Added while offline.', speaker: null }])
    fetcher.mockRejectedValueOnce(new Error('offline'))
    await service.tick(); await advance(1500)
    expect(service.get(meetingId).problem).toBe('network')
    service = makeService(); await service.tick()
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(body()).not.toHaveProperty('summary'); expect(body()).not.toHaveProperty('expiresAt')
    expect(await open<SharedTranscript>(parseLink(first.url!)!.key, 'transcript', body().transcript)).toMatchObject({ text: expect.stringContaining('Added while offline.') })
    expect(service.get(meetingId).problem).toBeUndefined()
    service = makeService(); await advance(60_000)
    expect(fetcher).toHaveBeenCalledTimes(3)
  })
  it('attempts startup recovery once and leaves a failed upload for Retry or the next startup', async () => {
    await service.create(meetingId, opts)
    store.setNotes(meetingId, { enhanced: 'Saved before quitting offline' })
    service = makeService()
    fetcher.mockRejectedValueOnce(new Error('offline'))
    await service.tick()
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(service.get(meetingId).problem).toBe('network')
    await advance(1500); await advance(60_000)
    expect(fetcher).toHaveBeenCalledTimes(2)
    service = makeService(); await service.tick()
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(service.get(meetingId).problem).toBeUndefined()
  })
  it('checks every live link on startup but ignores private and unshared changes', async () => {
    const second = store.createMeeting({ title: 'Second note', startedAt: clock, endedAt: clock, app: null, eventId: null, attendees: [], state: 'done' }).id
    store.setNotes(second, { enhanced: 'Second shared summary' })
    const first = await service.create(meetingId, opts), other = await service.create(second, opts)
    store.updateMeeting(meetingId, { title: 'Renamed before quitting' })
    store.setNotes(second, { enhanced: 'Second missed edit' })
    service = makeService(); await service.tick()
    expect(fetcher.mock.calls.slice(2).map(call => call[0]).sort()).toEqual([first, other].map(view => `https://share-api.yogurt.so/v1/shares/${view.share!.id}`).sort())
    store.setNotes(meetingId, { mine: 'Private notes are not in the shared summary' })
    store.addSegments([{ meetingId, track: 'me', startMs: 1000, endMs: 2000, text: 'Unshared transcript edit.', speaker: null }])
    service = makeService(); await service.tick()
    expect(fetcher).toHaveBeenCalledTimes(4)
  })
  it.each(['ended', 'expired', 'trashed', 'deleted'] as const)('does not resend a %s meeting or link on startup', async state => {
    await service.create(meetingId, opts)
    if (state === 'ended') await service.stop(meetingId)
    if (state === 'expired') clock += 31 * day
    if (state === 'trashed') store.trashMeeting(meetingId)
    store.setNotes(meetingId, { enhanced: 'Do not upload this change' })
    if (state === 'deleted') store.deleteMeeting(meetingId)
    const calls = fetcher.mock.calls.length
    service = makeService(); await service.tick(); await advance(60_000)
    expect(fetcher).toHaveBeenCalledTimes(calls)
  })
  it('waits for a summary already being generated at startup before recovering its link', async () => {
    const first = await service.create(meetingId, opts)
    busy = true; store.setNotes(meetingId, { enhanced: 'Partial summary at startup' })
    service = makeService(); await service.tick(); await advance(1500)
    expect(fetcher).toHaveBeenCalledTimes(1)
    busy = false; store.setNotes(meetingId, { enhanced: 'Completed summary after startup' })
    await service.tick(); await advance(1500)
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(await open<SharedSummary>(parseLink(first.url!)!.key, 'summary', body().summary)).toMatchObject({ summary: 'Completed summary after startup' })
  })
  it('retains credentials if secure storage becomes unavailable after the server creates a link', async () => {
    fetcher.mockImplementationOnce(async () => {
      storage.isEncryptionAvailable.mockReturnValue(false)
      return new Response(JSON.stringify({ id: token(16), ownerToken: token(32) }), { status: 201 })
    })
    expect((await service.create(meetingId, opts)).problem).toBe('storage')
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM meeting_shares').get()?.n).toBe(0)
    storage.isEncryptionAvailable.mockReturnValue(true)
    const retried = await service.create(meetingId, opts)
    expect(retried.problem).toBeUndefined(); expect(retried.copied).toBe(true)
    expect(fetcher).toHaveBeenCalledTimes(1)
    service = makeService()
    expect(service.get(meetingId).url).toBe(retried.url)
  })
  it('offers a fresh share after a create returns 404', async () => {
    fetcher.mockResolvedValueOnce(new Response(null, { status: 404 }))
    expect((await service.create(meetingId, opts)).problem).toBe('expired')
    expect((await service.create(meetingId, opts)).url).toBeTruthy()
  })
  it('sanitizes a malformed create response', async () => {
    fetcher.mockResolvedValueOnce(new Response('null', { status: 201 }))
    expect((await service.create(meetingId, opts)).problem).toBe('network')
  })
  it('records an automatic update failure without retrying on a timer', async () => {
    await service.create(meetingId, opts); store.setNotes(meetingId, { enhanced: 'New text' })
    fetcher.mockRejectedValueOnce(new Error('offline'))
    await service.tick(); await advance(1500); await advance(60_000)
    expect(fetcher).toHaveBeenCalledTimes(2); expect(service.get(meetingId).problem).toBe('network')
    expect((await service.update(meetingId)).problem).toBeUndefined()
  })
  it('does not upload while the summary is being generated', async () => {
    await service.create(meetingId, opts); busy = true
    store.setNotes(meetingId, { enhanced: 'Partial' }); await service.tick(); await advance(1500)
    expect(fetcher).toHaveBeenCalledTimes(1)
    busy = false; store.setNotes(meetingId, { enhanced: 'Finished' }); await service.tick(); await advance(1500)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
  it('remembers a settings change refused while the summary is generating', async () => {
    await service.create(meetingId, opts); busy = true
    expect((await service.update(meetingId, { days: 7 })).problem).toBe('busy')
    busy = false
    expect((await service.retry(meetingId)).share?.expiresAt).toBe(clock + 7 * day)
    expect(body()).toEqual({ expiresAt: clock + 7 * day })
  })
  it('keeps a deleted meeting manageable and never uploads other meetings', async () => {
    await service.create(meetingId, { ...opts, transcript: true }); store.deleteMeeting(meetingId)
    await service.tick(); await advance(1500)
    expect(fetcher).toHaveBeenCalledTimes(1); expect(service.list()[0].meetingDeleted).toBe(true)
    expect((await service.update(meetingId, { days: 1, transcript: false })).problem).toBeUndefined()
    expect(body()).toEqual({ expiresAt: clock + day, transcript: null })
    expect((await service.update(meetingId, { transcript: true })).problem).toBe('unavailable')
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect((await service.stop(meetingId)).share?.status).toBe('ended')
  })
  it('does not duplicate a concurrent create', async () => {
    const [a, b] = await Promise.all([service.create(meetingId, opts), service.create(meetingId, opts)])
    expect(a.url).toBe(b.url); expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it('serializes an in-flight update before stop', async () => {
    await service.create(meetingId, opts)
    let finish!: (response: Response) => void
    fetcher.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    store.setNotes(meetingId, { enhanced: 'Latest' })
    const updating = service.update(meetingId)
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    const stopping = service.stop(meetingId)
    expect(fetcher).toHaveBeenCalledTimes(2)
    finish(new Response(null, { status: 204 }))
    await updating; expect((await stopping).share?.status).toBe('ended')
    expect(fetcher.mock.calls.map(call => call[1]?.method)).toEqual(['POST', 'PUT', 'DELETE'])
  })
  it('shows a copy error without creating a second link', async () => {
    copy.mockRejectedValueOnce(new Error('clipboard unavailable'))
    const first = await service.create(meetingId, opts)
    expect(first.problem).toBe('clipboard'); expect(first.url).toBeTruthy()
    expect((await service.copy(meetingId)).copied).toBe(true); expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it.each(['locked', 'basic_text'])('refuses to upload with %s storage', async kind => {
    if (kind === 'locked') storage.isEncryptionAvailable.mockReturnValue(false)
    else { vi.stubGlobal('process', Object.create(process, { platform: { value: 'linux' } })); storage.getSelectedStorageBackend.mockReturnValue('basic_text') }
    expect((await service.create(meetingId, opts)).problem).toBe('storage'); expect(fetcher).not.toHaveBeenCalled()
  })
  it('enforces encoded size limits before a request', async () => {
    store.setNotes(meetingId, { enhanced: 'x'.repeat(300_000) })
    expect((await service.create(meetingId, opts)).problem).toBe('too-large'); expect(fetcher).not.toHaveBeenCalled()
  })
  it('never logs server or keychain errors containing sensitive data', async () => {
    const warn = vi.spyOn(console, 'warn'), error = vi.spyOn(console, 'error'), log = vi.spyOn(console, 'log')
    const first = await service.create(meetingId, opts)
    fetcher.mockRejectedValueOnce(new Error(first.url))
    const result = await service.stop(meetingId)
    expect(result.problem).toBe('network'); expect(error).not.toHaveBeenCalled(); expect(warn).not.toHaveBeenCalled(); expect(log).not.toHaveBeenCalled()
  })
})

describe('sharing boundaries', () => {
  it('round-trips through safeStorage and validates unsealed credentials', () => {
    const secret = { key: newShareKey(), ownerToken: token(32) }, vault = shareSecrets(storage)
    const sealed = vault.seal(secret)
    expect(vault.open(sealed)).toEqual(secret); expect(sealed).not.toContain(secret.key)
    expect(storage.encryptString).toHaveBeenCalledWith(JSON.stringify(secret))
    storage.decryptString.mockReturnValueOnce('{}'); expect(() => vault.open(sealed)).toThrow()
  })
  it('accepts only the supported expiry options and booleans', () => {
    for (const days of [1, 7, 30]) expect(isShareOptions({ days, transcript: false })).toBe(true)
    for (const days of [0, -1, 31, Infinity, NaN, '30', null]) expect(isShareOptions({ days, transcript: false })).toBe(false)
    expect(isShareOptions({ ...opts, url: 'other' })).toBe(false)
    expect(isShareUpdate({ transcript: false })).toBe(true); expect(isShareUpdate({ transcript: 'false' })).toBe(false)
  })
  it('checks sender, frame and arguments at every new IPC boundary', async () => {
    vi.useFakeTimers(); vi.stubGlobal('fetch', fetcher)
    const { hookSharing } = await import('../src/main/sharingIpc')
    const sender = { mainFrame: {}, send: vi.fn() }, event = { sender, senderFrame: sender.mainFrame }
    hookSharing({ store, window: () => ({ webContents: sender, isDestroyed: () => false }) as never, busy: () => false })
    expect(fetcher).not.toHaveBeenCalled()
    for (const method of ['list', 'get', 'create', 'update', 'stop', 'copy', 'retry']) {
      const call = handlers.get(`sharing:${method}`)!
      expect(() => call({ ...event, senderFrame: {} }, meetingId, opts)).toThrow('Sharing unavailable')
      expect(() => call({ ...event, sender: {} }, meetingId, opts)).toThrow('Sharing unavailable')
      if (method !== 'list') expect(() => call(event, '../elsewhere', opts)).toThrow('Invalid')
    }
    expect(() => handlers.get('sharing:create')!(event, meetingId, { days: 90, transcript: true })).toThrow('Invalid')
    expect(() => handlers.get('sharing:update')!(event, meetingId, { transcript: true, url: 'elsewhere' })).toThrow('Invalid')
    await handlers.get('sharing:create')!(event, meetingId, opts)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it('leaves all network writes and encryption out of the renderer and preload', () => {
    for (const file of ['../src/renderer/src/components/ShareDialog.tsx', '../src/renderer/src/components/SharePreview.tsx', '../src/renderer/src/screens/SharedLinks.tsx', '../src/preload/index.ts']) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8')
      expect(source).not.toMatch(/fetch\(|XMLHttpRequest|sendBeacon|share-api\.yogurt|newShareKey|ownerToken|\.seal\(/)
    }
    const preload = readFileSync(new URL('../src/preload/index.ts', import.meta.url), 'utf8')
    for (const method of ['create', 'update', 'stop']) expect(preload).toContain(`ipcRenderer.invoke('sharing:${method}'`)
    const csp = readFileSync(new URL('../electron.vite.config.ts', import.meta.url), 'utf8')
    expect(csp).toContain("connect-src 'self'")
  })
})

describe('a meeting in the Trash is not shared', () => {
  // index.ts gives every route to the Trash (window, AI apps, iPhone) this same moved hook, and Delete forever ends the same way
  const trash = (id = meetingId) => moveToTrash(id, { store, moved: id => { void service.end(id) } })
  const methods = () => fetcher.mock.calls.map(call => call[1]?.method)
  it('moving it to the Trash stops its live link the way Stop sharing does, and a restore leaves it stopped', async () => {
    await service.create(meetingId, opts)
    expect(trash()).toBe('trashed')
    await service.settled(meetingId)
    expect(methods()).toEqual(['POST', 'DELETE'])
    expect(fetcher.mock.calls[1][0]).toBe(`https://share-api.yogurt.so/v1/shares/${service.list()[0].id}`)
    expect(service.list()[0]).toMatchObject({ status: 'ended', endedAt: clock, meetingTrashed: true })
    expect(service.get(meetingId).url).toBeUndefined()
    store.restoreMeeting(meetingId)
    await advance(60_000)
    expect(service.list()[0]).toMatchObject({ status: 'ended' }); expect(service.list()[0]).not.toHaveProperty('meetingTrashed')
    expect(methods()).toEqual(['POST', 'DELETE'])
  })
  it('a meeting without a live link goes to the Trash with no request', async () => {
    expect(trash()).toBe('trashed'); await service.settled(meetingId)
    expect(fetcher).not.toHaveBeenCalled()
    store.restoreMeeting(meetingId)
    await service.create(meetingId, opts); await service.stop(meetingId)
    expect(trash()).toBe('trashed'); await service.settled(meetingId)
    expect(methods()).toEqual(['POST', 'DELETE'])
  })
  it('the iPhone trash goes the same way', async () => {
    await service.create(meetingId, opts)
    applyOp(store, { kind: 'trash', meetingId }, { notesRewrite() {}, nowMs: () => clock, trashed: id => { void service.end(id) } })
    await service.settled(meetingId)
    expect(service.list()[0].status).toBe('ended')
  })
  it('offline: the link stays live, flagged, never re-uploaded, until Retry stops it', async () => {
    await service.create(meetingId, opts)
    fetcher.mockRejectedValueOnce(new TypeError('offline'))
    trash(); await service.settled(meetingId)
    expect(service.list()[0]).toMatchObject({ status: 'live', problem: 'network', meetingTrashed: true, meetingDeleted: false })
    store.setNotes(meetingId, { enhanced: 'Edited in the Trash' }); await service.tick(); await advance(1500)
    expect(methods()).toEqual(['POST', 'DELETE'])
    expect((await service.retry(meetingId)).share?.status).toBe('ended')
    expect(methods()).toEqual(['POST', 'DELETE', 'DELETE'])
  })
  it('settled waits for the stop the move began', async () => {
    await service.create(meetingId, opts)
    let finish!: (response: Response) => void
    fetcher.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    trash()
    let settled = false
    void service.settled(meetingId).then(() => { settled = true })
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    expect(settled).toBe(false)
    finish(new Response(null, { status: 204 }))
    await vi.waitFor(() => expect(settled).toBe(true))
    expect(service.list()[0].status).toBe('ended')
  })
  it('deleting for good stops a link left live (a failed stop, or one trashed before this rule)', async () => {
    await service.create(meetingId, opts)
    store.trashMeeting(meetingId); store.deleteMeeting(meetingId)
    expect(service.list()[0]).toMatchObject({ status: 'live', meetingDeleted: true })
    await service.end(meetingId)
    expect(service.list()[0]).toMatchObject({ status: 'ended', meetingDeleted: true })
    expect(methods()).toEqual(['POST', 'DELETE'])
    expect(service.live(meetingId)).toBe(false)
  })
  it('an expired link needs no request', async () => {
    await service.create(meetingId, { ...opts, days: 1 })
    clock += 2 * day
    expect(service.live(meetingId)).toBe(false)
    trash(); await service.settled(meetingId)
    expect(methods()).toEqual(['POST'])
  })
})
