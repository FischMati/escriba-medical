import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { loadEscribaBridge } from '../../src/escriba/bridge'
import { ownAudio } from '../../src/escriba/splitAudio'
import { registerEscribaIpc } from '../../src/escriba/syncBridge'
import { createSavedTranscriptions } from '../../src/main/savedTranscription'
import { openStore } from '../../src/main/store'

const { handlers } = vi.hoisted(() => ({ handlers: new Map<string, (event: unknown, arg: unknown) => any>() }))
vi.mock('electron', () => ({ ipcMain: { handle: (name: string, fn: (event: unknown, arg: unknown) => any) => handlers.set(name, fn) } }))

const cleanups: Array<() => void> = []
beforeEach(() => {
  vi.stubEnv('ESCRIBA_TEST_DEVICE_SECRET', randomUUID())
  vi.stubEnv('ESCRIBA_FAST_KDF_FOR_TESTS', '1')
})
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); vi.unstubAllEnvs() })

/** An invented recording: how loud each stretch is says whose it is. */
const VOICES = ['', 'Primer paciente', 'Segundo paciente', 'Tercer paciente', 'Vuelve el primero', 'Se despide el primero', 'Saluda el segundo']
const STRETCHES: Array<[voice: number, seconds: number]> = [
  [0, 1], [1, 4], [0, 4], [5, 2], [0, 48], [6, 2], [0, 4], [2, 4], [0, 60], [3, 4], [0, 60], [4, 4], [0, 1],
]
async function* recording() {
  const all = Float32Array.from(STRETCHES.flatMap(([voice, seconds]) => Array<number>(seconds * 16_000).fill(voice / 10)))
  for (let i = 0; i < all.length; i += 11_111) yield all.slice(i, i + 11_111)
}
/** Stands in for the recognizer: a line for each stretch it hears. */
async function hear(audio: AsyncIterable<Float32Array>) {
  const lines: Array<{ startMs: number; endMs: number; text: string }> = []
  let at = 0, voice = 0
  for await (const samples of audio) for (const x of samples) {
    const now = Math.round(x * 10)
    if (now !== voice && voice) lines.at(-1)!.endMs = at / 16
    if (now !== voice && now) lines.push({ startMs: at / 16, endMs: at / 16, text: VOICES[now] })
    voice = now
    at++
  }
  return lines
}

async function session() {
  const dir = mkdtempSync(join(tmpdir(), 'escriba-corte-'))
  const bridge = loadEscribaBridge()
  await bridge.vaultCreate(dir, 'Prueba', 'clave-de-prueba-2026')
  bridge.syncSaveSettings(false, 'https://relay.invalid')
  const store = openStore(':memory:')
  const ipc = registerEscribaIpc({
    store, userDataDir: () => dir, meetingsDir: () => join(dir, 'meetings'), isVaultActive: () => true, onMeetingsChanged() {}, broadcast() {},
  })
  const saved = createSavedTranscriptions({
    store, ready: () => true, recording: () => false, changed() {}, summarize() {},
    tracks: async id => ownAudio(id, store, { me: recording() }),
    transcribe: async (id, tracks, { save }) => {
      save!((await hear(tracks.me!)).map(line => ({ ...line, meetingId: id, track: 'me', speaker: 'me' })))
      return true
    },
  })
  cleanups.push(() => { ipc.stop(); saved.shutdown(); store.close(); bridge.vaultLock(); rmSync(dir, { recursive: true, force: true }) })
  const { id } = store.createMeeting({ title: 'Consulta', startedAt: 1, endedAt: 134_000, eventId: null, app: null, attendees: [], state: 'done', transcriptionState: 'done' })
  const add = (startMs: number, text: string) => store.addSegments([{ meetingId: id, track: 'me', startMs, endMs: startMs + 4000, text, speaker: 'me' }])
  const texts = (key: string) => store.segments(key).map(s => s.text)
  const split = async (key: string) => {
    const info = await handlers.get('escriba:division:info')!({}, { meetingId: key })
    return await handlers.get('escriba:division:split')!({}, { meetingId: key, seq: info.segments[1].boundary }) as string
  }
  const readAgain = async () => {
    await saved.start(id, true)
    await vi.waitFor(() => expect(store.meeting(id)?.transcriptionState).toMatch(/done|error/))
    return store.meeting(id)?.transcriptionState
  }
  add(1000, 'Lo del primero')
  add(65_000, 'Lo del segundo')
  return { id, store, bridge, add, texts, split, readAgain }
}

it('volver a transcribir la primera sesión no trae nada de la que se separó', async () => {
  const s = await session()
  const second = await s.split(s.id)
  expect(await s.readAgain()).toBe('done')
  expect(s.texts(s.id)).toEqual(['Primer paciente', 'Se despide el primero'])
  expect(s.texts(second)).toEqual(['Lo del segundo'])
})

it('lee lo que se siguió grabando después de dividir, con su hora, y saltea lo separado aunque se haya vuelto a dividir', async () => {
  const s = await session()
  s.add(129_000, 'Lo del tercero')
  await s.split(await s.split(s.id))
  s.store.updateMeeting(s.id, { endedAt: Date.now() + 60_000 })
  expect(await s.readAgain()).toBe('done')
  expect(s.store.segments(s.id).map(({ startMs, text }) => [startMs, text])).toEqual([
    [1000, 'Primer paciente'], [9000, 'Se despide el primero'], [193_000, 'Vuelve el primero'],
  ])
})

it('si la sesión separada se borró, sigue desde lo que la primera ya tenía después, y si no hay nada conserva el texto', async () => {
  const s = await session()
  const second = await s.split(s.id)
  s.store.updateMeeting(s.id, { endedAt: Date.now() + 60_000 })
  s.bridge.vaultDeleteLocalData(second, false)
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(await s.readAgain()).toBe('error')
  expect(log).toHaveBeenCalledOnce()
  expect(s.texts(s.id)).toEqual(['Lo del primero'])

  s.add(193_000, 'Lo que siguió')
  expect(await s.readAgain()).toBe('done')
  expect(s.texts(s.id)).toEqual(['Primer paciente', 'Se despide el primero', 'Vuelve el primero'])
})

it('la app lee así todas las grabaciones guardadas', () => {
  expect(readFileSync(new URL('../../src/main/index.ts', import.meta.url), 'utf8')).toContain('? ownAudio(id, store, tracks) : tracks')
})
