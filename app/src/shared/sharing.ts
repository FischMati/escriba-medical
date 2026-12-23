export const SHARE_DAYS = [1, 7, 30] as const
export type ShareDays = typeof SHARE_DAYS[number]
export type ShareOptions = { days: ShareDays; transcript: boolean }
export type ShareUpdate = Partial<ShareOptions>
export type ShareProblem = 'network' | 'storage' | 'too-large' | 'unavailable' | 'busy' | 'clipboard' | 'expired' | 'pending'
export type SharedLink = {
  id: string; meetingId: string; title: string; startedAt: number; createdAt: number; expiresAt: number
  transcript: boolean; status: 'live' | 'ended' | 'expired'; endedAt?: number; meetingDeleted: boolean
  /** in the Trash: a link still live here is one whose stop the share server hasn't confirmed */
  meetingTrashed?: boolean
  problem?: ShareProblem
}
/** Only an explicitly opened modal receives a link. Lists and change notifications carry no secrets. */
export type ShareView = {
  meetingId: string; title: string; startedAt: number; summary: string; available: boolean
  share?: SharedLink; url?: string; problem?: ShareProblem; copied?: boolean
}
export const isShareOptions = (value: unknown): value is ShareOptions => {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return SHARE_DAYS.includes(v.days as ShareDays) && typeof v.transcript === 'boolean' && Object.keys(v).every(k => k === 'days' || k === 'transcript')
}
export const isShareUpdate = (value: unknown): value is ShareUpdate => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const v = value as Record<string, unknown>
  return (!('days' in v) || SHARE_DAYS.includes(v.days as ShareDays)) && (!('transcript' in v) || typeof v.transcript === 'boolean') && Object.keys(v).every(k => k === 'days' || k === 'transcript')
}
