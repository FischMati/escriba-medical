import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, expect, it, vi } from 'vitest'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
const file = join(mkdtempSync(join(tmpdir(), 'medical-archivo-')), 'sesion.md')
vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => { handlers.set(channel, handler) } },
  dialog: { showSaveDialog: async () => ({ canceled: false, filePath: file }) },
}))

import { hookShare } from '../../src/main/share'

beforeAll(() => hookShare({
  store: {
    meeting: () => ({ id: 's', title: 'Sesión inventada', startedAt: 0, attendees: [] }),
    notes: () => ({ mine: 'Apunte privado', enhanced: 'Resumen de prueba', edited: false }),
    segments: () => [{ id: 1, meetingId: 's', track: 'me', startMs: 0, endMs: 1000, text: 'Frase de prueba.', speaker: null }],
  } as never,
  window: () => undefined, includeRecordingCredit: () => false,
}))

it.each([
  ['enhanced', 'Resumen de prueba', 'Apunte privado'],
  ['mine', 'Apunte privado', 'Resumen de prueba'],
])('guarda en el archivo solo las notas que se ven (%s)', async (side, shown, hidden) => {
  expect(await handlers.get('share:save')!({}, 's', side)).toBe('saved')
  const saved = readFileSync(file, 'utf8')
  expect(saved).toContain(shown)
  expect(saved).toContain('Frase de prueba.')
  expect(saved).not.toContain(hidden)
})
