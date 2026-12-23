import { basename } from 'node:path'
import { beforeEach, expect, vi } from 'vitest'
import { replaced } from './replaced'

// Yogurt's own tests stay as Yogurt wrote them: they run with Medical's adapters off, so they show that its screens still
// behave as Yogurt's under the few lines Medical adds. What Medical adds is checked in test/escriba, which this leaves alone.
const file = expect.getState().testPath ?? ''
if (!/[\\/]test[\\/]escriba[\\/]/.test(file)) {
  const { cases, by } = replaced[basename(file)] ?? { cases: [] }
  // «(expanded %s)» stands for each value it is run with
  const same = cases.map(name => new RegExp('^' + name.split('%s').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$'))
  beforeEach(({ task, skip }) => { if (same.some(name => name.test(task.name))) skip('Medical: test/escriba/' + by) })
  const nothing = () => null
  vi.doMock('../../src/shared/project', () => ({ projectWebsite: 'https://yogurt.so', projectRepository: 'https://github.com/FrigadeHQ/yogurt' }))
  vi.doMock('../../src/escriba/i18n', () => ({ medicalText: (...text: unknown[]) => text }))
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
    SessionAccess: nothing, TitleAction: nothing,
  }))
}
