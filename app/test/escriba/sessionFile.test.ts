import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, expect, it, vi } from 'vitest'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
const file = join(mkdtempSync(join(tmpdir(), 'medical-archivo-')), 'sesion.md')
const copied: Record<string, string>[] = []
vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => { handlers.set(channel, handler) } },
  dialog: { showSaveDialog: async () => ({ canceled: false, filePath: file }) },
  ClipboardItem: class { constructor(public data: Record<string, string>) {} },
  clipboard: { write: async ([item]: { data: Record<string, string> }[]) => { copied.push(item.data) } },
}))

import { hookShare } from '../../src/main/share'

beforeAll(() => hookShare({
  store: {
    meeting: () => ({ id: 's', title: 'Sesión inventada', startedAt: 0, attendees: [{ name: 'Persona Inventada', email: null }] }),
    notes: () => ({ mine: 'Apunte privado', enhanced: 'Resumen de prueba', edited: false }),
    segments: () => [['me', '¿Cómo dormiste?'], ['them', 'Um, I I slept… mal,'], ['me', 'Mm-hmm.'], ['them', 'pero anoche mejor.']]
      .map(([track, text], i) => ({ id: i, meetingId: 's', track, startMs: i * 1000, endMs: i * 1000 + 900, text, speaker: null })),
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
  expect(saved).toContain('¿Cómo dormiste?')
  expect(saved).not.toContain(hidden)
})

it('copia solo el resumen, sin el título, la fecha ni quiénes participaron', async () => {
  expect(await handlers.get('share:copy')!({}, 's', 'notes', 'enhanced')).toBe('copied')
  expect(copied).toEqual([{ 'text/plain': 'Resumen de prueba', 'text/html': '<p>Resumen de prueba</p>' }])
})

it('la transcripción se copia y se guarda palabra por palabra', async () => {
  copied.length = 0
  await handlers.get('share:copy')!({}, 's', 'transcript', 'mine')
  await handlers.get('share:save')!({}, 's', 'mine')
  for (const text of [copied[0]['text/plain'], readFileSync(file, 'utf8')]) {
    for (const said of ['Um, I I slept… mal,', 'Mm-hmm.', 'pero anoche mejor.']) expect(text).toContain(said)
  }
})
