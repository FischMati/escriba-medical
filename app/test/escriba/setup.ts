import { vi } from 'vitest'
import { yogurtTests } from '../setup/yogurtTests'
import { replaced } from './replaced'

// Yogurt's own tests run with Medical's adapters off, so they show that its screens still behave as Yogurt's under the
// few lines Medical adds. What Medical adds is checked in test/escriba, which this leaves alone.
if (yogurtTests('escriba', replaced)) {
  const nothing = () => null
  vi.doMock('../../src/shared/project', () => ({ projectWebsite: 'https://yogurt.so', projectRepository: 'https://github.com/FrigadeHQ/yogurt' }))
  vi.doMock('../../src/escriba/i18n', () => ({ medicalText: (...text: unknown[]) => text }))
  vi.doMock('../../src/escriba/sessionFile', async () => ({
    notesForFile: (notes: unknown) => notes,
    withHead: (await import('../../src/shared/exportNotes')).withHead,
    readClean: (await import('../../src/shared/cleanRead')).readClean,
  }))
  vi.doMock('../../src/renderer/src/escriba/MedicalTools', () => ({ useMedical: nothing, ContactsLink: nothing, VaultTools: nothing }))
  vi.doMock('../../src/renderer/src/escriba/SessionStart', () => ({
    useRecordingFromMenu: nothing,
    useSessionStart: () => (event: string | null, folder?: string) => window.yogurt.meetings.start(event, folder),
  }))
  vi.doMock('../../src/renderer/src/escriba/useRecordingNotice', () => ({ useRecordingNotice: nothing }))
  vi.doMock('../../src/renderer/src/escriba/SessionDialog', () => ({
    useIncomingSessions: () => [], IncomingLive: nothing, IncomingNotice: nothing, IncomingShortcuts: nothing,
  }))
  vi.doMock('../../src/renderer/src/escriba/SessionPause', () => ({
    useSessionPauses: () => new Map(), splitAtPauses: (turns: unknown) => turns, SessionPause: nothing,
  }))
  vi.doMock('../../src/renderer/src/escriba/MedicalNote', () => ({
    useMedicalNote: (id: string) => ({
      medical: null, received: false, receiving: false,
      open: () => window.yogurt.notes.get(id),
      startPrepared: () => window.yogurt.meetings.startPrepared(id),
      recordingTab: 'notes',
      askResume: async () => true,
      resume: () => window.yogurt.meetings.resume(id),
      transcribeAgain: (run: () => void) => run(),
    }),
    SessionAccess: nothing, TitleAction: nothing, MistakesNotice: nothing,
  }))
}
