import { and, desc, eq, gte, isNotNull, lte, sql } from 'drizzle-orm'
import type { Sealed } from './client.ts'
import type { Db } from './db.ts'
import { shareStats, shares } from './schema.ts'

/** what the app sends: sealed parts (client.ts) and an optional expiry */
export type ShareInput = { summary: Sealed; transcript: Sealed | null; expiresAt: number }
/** what anyone with the id gets: still sealed, and without the transcript, which has its own request */
export type ShareHead = { id: string; summary: Sealed; hasTranscript: boolean; expiresAt: number; createdAt: number; updatedAt: number }
export type Outcome = 'ok' | 'forbidden' | 'missing'

const live = (now: number) => sql`${shares.expiresAt} > ${now}`

export function createStore(db: Db) {
  /** the owner's hash matches: 'missing' for an expired share too, so it can't be revived */
  const owner = async (id: string, ownerHash: string, now: number): Promise<Outcome> => {
    const [r] = await db.select({ ownerHash: shares.ownerHash }).from(shares).where(and(eq(shares.id, id), live(now)))
    return !r ? 'missing' : r.ownerHash === ownerHash ? 'ok' : 'forbidden'
  }
  return {
    /** whether this token owns the share, before anything it sent is read */
    owns: owner,
    async create(s: ShareInput, id: string, ownerHash: string, now: number, createdByIpHash: string | null = null) {
      // the share and its day's count go in together, or neither does
      await db.transaction(async (tx) => {
        await tx.insert(shares).values({ id, ownerHash, ...s, createdAt: now, updatedAt: now, createdByIpHash })
        await tx.insert(shareStats).values({ day: new Date(now).toISOString().slice(0, 10), created: 1 })
          .onConflictDoUpdate({ target: shareStats.day, set: { created: sql`${shareStats.created} + 1` } })
      })
    },
    /** links made per UTC day, oldest first: what is left once shares themselves are gone (admin) */
    async stats(): Promise<Array<{ day: string; created: number }>> {
      return db.select({ day: shareStats.day, created: shareStats.created }).from(shareStats).orderBy(shareStats.day)
    },
    /** the addresses (hashed) that made the most shares since a time, for spotting one that makes too many (admin) */
    async topCreators(since: number, limit: number): Promise<Array<{ ipHash: string; n: number }>> {
      return db.select({ ipHash: shares.createdByIpHash, n: sql<number>`count(*)::int` }).from(shares)
        .where(and(gte(shares.createdAt, since), isNotNull(shares.createdByIpHash))).groupBy(shares.createdByIpHash)
        .orderBy(desc(sql`count(*)`)).limit(limit) as Promise<Array<{ ipHash: string; n: number }>>
    },
    async head(id: string, now: number): Promise<ShareHead | null> {
      const [r] = await db.select({ id: shares.id, summary: shares.summary, hasTranscript: sql<boolean>`${shares.transcript} is not null`, expiresAt: shares.expiresAt, createdAt: shares.createdAt, updatedAt: shares.updatedAt })
        .from(shares).where(and(eq(shares.id, id), live(now)))
      return r ?? null
    },
    async transcript(id: string, now: number): Promise<Sealed | null> {
      const [r] = await db.select({ t: shares.transcript }).from(shares).where(and(eq(shares.id, id), live(now)))
      return r?.t ?? null
    },
    /** the owner replaces what's shared; a part left out stays as it was, transcript null stops sharing it */
    async update(id: string, s: Partial<ShareInput>, ownerHash: string, now: number): Promise<Outcome> {
      const o = await owner(id, ownerHash, now)
      if (o !== 'ok') return o
      await db.update(shares).set({ ...s, updatedAt: now }).where(and(eq(shares.id, id), eq(shares.ownerHash, ownerHash)))
      return o
    },
    async remove(id: string, ownerHash: string, now: number): Promise<Outcome> {
      const o = await owner(id, ownerHash, now)
      if (o === 'ok') await db.delete(shares).where(and(eq(shares.id, id), eq(shares.ownerHash, ownerHash)))
      return o
    },
    /** taking down a reported link without its owner token (admin script only) */
    async adminRemove(id: string): Promise<boolean> {
      return (await db.delete(shares).where(eq(shares.id, id)).returning({ id: shares.id })).length > 0
    },
    /** expired shares, gone for good. Returns how many went */
    async sweep(now: number): Promise<number> {
      return (await db.delete(shares).where(lte(shares.expiresAt, now)).returning({ id: shares.id })).length
    },
  }
}
export type Store = ReturnType<typeof createStore>
