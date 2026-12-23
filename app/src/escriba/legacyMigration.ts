import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Store } from '../main/store'
import type { EscribaNativeBridge, LegacyMeetingExport } from './bridge'

const LANG_CODE_TO_WHISPER: Record<string, string> = {
  es: 'spanish',
  en: 'english',
  pt: 'portuguese',
  fr: 'french',
  de: 'german',
  it: 'italian',
}

function normalizeLanguage(lang: string | undefined): string | null {
  if (!lang) return null
  const low = lang.trim().toLowerCase()
  if (!low || low === 'auto') return null
  return LANG_CODE_TO_WHISPER[low] ?? LANG_CODE_TO_WHISPER[low.split('-')[0]] ?? low
}

export const localSegment = (meetingId: string, s: LegacyMeetingExport['segments'][number]) => ({
  meetingId, track: s.track, startMs: s.startMs, endMs: s.endMs, text: s.text, speaker: s.speaker,
  ...(s.hidden ? { hidden: true } : {}),
})

/**
 * Importa de forma idempotente sesiones de `vault.db` (bóveda previa de Escriba o sesiones
 * sincronizadas vía E2EE) hacia `yogurt.db` cifrado con SQLCipher.
 *
 * REGLA ESTRICTA: jamás borra ni sobrescribe una sesión que ya exista en `store`.
 */
export async function importLegacySessionsIntoStore(
  store: Store,
  meetingsDir: string,
  bridge: Pick<EscribaNativeBridge, 'vaultExportLegacyAudioEnc'>,
  sessions: Iterable<LegacyMeetingExport>,
): Promise<{ importedMeetings: number; skippedMeetings: number; importedAudio: number }> {
  let importedMeetings = 0
  let skippedMeetings = 0
  let importedAudio = 0

  for (const m of sessions) {
    const existing = !!store.meeting(m.id)
    if (existing) skippedMeetings++
    else {
      // A half-imported meeting would be skipped on next unlock. Commit its card,
      // transcript and note together, before exporting the optional audio.
      store.writeAtomically(() => {
        const receiving = m.isMine === false && !!m.recording
        store.createMeeting({
          title: m.title || 'Sesión', startedAt: m.startedAt,
          endedAt: receiving ? null : m.endedAt ?? m.startedAt,
          eventId: null, app: null, attendees: [], state: 'done',
          language: normalizeLanguage(m.language), titleSource: 'user',
          source: receiving ? 'escriba-live' : 'escriba-vault',
        }, m.id)
        if (m.segments.length) store.addSegments(m.segments.map(s => localSegment(m.id, s)))
        if (m.summary?.trim()) store.setNotes(m.id, { enhanced: m.summary, edited: m.isMine !== false && m.summaryEdited })
      })
      importedMeetings++
    }

    // Una sesión importada antes pudo quedar sin su audio.
    const audio = join(meetingsDir, m.id, 'me.wav.enc')
    if (m.hasAudio && !(existing && existsSync(audio))) {
      mkdirSync(dirname(audio), { recursive: true })
      if (await bridge.vaultExportLegacyAudioEnc(m.id, audio)) importedAudio++
    }
  }

  if (importedMeetings > 0 || importedAudio > 0) {
    console.info(
      'ESCRIBA VAULT',
      `migración retrocompatible: ${importedMeetings} sesiones importadas, ${skippedMeetings} ya presentes, ${importedAudio} pistas de audio cifradas`,
    )
  }

  return { importedMeetings, skippedMeetings, importedAudio }
}
