import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { Watcher } from '../src/escriba-work/audioScribe/conversationWatcher'
import { hookTranscription, transcriptFinished } from '../src/main/asr'
import { hookCallNames, type WatchLine } from '../src/main/callNames'
import { medicalCallStore } from '../src/main/callNames/medical'
import type { AxNode } from '../src/main/callNames/parse'
import {
  Capture, activeCapture, encodeFrame, hookCapture, onCaptureStart, onRecordingEvent, recordingFinished, setMicMuted, setRecordingPaused, settleRecording,
  tell, type CaptureProc, type Track,
} from '../src/main/capture'
import { createSignals, type Reading } from '../src/main/detectSignals'
import {
  activeMeeting, bindMeetingApp, initMeetings, onMeetingBound, onMeetingStart, onMeetingStop, resumeMeeting, retryStopSave, startMeeting,
  stopMeeting, stopSavePending,
} from '../src/main/meeting'
import { continueMeeting, hookRecordingContinuity } from '../src/main/recordingContinuity'
import { openStore, type Meeting } from '../src/main/store'

const limit = 20 * 60_000
const zoom = { bundleId: 'us.zoom.xos', name: 'Zoom' }
const cleanup: Array<() => void> = []

afterEach(async () => {
  const current = activeMeeting()
  if (current) stopMeeting(current.id)
  await settleRecording()
  cleanup.splice(0).reverse().forEach(fn => fn())
  vi.restoreAllMocks()
})

// Drive the real frame parser, microphone acknowledgments, capture restarts and
// meeting hooks. No device, Electron window, wall-clock wait or speech service.
function helper() {
  const events = new EventEmitter(), stdin = new PassThrough(), stdout = new PassThrough()
  const commands: string[] = []
  const exit = (code: number) => events.emit('exit', code, null)
  stdin.on('data', data => {
    commands.push(data.toString().trim())
    if (data.toString() === 'stop\n') queueMicrotask(() => exit(0))
  })
  const proc: CaptureProc = { stdin, stdout, on: events.on.bind(events), kill: () => exit(1) }
  const frame = (track: Track, ms: number, samples: Float32Array) => stdout.write(encodeFrame({ t: 'pcm', track, ms, samples }))
  return {
    proc, commands, exit, frame,
    pcm: (track: Track, energy: number) => frame(track, 0, new Float32Array(160).fill(energy)),
    ack: (id: number, muted: boolean) => stdout.write(encodeFrame({ t: 'mic-muted', id, muted, ms: 0 })),
  }
}

function rig(deferred = false, later = deferred) {
  let clock = 1_000_000
  const now = () => clock
  vi.spyOn(Date, 'now').mockImplementation(now)
  const store = openStore(':memory:')
  cleanup.push(() => store.close())
  initMeetings(store, () => !deferred)
  const blocker = { start: vi.fn(() => 0), stop: vi.fn() }
  const continuity = hookRecordingContinuity(blocker, now, () => later)
  cleanup.push(continuity.dispose)
  const helpers: ReturnType<typeof helper>[] = []
  hookCapture({
    dirOf: () => '/unused', join: async () => {},
    onStart: fn => cleanup.push(onMeetingStart(fn)), onStop: fn => cleanup.push(onMeetingStop(fn)),
    stopMeeting: id => stopMeeting(id, 'recorder'),
    start: () => { const h = helper(); helpers.push(h); return new Capture(h.proc) },
  })
  let reading: Reading = { micApps: [], events: [] }
  const idle = vi.fn((m: Meeting) => stopMeeting(m.id, 'recorder'))
  const callEnded = vi.fn((m: Meeting) => stopMeeting(m.id, 'call-ended'))
  const read = vi.fn(async () => reading), askStop = vi.fn()
  const watcher = new Watcher({
    read, now, active: activeMeeting, bindApp: bindMeetingApp, offer: vi.fn(), askStop, hide: vi.fn(),
    silentMs: continuity.silentMs, inactiveMs: continuity.inactiveMs, conversationIdleMs: continuity.conversationIdleMs,
    manualIdleStopMs: limit, onIdleStop: idle, autoStop: callEnded, autoStopOn: () => false,
  })
  cleanup.push(onMeetingStart(() => watcher.cleared()), onMeetingStop(() => watcher.cleared()))
  return {
    store, blocker, continuity, helpers, idle, callEnded, read, askStop, watcher,
    start: (app: string | null = null) => startMeeting({ title: 'Fixture', event: null, app }),
    advance: (ms: number) => { clock += ms },
    mic: (on: boolean) => { reading = { micApps: on ? [zoom] : [], events: [] } },
  }
}

it('stops an unbound live recording only after 20 continuous inactive minutes, even with automatic call stop off', async () => {
  const r = rig(), { id } = r.start(), h = r.helpers[0]
  expect(r.blocker.start).toHaveBeenCalledWith('prevent-app-suspension')
  r.advance(limit - 1)
  await r.watcher.tick()
  h.pcm('me', 185 / 32768)
  r.advance(limit - 1)
  h.pcm('them', 184 / 32768)
  await r.watcher.tick()
  expect(activeMeeting()?.id).toBe(id)
  expect(r.continuity.silentMs()).toBe(0) // the mic went stale, so this cannot end a call
  expect(r.continuity.inactiveMs()).toBe(limit - 1)
  r.advance(1)
  await r.watcher.tick()
  await r.watcher.tick()
  await recordingFinished(id)
  expect(activeMeeting()).toBeNull()
  expect(r.idle).toHaveBeenCalledOnce()
  expect(r.callEnded).not.toHaveBeenCalled()
  expect(h.commands).toEqual(['stop'])
  expect(r.store.meeting(id)?.state).toBe('stopped')
  expect(r.blocker.stop).toHaveBeenCalledWith(0)
  expect(r.continuity.inactiveMs()).toBe(0)
})

it('pauses the idle clock, honors confirmed mute boundaries and still hears remote audio', async () => {
  const r = rig(), { id } = r.start(), h = r.helpers[0]
  r.advance(limit - 1)
  expect(setRecordingPaused(id, true)).toBe(true)
  r.advance(2 * limit)
  await r.watcher.tick()
  expect(r.continuity.inactiveMs()).toBe(0)
  expect(r.blocker.stop).not.toHaveBeenCalled()
  expect(setRecordingPaused(id, false)).toBe(true)
  expect(setMicMuted(id, true)).toBe(true)
  h.ack(9, true) // stale, not the requested change
  r.advance(100)
  h.pcm('me', 0.5)
  expect(r.continuity.inactiveMs()).toBe(0)
  h.ack(1, true)
  r.advance(limit - 1)
  h.pcm('me', 0.5)
  expect(r.continuity.inactiveMs()).toBe(limit - 1)
  h.pcm('them', 0.5)
  r.advance(500)
  await r.watcher.tick()
  expect(r.continuity.inactiveMs()).toBe(500)
  expect(setMicMuted(id, false)).toBe(true)
  h.ack(2, false)
  h.pcm('me', 0.5)
  expect(r.continuity.inactiveMs()).toBe(0)
  expect(r.idle).not.toHaveBeenCalled()
})

it('only recent audible transcript activity for this meeting resets the timer', () => {
  const r = rig(), { id: meetingId } = r.start()
  r.helpers[0].pcm('them', 0.5)
  r.advance(800)
  r.continuity.transcript({ meetingId, text: 'Test' })
  r.advance(500)
  r.continuity.transcript({ meetingId, text: '  ' })
  r.continuity.transcript({ meetingId, text: 'Test', hidden: true })
  r.continuity.transcript({ meetingId, text: 'Test', echoConfident: true })
  r.continuity.transcript({ meetingId: 'old', text: 'Test' })
  expect(r.continuity.inactiveMs()).toBe(500)
  r.advance(3_000)
  r.continuity.transcript({ meetingId, text: 'Late transcript' })
  expect(r.continuity.inactiveMs()).toBe(3500)
})

it('asks once, without stopping, after 20 minutes of noise with no phrases, leaving pauses out', async () => {
  const r = rig(), { id: meetingId } = r.start()
  const noise = async (ms: number) => {
    r.advance(ms)
    r.helpers[0].pcm('them', 0.5)
    await r.watcher.tick()
  }
  await noise(limit - 1)
  r.continuity.transcript({ meetingId, text: 'Nos vemos el jueves.' })
  await noise(limit - 1)
  setRecordingPaused(meetingId, true)
  r.continuity.transcript({ meetingId, text: 'Hasta luego.' }) // the last words land after the pause
  await noise(2 * limit)
  setRecordingPaused(meetingId, false)
  await noise(limit - 1)
  expect(r.askStop).not.toHaveBeenCalled()
  await noise(1)
  await noise(1)
  expect(r.askStop).toHaveBeenCalledOnce()
  expect(activeMeeting()?.id).toBe(meetingId)
})

it.each(['no-speech-model', 'live-paused', 'transcribe-failed'] as const)('does not ask while the talk is not being transcribed: %s', async code => {
  const r = rig()
  r.start()
  const talk = async () => {
    r.advance(limit)
    r.helpers.at(-1)!.pcm('them', 0.5)
    await r.watcher.tick()
  }
  tell({ t: 'warn', code })
  await talk()
  expect(r.askStop).not.toHaveBeenCalled()
  // the next recording starts with a transcription that may work
  stopMeeting(activeMeeting()!.id)
  await settleRecording()
  r.start()
  await talk()
  expect(r.askStop).toHaveBeenCalledOnce()
})

it.each(['joined', 'detected', 'off', 'deferred'] as const)('does not apply the manual idle limit in mode %s', async mode => {
  const r = rig(mode === 'deferred'), { id } = r.start()
  if (mode === 'joined') r.watcher.joined(id)
  if (mode === 'off') r.watcher.setDetectionEnabled(false)
  if (mode === 'detected') r.mic(true) // same tick as the timeout
  r.advance(2 * limit)
  await r.watcher.tick()
  expect(activeMeeting()?.id).toBe(id)
  expect(r.idle).not.toHaveBeenCalled()
  expect(r.askStop).not.toHaveBeenCalled()
  if (mode === 'off') expect(r.read).not.toHaveBeenCalled()
  if (mode === 'detected') expect(activeMeeting()?.app).toBe('Zoom')
  if (mode === 'deferred') {
    expect(r.continuity.inactiveMs()).toBe(0)
    expect(r.continuity.silentMs()).toBe(0)
  }
})

it('a session continued with part of it still unread stops by itself like any other, and never asks for lack of words', async () => {
  const r = rig()
  const { id } = r.store.createMeeting({ title: 'Fixture', startedAt: 1, endedAt: 60_001, eventId: null, app: null, attendees: [], state: 'done' })
  r.store.updateMeeting(id, { transcriptionPending: true, transcriptionState: 'error' })
  continueMeeting(r.store, id, { part: 1, startMs: 60_000 })
  expect(activeMeeting()?.transcriptionDeferred).toBe(true)
  const h = r.helpers[0]
  r.advance(limit - 1)
  h.pcm('them', 0.5)
  r.advance(limit - 1)
  await r.watcher.tick()
  expect(activeMeeting()?.id).toBe(id)
  expect(r.continuity.conversationIdleMs()).toBe(0)
  r.advance(1)
  await r.watcher.tick()
  expect(activeMeeting()).toBeNull()
  expect(r.idle).toHaveBeenCalledOnce()
  expect(r.askStop).not.toHaveBeenCalled()
})

it('ignores buffered frames from a replaced helper and releases the blocker only when capture gives up', async () => {
  const r = rig(), { id } = r.start()
  r.advance(limit - 1)
  r.helpers[0].exit(1)
  r.advance(4000)
  r.helpers[0].pcm('me', 0.5)
  expect(r.continuity.inactiveMs()).toBe(4000)
  r.helpers[1].exit(1)
  expect(r.blocker.start).toHaveBeenCalledOnce()
  expect(r.blocker.stop).not.toHaveBeenCalled()
  r.helpers[2].exit(1)
  await recordingFinished(id)
  expect(activeMeeting()).toBeNull()
  expect(r.blocker.stop).toHaveBeenCalledOnce()
  expect(r.continuity.inactiveMs()).toBe(0)
})

it('ends a Zoom recording once if the helper refuses to mute, even with the mic still in use', async () => {
  const r = rig(), { id } = r.start('Zoom'), h = r.helpers[0]
  const events: string[] = []
  cleanup.push(onRecordingEvent(e => events.push(e.t === 'mic-state' ? e.state : e.t)))
  r.mic(true)
  await r.watcher.tick()
  expect(setMicMuted(id, true)).toBe(true)
  h.ack(1, false)
  await recordingFinished(id)
  expect(events).toEqual(['muting', 'unconfirmed', 'gave-up'])
  expect(h.commands).toEqual(['mute 1', 'stop'])
  expect(r.helpers).toHaveLength(1)
  expect(activeMeeting()).toBeNull()
  expect(r.store.meeting(id)?.state).toBe('stopped')
  expect(r.blocker.stop).toHaveBeenCalledOnce()
  expect(r.continuity.inactiveMs()).toBe(0)
  expect(r.idle).not.toHaveBeenCalled()
  expect(r.callEnded).not.toHaveBeenCalled()
})

it('stops on suspend even when paused and a metadata write fails, then starts a fresh clock on explicit resume', async () => {
  const r = rig(), { id } = r.start(), callEnded = vi.fn(), say = vi.fn()
  setRecordingPaused(id, true)
  vi.spyOn(r.store, 'updateMeeting').mockImplementationOnce(() => { throw new Error('SQLITE_FULL') })
  r.continuity.suspend(callEnded, say)
  // sleep with nothing being recorded has nothing to say
  r.continuity.suspend(callEnded, say)
  await recordingFinished(id)
  expect(r.helpers[0].commands).toEqual(['pause', 'stop'])
  expect(callEnded).toHaveBeenCalledExactlyOnceWith(id)
  expect(say).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id }))
  expect(activeMeeting()).toBeNull()
  expect(activeCapture()).toBeNull()
  expect(stopSavePending(id)).toBe(true)
  expect(r.blocker.stop).toHaveBeenCalledOnce()
  expect(retryStopSave(id)).toBe(true)
  r.advance(limit)
  expect(resumeMeeting(id, { part: 1, startMs: 100 })?.id).toBe(id)
  expect(r.continuity.inactiveMs()).toBe(0)
  expect(r.blocker.start).toHaveBeenCalledTimes(2)
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  r.continuity.suspend(() => { throw new Error('Window closed') }, say)
  expect(warn).toHaveBeenCalledWith('CALL suspend-stop could not notify the recording widget')
  expect(activeMeeting()).toBeNull()
  expect(r.blocker.stop).toHaveBeenCalledTimes(2)
})

it('keeps a Meet call across tab switches, then saves the last remote words with their name when the mic leaves', async () => {
  const r = rig(), app = 'com.google.Chrome'
  let emit!: (line: WatchLine) => void, onMic = true
  const signals = createSignals({
    micApps: async () => onMic ? [{ bundleId: app, name: 'Chrome' }] : [],
    helper: async ([command]) => command === 'browser-title' ? { title: 'Meet - abc-defg-hij' } : [],
    events: async () => [],
  })
  const logs: string[] = []
  const names = hookCallNames({
    store: medicalCallStore(r.store), myNames: () => ['Alex Morgan'], log: text => logs.push(text),
    watch: (_ids, onLine) => { emit = onLine; return { stop() {} } },
    onStart: fn => cleanup.push(onMeetingStart(fn)), onStop: fn => cleanup.push(onMeetingStop(fn)),
    onBind: fn => cleanup.push(onMeetingBound(fn)), onCapture: fn => cleanup.push(onCaptureStart(fn)),
    transcribed: async id => { await recordingFinished(id); await transcriptFinished(id) },
    changed: vi.fn(), every: () => {},
  })
  const sent: string[] = []
  // Only the speech engine is a stand-in. Its final line arrives after Stop.
  let finish!: () => void
  const final = new Promise<void>(resolve => { finish = resolve })
  cleanup.push(hookTranscription({
    store: r.store, modelPath: () => undefined, warn: vi.fn(),
    transcriber: async chunk => {
      if (chunk.track !== 'them') return []
      await final
      return [{ track: chunk.track, startMs: 100, endMs: 900, text: 'Hasta luego.' }]
    },
    nameOf: names.nameFor, send: segment => { r.continuity.transcript(segment); sent.push(segment.text) },
  }))
  const askStop = vi.fn()
  const watcher = new Watcher({
    read: signals.read, now: Date.now, active: activeMeeting, bindApp: bindMeetingApp,
    offer: vi.fn(), askStop, hide: vi.fn(), autoStopOn: () => true, autoStop: r.callEnded,
    silentMs: r.continuity.silentMs, inactiveMs: r.continuity.inactiveMs, conversationIdleMs: r.continuity.conversationIdleMs,
    manualIdleStopMs: limit,
    callWindow: names.callWindow,
  })
  const { id, startedAt } = r.start()
  const tile = (v: string) => {
    let node: AxNode = { r: 'AXStaticText', v }
    for (let i = 0; i < 7; i++) node = { r: 'AXGroup', k: [node] }
    return node
  }
  const { frame } = r.helpers[0]
  const tone = Float32Array.from({ length: 1600 }, (_, i) => 0.3 * Math.sin(i / 10))
  const away = async (duration: number) => {
    for (let t = 0; t < duration; t += 500) {
      r.advance(500)
      emit({ app, t: Date.now(), error: 'no-call-window' })
      frame('me', Date.now() - startedAt - 100, tone)
      await watcher.tick()
    }
  }
  try {
    await watcher.tick()
    expect(activeMeeting()?.app).toBe('Chrome')
    for (let ms = 0; ms < 3000; ms += 100) {
      r.advance(100)
      if (ms % 400 === 0) emit({ app, t: Date.now(), windows: [{ title: 'Meet - abc-defg-hij', tree: {
        r: 'AXWindow', k: [tile('Alex Morgan (You)'), tile('Dana Smith'), tile('IN THE MEETING')],
      } }] })
      frame('them', ms, ms < 1000 ? tone : new Float32Array(1600))
    }
    expect(names.callWindow(id)).toEqual({ goneMs: 0, tab: true })
    await away(12_000)
    expect(activeMeeting()?.id).toBe(id)
    expect(askStop).not.toHaveBeenCalled()
    onMic = false
    await away(7500)
    expect(activeMeeting()?.id).toBe(id)
    expect(r.continuity.silentMs()).toBe(0)
    await away(500)
    expect(activeMeeting()).toBeNull()
    expect(r.callEnded).toHaveBeenCalledOnce()
    expect(sent).toEqual([])
  } finally {
    finish()
    if (activeMeeting()) stopMeeting(id)
    await names.finished(id)
  }
  expect(sent).toEqual(['Hasta luego.'])
  expect(r.store.segments(id)).toMatchObject([{ track: 'them', speaker: 'Dana Smith', text: 'Hasta luego.' }])
  expect(r.store.meeting(id)?.attendees).toEqual([{ name: 'Dana Smith', email: null }])
  expect(r.store.recordingSpeakers(id)).toEqual([])
  expect(logs.join('\n')).not.toMatch(/Dana Smith|Alex Morgan|Hasta luego|abc-defg-hij/)
})
