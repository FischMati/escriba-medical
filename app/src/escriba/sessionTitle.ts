import type { Meeting } from '../main/store'
import type { NoteView } from '../shared/types'

/** What the window needs besides Yogurt's note: a title that waits for the computer that recorded to confirm it. */
export type MedicalNoteView = NoteView & { titlePending?: boolean }

/** A past generation may itself have saved the default label as an automatic title. */
export function missingSessionTitle(title: string) {
  const text = title.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/\s+/g, ' ').trim().replace(/[.。…]+$/, '').trim()
  return !text || /^(?:(?:sesion|reunion|conversacion)(?: sin (?:titulo|tema(?: especifico)?))?|sin titulo|untitled(?: meeting| session)?|meeting|session|none)$/.test(text)
}

/** Medical keeps a supplied title even when its text looks like a placeholder. */
export function sessionTitleKind(m: Pick<Meeting, 'title' | 'titleSource' | 'source'>) {
  if (m.source === 'escriba-vault' || m.source === 'import') return 'prior'
  if (m.titleSource === 'auto') return missingSessionTitle(m.title) ? 'placeholder' : 'generated'
  if (m.titleSource === 'generic') return 'placeholder'
  return 'prior'
}
