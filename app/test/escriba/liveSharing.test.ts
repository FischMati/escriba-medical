import { createHash } from 'node:crypto'
import { LONG_PAUSE_MS, splitTimeline } from '../../src/escriba/sessionTimeline'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EscribaNativeBridge, LegacyMeetingExport } from '../../src/escriba/bridge'
import { LiveSharing } from '../../src/escriba/liveSharing'
import { SessionPlans } from '../../src/escriba/sessionPlans'
import { importLegacySessionsIntoStore } from '../../src/escriba/legacyMigration'
import { projectSpeakers, reconcileVaultIntoStore } from '../../src/escriba/syncBridge'
import { decryptMeetingAudioForAppend, encryptFinishedMeetingsInDir } from '../../src/escriba/encryptedAudio'
import { openStore } from '../../src/main/store'
import { deleteRecording } from '../../src/main/deleteRecording'
import { deleteMeeting } from '../../src/main/deleteMeeting'

import { hookNotes } from '../../src/main/notes'
import { createQueue } from '../../src/main/notes/queue'

const cleanups: Array<() => void> = []
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup() })

function sample() {
  const dir = mkdtempSync(join(tmpdir(), 'escriba-qa-'))
  const store = openStore(':memory:')
  cleanups.push(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  const { id } = store.createMeeting({ title: 'Ejemplo', startedAt: 1, endedAt: null, eventId: null,
    state: 'recording', app: null, attendees: [], transcriptionPending: true })
  let open: string[] = []
  const native = {
    contactsList: () => [{ id: 'one', status: 'active' }, { id: 'two', status: 'active' }, { id: 'waiting', status: 'pending' }],
    divisionInfo: () => null,
    syncBeginLive: vi.fn(() => { open = [id] }),
    syncLiveTranscript: vi.fn((_id: string, _rows: string, _snapshot: boolean, _closed: number | null, _partial: boolean, _echoesJson?: string) => {}),
    syncOpenLiveIds: () => open,
  }
  const bridge = () => native as unknown as EscribaNativeBridge
  const plans = new SessionPlans(store, bridge)
  const service = () => new LiveSharing(store, bridge, plans)
  const add = (startMs: number, text: string, hidden = false) => store.addSegments([{
    meetingId: id, startMs, endMs: startMs + 50, track: 'me', text, speaker: null, hidden,
  }])
  const stop = () => store.updateMeeting(id, { state: 'done', endedAt: 800, transcriptionPending: false })
  return { dir, store, id, native, bridge, plans, service, add, stop }
}

describe('Transcripción compartida', () => {
  it('solo transmite al confirmar el vínculo activo y nunca una nota, un eco o un borrador', () => {
    const { store, id, native, plans, service, add, stop } = sample()
    const live = service()
    store.setNotes(id, { mine: 'nota privada' })
    add(300, 'primero')
    add(310, 'eco oculto', true)
    expect(live.saved(id)).toBe(false)
    live.flush()
    plans.plan(id, 'one')
    expect(() => live.start(id, ['two'])).toThrow()
    expect(() => live.start(id, ['one', 'one'])).toThrow()
    expect(() => live.start(id, [])).toThrow()
    plans.plan(id, null)
    expect(() => live.start(id, ['waiting'])).toThrow()
    store.updateMeeting(id, { transcriptionDeferred: true })
    expect(() => live.start(id, ['one'])).toThrow()
    store.updateMeeting(id, { transcriptionDeferred: false })
    expect(native.syncBeginLive).not.toHaveBeenCalled()
    expect(native.syncLiveTranscript).not.toHaveBeenCalled()
    plans.plan(id, 'one')
    live.start(id, ['one'])
    expect(plans.planned(id)).toBeNull()
    live.flush()
    expect(native.syncLiveTranscript).toHaveBeenCalledTimes(1)
    const line = { startMs: 300, endMs: 350, speaker: 'me', text: 'primero' }
    expect(JSON.parse(native.syncLiveTranscript.mock.calls[0][1])).toEqual([expect.objectContaining(line)])
    expect(native.syncLiveTranscript.mock.calls[0][1]).not.toContain('nota privada')
    live.saved(id)
    live.flush()
    expect(native.syncLiveTranscript).toHaveBeenCalledTimes(1)
    add(100, 'llegó tarde')
    live.saved(id)
    live.flush()
    const [, rows, snapshot] = native.syncLiveTranscript.mock.calls[1]
    expect(JSON.parse(rows).map((r: { text: string }) => r.text)).toEqual(['llegó tarde'])
    expect(snapshot).toBe(false)
    stop()
    add(500, 'última frase')
    live.finish(id)
    expect(live.flush().closed).toEqual([id])
    const [, final, complete, end] = native.syncLiveTranscript.mock.calls[2]
    expect(JSON.parse(final)).toHaveLength(3)
    expect([complete, end]).toEqual([true, 800])
    expect(live.finish(id)).toBe(false)
    expect(() => live.start(id, ['one'])).toThrow()
  })

  it('al cerrar identifica el eco tardío en el puente local sin volver a enviar su texto', () => {
    const { store, id, native, service, add, stop } = sample()
    const live = service()
    live.start(id, ['one'])
    add(10, 'vuelve por el micrófono')
    live.flush()
    const [mic] = store.segments(id)
    store.hideSegments([mic.id])
    stop()
    live.finish(id)
    expect(live.flush().closed).toEqual([id])
    const [, words, , , , tags] = native.syncLiveTranscript.mock.calls[1]
    expect(JSON.parse(words)).toEqual([])
    expect(JSON.parse(tags!)).toEqual([[10, 60, [...createHash('sha256').update(mic.text).digest()]]])
    expect(tags).not.toContain(mic.text)
  })

  it('firma en orden de tiempo aunque una pista se guarde antes y conserva el cursor de inserción', () => {
    const { id, native, service, add } = sample()
    const live = service()
    live.start(id, ['one'])
    add(500, 'segunda')
    add(100, 'primera')
    live.flush()
    expect(JSON.parse(native.syncLiveTranscript.mock.calls[0][1]).map((r: { text: string }) => r.text)).toEqual(['primera', 'segunda'])
    add(900, 'tercera')
    live.saved(id)
    live.flush()
    expect(JSON.parse(native.syncLiveTranscript.mock.calls[1][1]).map((r: { text: string }) => r.text)).toEqual(['tercera'])
  })

  it('mantiene Mis notas fuera del resumen y del título que podrán compartirse', async () => {
    const { store, id, stop, add } = sample()
    const marker = 'APUNTE PERSONAL 20991'
    store.setNotes(id, { mine: marker })
    add(100, 'Vamos a vernos el jueves a las seis')
    stop()
    const prompts: string[] = []
    const notes = hookNotes({
      store, privateNotes: true, queue: createQueue({ recording: () => false, smallMac: false }),
      model: { llm: async () => ({ contextSize: 32_000, count: async xs => xs.map(x => x.length),
        chat: async (prompt, token) => {
          prompts.push(prompt)
          token('## Próximo encuentro\n- El jueves a las seis.')
          return '## Próximo encuentro\n- El jueves a las seis.'
        },
      }) },
      language: () => 'es', transcribed: async () => {}, onStop: () => {}, send: () => {}, changed: () => {},
    })
    await notes.writeAgain(id)
    await notes.suggestTitle(id, store.meeting(id)!.title)
    expect(prompts.length).toBeGreaterThanOrEqual(2)
    expect(prompts.join(' ')).toContain('Vamos a vernos el jueves a las seis')
    expect(prompts.join(' ')).not.toContain(marker)
    expect(store.notes(id).mine).toBe(marker)
    store.updateMeeting(id, { source: 'escriba-live' })
    const count = prompts.length
    await notes.writeAgain(id)
    await notes.suggestTitle(id, store.meeting(id)!.title)
    expect(prompts).toHaveLength(count)
  })

  it('ofrece solo cortes que preservan el orden incluso cuando la primera frase de cada parte llega tarde', () => {
    const rows = [300, 0, 800, 600].map((startMs, seq) => ({ seq, startMs, endMs: startMs + 50 }))
    const timeline = (dismissed: number[] = []) => splitTimeline(rows, { 2: LONG_PAUSE_MS }, dismissed, LONG_PAUSE_MS)
    expect(timeline().map(r => r.startMs)).toEqual([0, 300, 600, 800])
    expect(timeline().map(r => r.boundary)).toEqual([null, null, 2, null])
    expect(timeline().filter(r => r.pauseMs).map(r => r.startMs)).toEqual([600])
    expect(timeline([2]).some(r => r.pauseMs)).toBe(false)
    expect(splitTimeline(rows, { 2: LONG_PAUSE_MS - 1 }, [], LONG_PAUSE_MS).some(r => r.pauseMs)).toBe(false)
  })

  it('conserva el corte real si la reanudación empieza por un eco y permite descartarlo', () => {
    const rows = [0, 100, 110, 300].map((startMs, seq) => ({ seq, startMs, endMs: startMs + 50 }))
    const timeline = (dismissed: number[], hidden: number[]) => splitTimeline(rows, { 1: LONG_PAUSE_MS }, dismissed, LONG_PAUSE_MS, hidden)
    expect(timeline([], [1]).map(s => s.seq)).toEqual([0, 2, 3])
    expect(timeline([], [1])[1]).toMatchObject({ seq: 2, boundary: 1, pauseMs: LONG_PAUSE_MS })
    expect(timeline([1], [1]).some(s => s.pauseMs)).toBe(false)
    expect(timeline([], [0, 1])[0]).toMatchObject({ seq: 2, boundary: null, pauseMs: 0 })
  })

  it('reintenta la escritura fallida y recupera el cierre desde la bóveda tras reiniciar', () => {
    const { id, native, service, add, stop } = sample()
    const live = service()
    live.start(id, ['one'])
    add(0, 'primero')
    native.syncLiveTranscript.mockImplementationOnce(() => { throw new Error('sin espacio') })
    expect(live.flush().failed).toBe(true)
    add(100, 'segunda frase')
    expect(live.flush().failed).toBe(false)
    expect(native.syncLiveTranscript.mock.calls[1][2]).toBe(true)
    expect(JSON.parse(native.syncLiveTranscript.mock.calls[1][1])).toHaveLength(2)
    stop()
    const reopened = service()
    expect(reopened.flush().closed).toEqual([id])
    expect(native.syncLiveTranscript.mock.calls[2].slice(2)).toEqual([true, 800, true, undefined])
    expect(reopened.flush().closed).toEqual([])
  })

  it('retira En vivo tras cinco minutos sin mensajes, persiste al reabrir y vuelve solo con novedades', () => {
    const { id, plans, store, bridge, stop } = sample()
    stop()
    store.updateMeeting(id, { source: plans.incomingSource(id, true, true, 100) })
    expect(plans.expireIncoming(300099)).toBe(false)
    expect(plans.expireIncoming(300100)).toBe(true)
    expect(store.meeting(id)?.source).toBe('escriba-idle')
    const again = new SessionPlans(store, bridge)
    expect(again.incomingSource(id, true, false, 500000)).toBe('escriba-idle')
    expect(again.incomingSource(id, true, true, 500001)).toBe('escriba-live')
    expect(again.incomingSource(id, false, true)).toBe('escriba-vault')
    expect(again.expireIncoming()).toBe(false)
  })

  it('corrige y mueve la frase visible aunque un eco idéntico se guardara primero', async () => {
    const { dir, store, id, add, stop } = sample()
    add(0, 'Antes')
    add(100, 'Sí', true)
    store.addSegments([{ meetingId: id, startMs: 100, endMs: 150, track: 'them', text: 'Sí', speaker: null }])
    stop()
    const line = { seq: 1, track: 'them' as const, speaker: 'Alex', text: 'Sí', startMs: 100, endMs: 150, hidden: false, corrected: true }
    const session: LegacyMeetingExport = { id, title: 'Prueba', language: 'es', isMine: true, recording: false,
      startedAt: 1, endedAt: 100, summary: null, summaryEdited: false, hasAudio: false, segments: [line] }
    expect(projectSpeakers(store, session)).toBe(true)
    expect(store.segments(id).at(-1)?.speaker).toBe('Alex')
    const child = { ...session, id: 'hija', segments: [{ ...line, startMs: 0, endMs: 50 }] }
    session.segments = []
    session.cuts = [{ at: 0, child: child.id, first: 1, last: 1, offset: 100 }]
    const bridge = { vaultExportLegacySessions: () => [session, child], vaultExportLegacyAudioEnc: async () => false }
    await reconcileVaultIntoStore(store, dir, bridge, { affectedIds: new Set([id, child.id]), ownSplitIds: new Set([id]) })
    expect(store.segments(id).map(row => row.text)).toEqual(['Antes'])
    expect(store.segments(child.id).map(row => row.text)).toEqual(['Sí'])
  })

  it('la importación de ficha, texto y resumen es indivisible y puede repetirse', async () => {
    const { dir, store } = sample()
    const remote: LegacyMeetingExport = { id: 'remote', title: 'Prueba', language: 'es', isMine: false,
      recording: true, startedAt: 100, endedAt: null, summary: 'Resumen', summaryEdited: false, hasAudio: false,
      segments: [{ seq: 0, track: 'them', speaker: 'Alex', text: 'una frase', startMs: 20, endMs: 40, hidden: false }] }
    const bridge = { vaultExportLegacySessions: vi.fn(() => [remote]), vaultExportLegacyAudioEnc: async () => false }
    vi.spyOn(store, 'setNotes').mockImplementationOnce(() => { throw new Error('disco') })
    await expect(importLegacySessionsIntoStore(store, dir, bridge)).rejects.toThrow('disco')
    expect(store.meeting('remote')).toBeUndefined()
    expect(store.segments('remote')).toHaveLength(0)
    await reconcileVaultIntoStore(store, dir, bridge, { affectedIds: new Set(['remote']) })
    expect(bridge.vaultExportLegacySessions).toHaveBeenLastCalledWith(['remote'], false)
    expect(store.meeting('remote')).toMatchObject({ state: 'done', source: 'escriba-live', endedAt: null })
    store.setNotes('remote', { mine: 'privada', enhanced: 'corregido', edited: true })
    remote.segments.push({ ...remote.segments[0], seq: 1, startMs: 0, endMs: 10, text: 'tarde' })
    vi.spyOn(store, 'addSegments').mockImplementationOnce(() => { throw new Error('sin espacio') })
    await expect(reconcileVaultIntoStore(store, dir, bridge)).rejects.toThrow('sin espacio')
    expect(store.segments('remote').map(s => s.text)).toEqual(['una frase'])
    await reconcileVaultIntoStore(store, dir, bridge)
    await reconcileVaultIntoStore(store, dir, bridge, { affectedIds: new Set(['remote']), transcriptOnly: true })
    expect(bridge.vaultExportLegacySessions).toHaveBeenLastCalledWith(['remote'], true)
    remote.recording = false
    remote.endedAt = 300
    expect(await reconcileVaultIntoStore(store, dir, bridge)).toBe(true)
    expect(await reconcileVaultIntoStore(store, dir, bridge)).toBe(false)
    expect(store.meeting('remote')).toMatchObject({ source: 'escriba-vault', endedAt: 300 })
    expect(store.segments('remote').map(s => s.text)).toEqual(['tarde', 'una frase'])
    expect(store.notes('remote')).toMatchObject({ mine: 'privada', enhanced: 'corregido' })
  })
})

describe('Archivos de la bóveda', () => {
  it('limpia un intento de reanudación interrumpido sin tocar originales ni carpetas ajenas', async () => {
    const { id, dir } = sample()
    const folder = join(dir, id)
    mkdirSync(join(folder, '.resume-a12345'), { recursive: true })
    mkdirSync(join(folder, 'otra'))
    writeFileSync(join(folder, 'me.wav.enc'), 'original')
    writeFileSync(join(folder, '.resume-a12345', 'me.wav'), 'incompleto')
    writeFileSync(join(folder, 'otra', 'me.wav'), 'otro')
    const encryptAudioFile = vi.fn()
    await encryptFinishedMeetingsInDir(dir, () => false, ['wav'], { encryptAudioFile })
    expect(existsSync(join(folder, '.resume-a12345'))).toBe(true)
    await encryptFinishedMeetingsInDir(dir, () => true, ['wav'], { encryptAudioFile })
    expect(existsSync(join(folder, '.resume-a12345'))).toBe(false)
    expect(readFileSync(join(folder, 'me.wav.enc'), 'utf8')).toBe('original')
    expect(readFileSync(join(folder, 'otra', 'me.wav'), 'utf8')).toBe('otro')
    expect(encryptAudioFile).not.toHaveBeenCalled()
  })

  it('conserva los dos originales cifrados si falla la segunda pista al reanudar', async () => {
    const { dir } = sample()
    for (const f of ['me.wav.enc', 'them.wav.enc', 'me-clean.wav.enc', 'otra.wav']) writeFileSync(join(dir, f), 'original')
    const decryptAudioToFile = vi.fn(async (file: string, dest: string) => {
      writeFileSync(dest, 'archivo incompleto')
      if (file.endsWith('them.wav.enc')) throw new Error('bloque inválido')
      return { plainSize: 123, ext: 'wav', chunkSize: 64 }
    })
    await expect(decryptMeetingAudioForAppend(dir, ['wav'], { decryptAudioToFile })).rejects.toThrow('bloque inválido')
    expect(readdirSync(dir).sort()).toEqual(['me-clean.wav.enc', 'me.wav.enc', 'otra.wav', 'them.wav.enc'])
    for (const f of readdirSync(dir)) expect(readFileSync(join(dir, f), 'utf8')).toBe('original')
  })

  it('borra las pistas cifradas y la copia migrada, sin tocar el texto ni perder partes pendientes', async () => {
    const { id, dir, add, store, stop } = sample()
    add(10, 'una frase')
    stop()
    const files = ['me.m4a.enc', 'them.ogg.enc', 'me-clean.wav.enc', 'them.wav.enc.tmp', 'me.2.wav.enc', 'documento.enc']
    for (const f of files) writeFileSync(join(dir, f), 'ejemplo')
    const removeVaultAudio = vi.fn()
    const deps = { store, dirOf: () => dir, busy: () => false, settle: async () => {}, removed: vi.fn(), removeVaultAudio }
    expect(await deleteRecording(id, deps)).toBe('failed')
    expect(removeVaultAudio).not.toHaveBeenCalled()
    expect(readdirSync(dir)).toHaveLength(files.length)
    rmSync(join(dir, 'me.2.wav.enc'))
    expect(await deleteRecording(id, deps)).toBe('deleted')
    expect(removeVaultAudio).toHaveBeenCalledWith(id)
    expect(readdirSync(dir)).toEqual(['documento.enc'])
    expect(store.segments(id)[0].text).toBe('una frase')
    expect(existsSync(dir)).toBe(true)
    const removeVaultCopy = vi.fn(() => { throw new Error('no se pudo guardar la eliminación') })
    expect(await deleteMeeting(id, { ...deps, cancel: vi.fn(), removeVaultCopy })).toBe('failed')
    expect(store.meeting(id)).toBeDefined()
    expect(await deleteMeeting(id, { ...deps, cancel: vi.fn(), removeVaultCopy: vi.fn() })).toBe('deleted')
    expect(store.meeting(id)).toBeUndefined()
  })
})
