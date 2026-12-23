import { createHmac } from 'node:crypto'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { cors } from 'hono/cors'
import type { Sealed } from './client.ts'
import { hashToken, newId, newOwnerToken } from './ids.ts'
import type { Outcome, ShareInput, Store } from './store.ts'

const DAY = 86_400_000

export type ApiOptions = {
  /** largest summary and transcript, in base64url characters */
  maxSummary?: number; maxTranscript?: number
  /** the longest a share lives; one sent without an expiry gets this */
  maxDays?: number
  /** where the client's address is: the right end of X-Forwarded-For (what the proxy in front saw) or a CDN's own header */
  ipHeader?: 'x-forwarded-for' | 'cf-connecting-ip'
  /** the key that hashes who made a share; unset, nothing about the address is kept */
  ipHashKey?: string
  now?: () => number
}

/**
 * The share API. Everything stored is sealed by the app (client.ts); the server keeps it, serves it and deletes it
 * when it expires or its owner stops sharing. Nothing here can read a meeting.
 */
/** a share id as newId makes them: 22 base64url characters */
const isId = (s: string | undefined) => !!s && /^[A-Za-z0-9_-]{22}$/.test(s)

/** an address as one network: IPv6 by its /64 (one household gets that many), IPv4 as itself, junk as one */
export function network(ip: string): string {
  if (ip.length > 45) return 'invalid'
  const v4 = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip)
  if (v4) return v4[1]
  if (!ip.includes(':')) return ip
  const [head, tail = ''] = ip.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0].split('::')
  const left = head ? head.split(':') : [], right = ip.includes('::') && tail ? tail.split(':') : []
  const full = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right]
  return full.slice(0, 4).map((h) => h.replace(/^0+(?=.)/, '')).join(':') + '::/64'
}

export function createApi(store: Store, o: ApiOptions = {}) {
  const maxSummary = o.maxSummary ?? 300_000, maxTranscript = o.maxTranscript ?? 3_000_000
  const maxMs = (o.maxDays ?? 30) * DAY, now = o.now ?? Date.now

  /** one sealed part: base64url only, a 96-bit IV, under max characters. Its contents can't be checked: the server can't open it */
  const sealed = (v: unknown, max: number): Sealed | null => {
    const { iv, data } = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
    const ok = (s: unknown, n: number): s is string => typeof s === 'string' && s.length > 0 && s.length <= n && /^[A-Za-z0-9_-]+$/.test(s)
    return ok(iv, 16) && iv.length === 16 && ok(data, max) ? { iv, data } : null
  }
  /** what a create or change sends; null when anything in it is wrong. Expiry: in the future and within maxDays; null is the longest */
  const parse = (b: unknown): Partial<ShareInput> | null => {
    if (!b || typeof b !== 'object' || Array.isArray(b)) return null
    const o = b as Record<string, unknown>, p: Partial<ShareInput> = {}, t = now()
    if ('summary' in o) { const s = sealed(o.summary, maxSummary); if (!s) return null; p.summary = s }
    if ('transcript' in o) { const s = o.transcript === null ? null : sealed(o.transcript, maxTranscript); if (s === null && o.transcript !== null) return null; p.transcript = s }
    if ('expiresAt' in o) {
      const e = o.expiresAt
      if (e === null) p.expiresAt = t + maxMs
      else if (typeof e === 'number' && Number.isFinite(e) && e > t && e <= t + maxMs) p.expiresAt = Math.round(e)
      else return null
    }
    return p
  }
  const owner = (c: Context) => { const h = c.req.header('authorization'); return hashToken(h?.startsWith('Bearer ') ? h.slice(7).trim() : '') }
  const answer = (r: Outcome) => ({ ok: 204, forbidden: 403, missing: 404 } as const)[r]
  const json = (c: Context) => c.req.json().catch(() => null)

  /** who made a share, as a keyed hash of their address; null without a key or an address */
  const creator = (c: Context): string | null => {
    if (!o.ipHashKey || !o.ipHeader) return null
    const raw = o.ipHeader === 'x-forwarded-for' ? c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim() : c.req.header(o.ipHeader)?.trim()
    return raw ? createHmac('sha256', o.ipHashKey).update(network(raw)).digest('base64url').slice(0, 22) : null
  }

  const app = new Hono()
  // nothing here may be cached: a share that was deleted or expired must be gone everywhere at once
  app.use('*', async (c, next) => { await next(); c.header('Cache-Control', 'no-store'); c.header('X-Content-Type-Options', 'nosniff') })
  // any viewer page may read; writing comes from the app, never from a web page
  app.use('/v1/*', cors({ origin: '*', allowMethods: ['GET'] }))
  // A page can POST text/plain across origins without asking first, and CORS only keeps it from reading the answer: any
  // site could make its visitors' browsers create shares. The app writes from Node, which sends no Origin, so a write
  // that carries one comes from a web page.
  app.use('/v1/*', async (c, next) => c.req.method !== 'GET' && c.req.method !== 'OPTIONS' && c.req.header('origin') ? c.json({ error: 'forbidden' }, 403) : next())
  // an id that could never be one is not found, without a trip to the database (a NUL in it made the query throw)
  app.use('/v1/shares/:id/*', async (c, next) => isId(c.req.param('id')) ? next() : c.json({ error: 'not found' }, 404))
  app.use('/v1/shares/:id', async (c, next) => isId(c.req.param('id')) ? next() : c.json({ error: 'not found' }, 404))
  // a failed query says why, but not its parameters (which hold ciphertext)
  app.onError((e, c) => { console.error(`${c.req.method} ${c.req.routePath}: ${e.message.split('\n')[0].slice(0, 200)}`); return c.json({ error: 'server error' }, 500) })
  const limit = bodyLimit({ maxSize: maxSummary + maxTranscript + 4096, onError: (c) => c.json({ error: 'too large' }, 413) })

  app.get('/health', (c) => c.json({ ok: true }))

  app.post('/v1/shares', limit, async (c) => {
    const p = parse(await json(c))
    if (!p?.summary) return c.json({ error: 'invalid' }, 400)
    const id = newId(), ownerToken = newOwnerToken()
    await store.create({ transcript: null, expiresAt: now() + maxMs, ...p, summary: p.summary }, id, hashToken(ownerToken), now(), creator(c))
    return c.json({ id, ownerToken }, 201)
  })

  app.get('/v1/shares/:id', async (c) => {
    const s = await store.head(c.req.param('id'), now())
    return s ? c.json(s) : c.json({ error: 'not found' }, 404)
  })

  app.get('/v1/shares/:id/transcript', async (c) => {
    const t = await store.transcript(c.req.param('id'), now())
    return t ? c.json(t) : c.json({ error: 'not found' }, 404)
  })

  // the owner changes what's shared: any of summary, transcript (null stops sharing it), expiresAt. The token is
  // checked before the body is read
  app.put('/v1/shares/:id', limit, async (c) => {
    const id = c.req.param('id'), hash = owner(c), allowed = await store.owns(id, hash, now())
    if (allowed !== 'ok') return c.body(null, answer(allowed))
    const p = parse(await json(c))
    return p ? c.body(null, answer(await store.update(id, p, hash, now()))) : c.json({ error: 'invalid' }, 400)
  })

  app.delete('/v1/shares/:id', async (c) => {
    return c.body(null, answer(await store.remove(c.req.param('id'), owner(c), now())))
  })

  return app
}
