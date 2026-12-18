import { resumesNote } from '../../shared/agendaNote'
import type { AgendaEvent } from '../../shared/types'
import { useSessionStart } from './escriba/SessionStart'

// Existing sessions retain their recipients. Cancel must not start or share.
export function useRecordingStart() {
  const begin = useSessionStart()
  return (eventId: string | null, folderId: string | undefined, events: AgendaEvent[]) => {
    const note = events.find(event => event.id === eventId)?.note
    const existing = resumesNote(note) || note?.source === 'audio-file' ? note?.id : undefined
    return begin(eventId, folderId, undefined, undefined, existing)
  }
}
