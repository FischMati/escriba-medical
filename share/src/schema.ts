import { bigint, index, integer, jsonb, pgTable, text } from 'drizzle-orm/pg-core'
import type { Sealed } from './client.ts'

/**
 * The database, as code. Change it here, then `pnpm db:generate` writes the next SQL migration into ./drizzle (commit
 * it); the server applies pending ones when it starts. Every part of a meeting is stored sealed (client.ts): the server never
 * has the key, so nothing here can be read without the link.
 */
export const shares = pgTable('shares', {
  id: text('id').primaryKey(),
  /** sha256 of the owner token: only the app that made the share can change or delete it */
  ownerHash: text('owner_hash').notNull(),
  summary: jsonb('summary').$type<Sealed>().notNull(),
  /** kept apart so the page loads without it; null when the person didn't share the transcript */
  transcript: jsonb('transcript').$type<Sealed>(),
  /** ms; every share has one (30 days by default), so nothing stays on the server for ever */
  expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
  createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  /** who made it, as a keyed hash of their address (IPv6 by /64): never the address. Null when the server has no key */
  createdByIpHash: text('created_by_ip_hash'),
}, (t) => [index('shares_expires_at').on(t.expiresAt), index('shares_creator').on(t.createdByIpHash, t.createdAt)])

/**
 * How many links were made each day (UTC): a day and a number, nothing about any link or who made it. Shares are deleted
 * when they expire or their owner stops sharing, so this is the only record that they were ever made.
 */
export const shareStats = pgTable('share_stats', {
  /** the UTC day, like 2026-12-11 */
  day: text('day').primaryKey(),
  created: integer('created').notNull().default(0),
})
