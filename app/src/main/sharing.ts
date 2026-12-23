import { createHash } from 'node:crypto'
import { newShareKey, seal, shareLink, type SharedSummary, type SharedTranscript, type Sealed } from '../../../share/src/client'
import { docToMd } from '../shared/markdown'
import { transcriptDoc } from '../shared/exportNotes'
import type { SharedLink, ShareOptions, ShareProblem, ShareView, ShareUpdate } from '../shared/sharing'
import type { Store } from './store'

const API = 'https://share-api.yogurt.so/v1/shares'
const DAY = 86_400_000
const DEBOUNCE = 1500
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
type Secret = { key: string; ownerToken: string }
type Record = Omit<SharedLink, 'meetingDeleted'> & { secret?: string; summaryHash: string; transcriptHash: string; retry?: ShareUpdate | 'stop' }
type Storage = { isEncryptionAvailable(): boolean; getSelectedStorageBackend?(): string; encryptString(text: string): Buffer; decryptString(value: Buffer): string }
class ShareError extends Error { constructor(readonly problem: ShareProblem) { super('Sharing failed') } }

/** No plaintext fallback: a share must remain manageable without storing its credentials in the clear. */
export function shareSecrets(storage: Storage) {
  const ready = () => {
    if (!storage.isEncryptionAvailable() || process.platform === 'linux' && storage.getSelectedStorageBackend?.() === 'basic_text') throw new ShareError('storage')
  }
  return {
    seal(value: Secret) { ready(); return storage.encryptString(JSON.stringify(value)).toString('base64') },
    open(value: string): Secret {
      ready()
      const secret = JSON.parse(storage.decryptString(Buffer.from(value, 'base64'))) as Secret
      if (!/^[\w-]{43}$/.test(secret.key) || !/^[\w-]{43}$/.test(secret.ownerToken)) throw new ShareError('storage')
      return secret
    },
  }
}

/** All uploads are sealed here, using Node fetch; the renderer only chooses a meeting and settings. */
export function createSharing(d: { store: Store; storage: Storage; changed(): void; copy(text: string): Promise<void>; busy(id: string): boolean; progress?(id: string, phase: 'encrypting' | 'uploading'): void; fetch?: typeof fetch; now?: () => number }) {
  const { store } = d, secrets = shareSecrets(d.storage), now = d.now ?? Date.now
  const request = d.fetch ?? globalThis.fetch
  const locks = new Map<string, Promise<ShareView>>()
  // If the disk fills after an upload, Retry saves these credentials before doing any more work.
  const unsaved = new Map<string, Record>()
  const unsealed = new Map<string, Secret>()
  const pending = new Map<string, number>()
  const head = () => Number(store.db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM companion_changes').get()?.seq ?? 0)
  let cursor = head(), startup = true
  const all = (): Record[] => {
    const rows = store.db.prepare('SELECT payload FROM meeting_shares ORDER BY rowid DESC').all().map(r => JSON.parse(String(r.payload)) as Record)
    return [...unsaved.values(), ...rows.filter(r => !unsaved.has(r.id))]
  }
  const save = (record: Record) => {
    unsaved.set(record.id, record)
    try {
      const secret = unsealed.get(record.id)
      if (secret) record = { ...record, secret: secrets.seal(secret) }
      store.db.prepare('INSERT INTO meeting_shares (id, meeting_id, payload) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload').run(record.id, record.meetingId, JSON.stringify(record))
      unsaved.delete(record.id)
      unsealed.delete(record.id)
    } catch { throw new ShareError('storage') }
  }
  const expire = (r: Record): Record => {
    if (r.status === 'live' && r.expiresAt <= now()) {
      r = { ...r, status: 'expired', endedAt: r.expiresAt, secret: undefined, problem: undefined, retry: undefined }
      save(r)
    }
    return r
  }
  const latest = (id: string) => all().filter(r => r.meetingId === id).sort((a, b) => b.createdAt - a.createdAt)[0]
  const live = (id: string) => { const r = latest(id); return !!r && expire(r).status === 'live' }
  const publicRecord = (r: Record): SharedLink => {
    const { secret: _secret, summaryHash: _summary, transcriptHash: _transcript, retry: _retry, ...row } = expire(r)
    const outdated = row.status === 'live' && needsUpload(r)
    const meeting = store.meeting(row.meetingId)
    return { ...row, ...(outdated && !row.problem ? { problem: 'pending' as const } : {}), meetingDeleted: !meeting, ...(meeting?.trashedAt != null ? { meetingTrashed: true } : {}) }
  }
  const summary = (id: string): SharedSummary | undefined => {
    const meeting = store.meeting(id)
    if (!meeting) return
    const notes = store.notes(id)
    return { v: 1, title: meeting.title, startedAt: meeting.startedAt,
      durationMs: meeting.durationMs ?? (meeting.endedAt == null ? null : Math.max(0, meeting.endedAt - meeting.startedAt)),
      people: meeting.attendees.map(person => person.name), summary: notes.enhanced ?? notes.mine }
  }
  const transcript = (id: string): SharedTranscript => ({ v: 1, text: docToMd(transcriptDoc(store.segments(id), { gap: true })) })
  const needsUpload = (r: Record) => {
    const content = summary(r.meetingId)
    return !!content && (hash(content) !== r.summaryHash || r.transcript && hash(transcript(r.meetingId)) !== r.transcriptHash)
  }
  const get = (id: string): ShareView => {
    const content = summary(id), record = latest(id), r = record && expire(record), shared = r && publicRecord(r)
    const view: ShareView = { meetingId: id, title: content?.title ?? r?.title ?? '', startedAt: content?.startedAt ?? r?.startedAt ?? 0,
      summary: content?.summary ?? '', available: !!content && store.meeting(id)?.trashedAt == null,
      ...(shared ? { share: shared, problem: shared.problem } : {}) }
    if (r?.status === 'live' && r.secret) {
      try { view.url = shareLink('https://yogurt.so', r.id, secrets.open(r.secret).key) }
      catch { view.problem = 'storage' }
    }
    return view
  }
  const send = async (method: 'POST' | 'PUT' | 'DELETE', id?: string, token?: string, body?: unknown) => {
    try {
      return await request(id ? `${API}/${id}` : API, { method, redirect: 'error', signal: AbortSignal.timeout(30_000),
        headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}) })
    } catch { throw new ShareError('network') }
  }
  const checkedSeal = async (key: string, part: 'summary' | 'transcript', value: unknown) => {
    const sealed = await seal(key, part, value)
    if (sealed.data.length > (part === 'summary' ? 300_000 : 3_000_000)) throw new ShareError('too-large')
    return sealed
  }
  const accept = (response: Response, r: Record) => {
    if (response.status === 404) { save({ ...r, status: 'expired', endedAt: now(), secret: undefined, problem: undefined, retry: undefined }); return false }
    if (!response.ok) throw new ShareError(response.status === 413 ? 'too-large' : 'network')
    return true
  }
  const run = (id: string, action: () => Promise<void>): Promise<ShareView> => {
    // Serialize edits, settings changes and stops, including a click arriving during an automatic update.
    const previous = locks.get(id) ?? Promise.resolve(undefined)
    const work = previous.then(async () => {
      try {
        for (const r of unsaved.values()) if (r.meetingId === id) save(r)
        await action()
        return get(id)
      } catch (error) {
        const problem = error instanceof ShareError ? error.problem : 'storage'
        const r = latest(id)
        if (r) { try { save({ ...r, problem }) } catch { /* Retained in memory for Retry. */ } }
        try { return { ...get(id), problem } } catch { return { meetingId: id, title: '', startedAt: 0, summary: '', available: false, problem } }
      } finally { d.changed() }
    })
    locks.set(id, work)
    void work.finally(() => { if (locks.get(id) === work) locks.delete(id) })
    return work
  }
  const update = (id: string, options?: ShareUpdate) => run(id, async () => {
    const saved = latest(id), r = saved && expire(saved)
    if (!r || r.status !== 'live') return
    if (!options && store.meeting(id)?.trashedAt != null) return
    if (d.busy(id)) { if (options) { save({ ...r, retry: options }); throw new ShareError('busy') } pending.set(id, now()); return }
    const content = summary(id)
    if (!content && !options) return
    if (!content && options?.transcript && !r.transcript) throw new ShareError('unavailable')
    const include = options?.transcript ?? r.transcript
    const words = include && content ? transcript(id) : null
    if (options) save({ ...r, retry: options })
    const summaryHash = content ? hash(content) : r.summaryHash, transcriptHash = include && !content ? r.transcriptHash : hash(words)
    const body: { summary?: Sealed; transcript?: Sealed | null; expiresAt?: number } = {}
    const secret = secrets.open(r.secret!)
    if (summaryHash !== r.summaryHash) body.summary = await checkedSeal(secret.key, 'summary', content)
    if (transcriptHash !== r.transcriptHash) body.transcript = words ? await checkedSeal(secret.key, 'transcript', words) : null
    if (options?.days) body.expiresAt = now() + options.days * DAY
    if (!Object.keys(body).length) { if (r.problem || r.retry || options) save({ ...r, problem: undefined, retry: undefined }); return }
    if (!accept(await send('PUT', r.id, secret.ownerToken, body), r)) return
    save({ ...r, title: content?.title ?? r.title, startedAt: content?.startedAt ?? r.startedAt, summaryHash, transcriptHash, transcript: include,
      expiresAt: body.expiresAt ?? r.expiresAt, problem: undefined, retry: undefined })
  })
  const copy = async (id: string): Promise<ShareView> => {
    const view = get(id)
    if (!view.url) return view
    try { await d.copy(view.url); return { ...view, copied: true } }
    catch { return { ...view, problem: 'clipboard' } }
  }
  const stop = (id: string) => run(id, async () => {
    pending.delete(id)
    const saved = latest(id), r = saved && expire(saved)
    if (!r || r.status !== 'live') return
    save({ ...r, retry: 'stop' })
    const { ownerToken } = secrets.open(r.secret!)
    if (accept(await send('DELETE', r.id, ownerToken), r)) save({ ...r, status: 'ended', endedAt: now(), secret: undefined, problem: undefined, retry: undefined })
    pending.delete(id)
  })
  return {
    get,
    list: (): SharedLink[] => all().map(publicRecord),
    copy,
    create: async (id: string, options: ShareOptions) => {
      const view = await run(id, async () => {
        const previous = latest(id)
        if (previous && expire(previous).status === 'live') { if (previous.problem === 'storage') save({ ...previous, problem: undefined }); return }
        const content = summary(id)
        if (!content || store.meeting(id)?.trashedAt != null) throw new ShareError('unavailable')
        if (d.busy(id)) throw new ShareError('busy')
        const key = newShareKey()
        secrets.seal({ key, ownerToken: key }) // Check the keychain before uploading anything.
        const words = options.transcript ? transcript(id) : null
        const expiresAt = now() + options.days * DAY
        d.progress?.(id, 'encrypting')
        const body = { summary: await checkedSeal(key, 'summary', content), ...(words ? { transcript: await checkedSeal(key, 'transcript', words) } : {}), expiresAt }
        d.progress?.(id, 'uploading')
        const response = await send('POST', undefined, undefined, body)
        if (response.status === 404) throw new ShareError('expired')
        if (response.status !== 201) throw new ShareError(response.status === 413 ? 'too-large' : 'network')
        const value = await response.json().catch(() => { throw new ShareError('network') }) as { id?: unknown; ownerToken?: unknown }
        if (!value || typeof value.id !== 'string' || !/^[\w-]{22}$/.test(value.id) || typeof value.ownerToken !== 'string' || !/^[\w-]{43}$/.test(value.ownerToken)) throw new ShareError('network')
        unsealed.set(value.id, { key, ownerToken: value.ownerToken })
        save({ id: value.id, meetingId: id, title: content.title, startedAt: content.startedAt, createdAt: now(), expiresAt,
          transcript: options.transcript, status: 'live', summaryHash: hash(content), transcriptHash: hash(words) })
      })
      return view.problem ? view : copy(id)
    },
    update,
    stop,
    retry: (id: string) => { const wanted = latest(id)?.retry; return wanted === 'stop' ? stop(id) : update(id, wanted) },
    live,
    /** Moved to the Trash or deleted for good: a live link stops the way Stop sharing stops it. A failed stop stays live and waits for Retry. */
    end: async (id: string) => {
      try { if (live(id)) await stop(id) } catch { /* Unreadable records: the link stays live, and Shared links says so. */ }
    },
    /** Waits for link work already started for this meeting, such as the stop that moving it to the Trash began */
    settled: async (id: string) => { await locks.get(id) },
    /** Recover missed uploads once at startup, then read local changes without a network retry loop. */
    tick: async () => {
      const top = head()
      if (top < cursor) cursor = top
      const changes = store.db.prepare('SELECT entity, entity_id FROM companion_changes WHERE seq > ? AND seq <= ?').all(cursor, top)
      cursor = top
      if (!startup && !changes.length && !pending.size) return
      const live = all().filter(r => r.status === 'live' && r.expiresAt > now() && !r.retry)
      if (startup) {
        startup = false
        for (const r of live) if (needsUpload(r)) pending.set(r.meetingId, now() - DEBOUNCE)
      }
      for (const change of changes) for (const r of live) {
        if ((['meeting', 'notes', 'segments'].includes(String(change.entity)) && change.entity_id === r.meetingId) || change.entity === 'people') pending.set(r.meetingId, now())
      }
      for (const [id, at] of pending) if (now() - at >= DEBOUNCE) { pending.delete(id); if (!latest(id)?.retry) await update(id) }
    },
  }
}
