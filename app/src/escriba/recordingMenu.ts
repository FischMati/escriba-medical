import { matchesEvent } from '../shared/calendarIdentity'
import type { StartResult } from '../shared/types'
import type { CalEvent } from '../main/calendar'
import { nextTrayEvent } from '../main/trayMenu'

/** The native menu owns the event and the URL. The main window only confirms a specific request. */
export function createRecordingMenu() {
  let serial = 0
  let pending: { token: number; eventId?: string; existing?: string; join: boolean } | undefined
  return {
    request(eventId?: string, existing?: string, join = false) {
      pending = { token: ++serial, eventId, existing, join }
    },
    current() {
      return pending && { token: pending.token, existing: !!pending.existing, eventId: pending.eventId }
    },
    clear() { serial++; pending = undefined },
    async respond(token: unknown, confirmed: unknown, actions: {
      active(): string | undefined
      events(): Promise<CalEvent[]>
      now(): number
      existing(event: CalEvent): string | undefined
      begin(event: CalEvent | null): StartResult
      join(id: string, url: string): void
    }): Promise<StartResult | undefined> {
      if (!pending || token !== pending.token) return
      const { eventId, existing, join } = pending
      pending = undefined
      if (confirmed !== true) return
      let event: CalEvent | null = null
      if (eventId) {
        const events = await actions.events()
        if (serial !== token) return
        event = nextTrayEvent(events.filter(e => matchesEvent(e, eventId)), actions.now()) ?? null
        if (!event || (join && !event.url?.trim())) return { error: 'gone' }
        // An existing note can open without a new share choice. Never create a new session in its place.
        if (actions.existing(event) !== existing) return { error: 'gone' }
      }
      const active = actions.active()
      if (active) return { id: active, alreadyRecording: true }
      const result = actions.begin(event)
      if (join && event?.url && !('error' in result) && !result.alreadyRecording) actions.join(result.id, event.url.trim())
      return result
    },
  }
}
