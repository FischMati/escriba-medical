import { EventEmitter } from 'node:events'
import type { FnEvent } from '../src/main/dictation/fn'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest'
import { hookDictation } from '../src/main/dictation'
import { DEFAULT_SHORTCUT } from '../src/shared/dictation'

const ipc = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(), keys: new Map<string, () => void>(),
  send: vi.fn(), float: vi.fn(), paste: vi.fn(), copy: vi.fn(), watchFn: vi.fn<(event: (edge: FnEvent) => void) => () => void>(),
  watchEscape: vi.fn<(pressed: () => void) => () => void>(),
  power: (() => {
    const fns = new Map<string, Set<() => void>>()
    const of = (e: string) => fns.get(e) ?? fns.set(e, new Set()).get(e)!
    return { on: (e: string, f: () => void) => { of(e).add(f) }, off: (e: string, f: () => void) => { of(e).delete(f) },
      emit: (e: string) => { for (const f of of(e)) f() }, listenerCount: (e: string) => of(e).size }
  })(), owner: vi.fn(), hide: vi.fn(),
  show: vi.fn(), bounds: vi.fn(), ignoreMouse: vi.fn(), sound: vi.fn<(cue: 'start' | 'done', signal: AbortSignal, started?: (at: number) => void) => Promise<void>>(),
  mute: vi.fn<(ready?: (muted: boolean) => void) => () => void>(),
}))
vi.mock('electron', () => ({
  ipcMain: { handle: (k: string, f: () => void) => ipc.handlers.set(k, f), on: (k: string, f: () => void) => ipc.handlers.set(k, f) },
  globalShortcut: { register: (k: string, f: () => void) => !!ipc.keys.set(k, f), unregister: (k: string) => ipc.keys.delete(k), isRegistered: (k: string) => ipc.keys.has(k) },
  BrowserWindow: class {
    static getAllWindows() { return [] }
    static fromWebContents(sender: object) { return ipc.owner(sender) }
    webContents = contents
    setIgnoreMouseEvents = ipc.ignoreMouse; loadFile() {} setBounds = ipc.bounds; showInactive = ipc.show; hide = ipc.hide; destroy() {} isDestroyed() { return false }
  },
  systemPreferences: { getMediaAccessStatus: () => 'granted' },
  powerMonitor: { on: (e: string, f: () => void) => ipc.power.on(e, f), off: (e: string, f: () => void) => ipc.power.off(e, f) },
  screen: { getCursorScreenPoint: () => ({}), getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1000, height: 700 } }) },
}))
vi.mock('../src/main/dictation/speech', async original => ({ ...await original<object>(), hasDictationSpeech: async () => true }))
vi.mock('../src/main/dictation/sound', () => ({ playDictationSound: ipc.sound }))
vi.mock('../src/main/dictation/mute', () => ({ muteOtherAudio: ipc.mute }))
vi.mock('../src/main/dictation/fn', () => ({ watchFn: ipc.watchFn, watchEscape: ipc.watchEscape, fnSystemAction: async () => true }))
vi.mock('../src/main/float', () => ({ floatingType: vi.fn(), floatOverFullScreen: ipc.float }))
vi.mock('../src/main/dictation/clipboard', () => ({ createDictationClipboard: () => ({ paste: ipc.paste, copy: ipc.copy }) }))
vi.mock('../src/main/dictation/paste', () => ({ untilReleased: async () => {} }))
vi.mock('../src/main/paths', async (original) => ({ ...await original<object>(), isFake: () => false }))
const contents = { send: ipc.send, getZoomFactor: vi.fn(() => 1) }
beforeEach(() => {
  vi.useFakeTimers()
  const actual = process
  vi.stubGlobal('process', new Proxy(actual, { get: (obj, key) => key === 'platform' ? 'darwin' : Reflect.get(obj, key) }))
  ipc.sound.mockReset().mockResolvedValue(undefined)
  // other apps go quiet right after the helper starts
  ipc.mute.mockReset().mockImplementation(ready => { void Promise.resolve().then(() => ready?.(true)); return vi.fn() })
  ipc.watchEscape.mockReset().mockImplementation(() => vi.fn())
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); ipc.keys.clear(); ipc.handlers.clear(); vi.clearAllMocks() })

it('explains on enable, defers once, and requests Accessibility only on an explicit Allow', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dictation-permission-'))
  const request = vi.fn(async () => {})
  const phrase = ('Fictional résumé 🍋, "line two".\n').repeat(220).trim()
  expect(phrase.length).toBeGreaterThan(5_000)
  ipc.paste.mockResolvedValue('copied'); ipc.copy.mockResolvedValue(true)
  const service = hookDictation({ profile: dir, settingsFile: join(dir, 'settings.json'), words: () => [],
    read: async () => phrase, canPaste: async () => false, allowPaste: request })
  const call = (key: string, sender: object, ...values: unknown[]) => ipc.handlers.get('dictation:' + key)!({ sender }, ...values)
  const main = {}
  const dictate = async () => {
    ipc.keys.get(DEFAULT_SHORTCUT)!(); await vi.advanceTimersByTimeAsync(0)
    call('audio', contents, new Float32Array(16000))
    ipc.keys.get(DEFAULT_SHORTCUT)!(); await vi.advanceTimersByTimeAsync(10)
  }
  expect((await call('settings', main)).on).toBe(false)
  expect(await call('set', main, { on: true })).toMatchObject({ on: true, canPaste: false, pasteDeferred: false })
  await call('paste-explanation', main, false)
  await dictate()
  expect(ipc.hide).toHaveBeenCalledOnce()
  expect(ipc.send).toHaveBeenCalledWith('dictation:view', { state: 'hidden' })
  expect(ipc.sound.mock.calls.map(([cue]) => cue)).toEqual(['start', 'done'])
  expect(ipc.send).not.toHaveBeenCalledWith('dictation:view', expect.objectContaining({ state: 'copied' }))
  expect(ipc.paste).toHaveBeenCalledExactlyOnceWith(phrase, expect.any(AbortSignal), expect.any(Function), { pasteAutomatically: true, restoreClipboard: false })
  expect(ipc.copy).not.toHaveBeenCalled()
  const [item] = await call('history', main)
  expect(item.text).toBe(phrase)
  expect(await call('copy', main, item.id)).toBe(true)
  expect(ipc.copy).toHaveBeenCalledExactlyOnceWith(phrase)
  expect(request).not.toHaveBeenCalled()
  await call('allow-paste', main)
  expect(request).not.toHaveBeenCalled()
  await call('paste-explanation', main, true)
  await call('allow-paste', main)
  expect(request).toHaveBeenCalledOnce()
  service.stop()
})

it('learns one physical Fn tap, toggles on two taps, supports holds, and persists an empty binding', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dictation-fn-'))
  const d = { profile: dir, settingsFile: join(dir, 'settings.json'), words: () => [], read: async () => 'fixture',
    canPaste: async () => true, allowPaste: async () => {} }
  const owner = Object.assign(new EventEmitter(), { webContents: { send: vi.fn() }, isFocused: () => true })
  ipc.owner.mockReturnValue(owner)
  const stopWatch = vi.fn()
  ipc.watchFn.mockReturnValue(stopWatch)
  ipc.paste.mockResolvedValue('pasted')
  const service = hookDictation(d)
  const call = (k: string, ...args: unknown[]) => ipc.handlers.get('dictation:' + k)!({ sender: owner.webContents }, ...args)
  await call('set', { on: true })
  call('pick', true)
  expect(ipc.keys.has(DEFAULT_SHORTCUT)).toBe(false)
  const fn = ipc.watchFn.mock.calls[0][0]
  fn('ready'); fn('down'); fn('up')
  expect(owner.webContents.send).toHaveBeenCalledWith('dictation:fn-picked', true)
  expect(ipc.send).not.toHaveBeenCalledWith('dictation:listen', undefined)
  await call('set', { shortcut: 'Fn' }); call('pick', false)
  const speak = () => ipc.handlers.get('dictation:audio')!({ sender: contents }, new Float32Array(16000).fill(.05))
  fn('up'); fn('down'); fn('up'); await vi.advanceTimersByTimeAsync(0); speak()
  fn('down'); fn('cancel') // A chord must not stop the running tap dictation.
  expect(ipc.paste).not.toHaveBeenCalled()
  fn('down'); fn('up'); await vi.advanceTimersByTimeAsync(1)
  expect(ipc.paste).toHaveBeenCalledTimes(1)
  fn('down'); await vi.advanceTimersByTimeAsync(0); speak(); await vi.advanceTimersByTimeAsync(450); fn('up')
  await vi.advanceTimersByTimeAsync(1)
  expect(ipc.paste).toHaveBeenCalledTimes(2)
  fn('down'); fn('cancel'); fn('up')
  expect(ipc.paste).toHaveBeenCalledTimes(2)
  call('pick', true); owner.emit('blur')
  expect(owner.listenerCount('closed')).toBe(0)
  expect((await call('set', { shortcut: '' })).shortcut).toBe('')
  expect(stopWatch).toHaveBeenCalledOnce()
  expect(ipc.keys.size).toBe(0)
  service.stop()
  const reopened = hookDictation(d)
  expect(await call('settings')).toMatchObject({ on: true, shortcut: '' })
  expect(ipc.watchFn).toHaveBeenCalledOnce()
  expect(ipc.keys.size).toBe(0)
  reopened.stop()
})

function soundFixture(warm?: () => Promise<void> | undefined) {
  const dir = mkdtempSync(join(tmpdir(), 'dictation-sounds-'))
  const settingsFile = join(dir, 'settings.json')
  writeFileSync(settingsFile, JSON.stringify({ dictation: { on: true, shortcut: 'F8' } }))
  const read = vi.fn(async (_samples: Float32Array) => 'fixture')
  const deps = { profile: dir, settingsFile, words: () => [], read, canPaste: async () => true, allowPaste: async () => {}, warm }
  const service = hookDictation(deps)
  const call = (key: string, sender: object, ...args: unknown[]) => ipc.handlers.get('dictation:' + key)!({ sender }, ...args)
  const press = () => ipc.keys.get('F8')!()
  const audio = (value: number) => call('audio', contents, new Float32Array(16000).fill(value))
  return { service, deps, call, press, audio, read }
}

it.each(['micShortcut', 'recordingShortcut', 'openShortcut'])('refuses the saved %s even when no recording has claimed it', async field => {
  const { service, deps, call } = soundFixture()
  const saved = JSON.parse(readFileSync(deps.settingsFile, 'utf8'))
  writeFileSync(deps.settingsFile, JSON.stringify({ ...saved, [field]: 'CommandOrControl+Shift+R' }))
  try {
    expect(await call('set', {}, { shortcut: 'Shift+Command+R' })).toMatchObject({ shortcut: 'F8', taken: true })
    expect(JSON.parse(readFileSync(deps.settingsFile, 'utf8')).dictation.shortcut).toBe('F8')
    expect([...ipc.keys.keys()]).toEqual(['F8'])
    expect(await call('set', {}, { shortcut: 'F10' })).toMatchObject({ shortcut: 'F10', taken: false })
    expect([...ipc.keys.keys()]).toEqual(['F10'])
  } finally { service.stop() }
})

/** each Escape watch, in order: true once it stopped */
const escapeWatches = () => ipc.watchEscape.mock.results.map(r => (r.value as Mock).mock.calls.length > 0)
it.each(['darwin', 'win32'])('leaves Escape to the app in front, watches it only while listening, and cancels on two on %s', async platform => {
  const actual = process
  vi.stubGlobal('process', new Proxy(actual, { get: (obj, key) => key === 'platform' ? platform : Reflect.get(obj, key) }))
  ipc.paste.mockResolvedValue('pasted')
  const { service, press, audio } = soundFixture()
  expect(ipc.watchEscape).not.toHaveBeenCalled()
  const escape = () => ipc.watchEscape.mock.calls.at(-1)![0]()

  // one Escape is the app's: never a global shortcut, and the dictation goes on
  press(); await vi.advanceTimersByTimeAsync(0); audio(0.05)
  expect(ipc.keys.has('Escape')).toBe(false)
  expect(escapeWatches()).toEqual([false])
  escape()
  await vi.advanceTimersByTimeAsync(2000)
  press(); await vi.advanceTimersByTimeAsync(0)
  expect(ipc.paste).toHaveBeenCalledOnce()
  expect(escapeWatches()).toEqual([true])

  // two within the window throw it away
  press(); await vi.advanceTimersByTimeAsync(0); audio(0.05)
  expect(escapeWatches()).toEqual([true, false])
  escape(); escape()
  await vi.advanceTimersByTimeAsync(2000)
  expect(ipc.paste).toHaveBeenCalledOnce()
  expect(ipc.send).toHaveBeenCalledWith('dictation:stop-listening', undefined)
  expect(escapeWatches()).toEqual([true, true])

  // nothing watches Escape between dictations, or once Yogurt stops
  press(); await vi.advanceTimersByTimeAsync(0)
  service.stop()
  expect(escapeWatches()).toEqual([true, true, true])
  expect(ipc.keys.has('Escape')).toBe(false)
})

it('lets clicks pass through the overlay except when it offers a recovery action', async () => {
  const { service, press, call } = soundFixture()
  // floats like the recording pill: over full-screen apps, out of Mission Control
  expect(ipc.float).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ setIgnoreMouseEvents: ipc.ignoreMouse }))
  expect(ipc.ignoreMouse).toHaveBeenLastCalledWith(true)
  press(); await vi.advanceTimersByTimeAsync(0)
  expect(ipc.ignoreMouse).toHaveBeenLastCalledWith(true)
  call('mic-error', contents, true)
  expect(ipc.ignoreMouse).toHaveBeenLastCalledWith(false) // Open Settings is clickable.
  press(); await vi.advanceTimersByTimeAsync(0)
  expect(ipc.ignoreMouse).toHaveBeenLastCalledWith(true)
  call('mic-error', contents, false)
  expect(ipc.ignoreMouse).toHaveBeenLastCalledWith(true)
  service.stop()
})

it('fits the capsule and its recovery message around the same bottom anchor', async () => {
  const { service, press, call } = soundFixture()
  press(); await vi.advanceTimersByTimeAsync(0)
  const compact = { x: 476, y: 628, width: 49, height: 38 }
  expect(ipc.bounds).toHaveBeenLastCalledWith(compact)
  contents.getZoomFactor.mockReturnValueOnce(2.5).mockReturnValueOnce(2.5)
  call('mic-error', contents, true)
  expect(ipc.send).toHaveBeenCalledWith('dictation:view', { state: 'error', problem: 'microphone-blocked', maxWidth: 400 })
  const before = ipc.bounds.mock.calls.length
  call('size', {}, 'microphone-blocked', 332, 38)
  call('size', contents, 'model', 332, 38)
  call('size', contents, 'microphone-blocked', NaN, 38)
  expect(ipc.bounds).toHaveBeenCalledTimes(before)
  call('size', contents, 'microphone-blocked', 331.25, 55.5)
  expect(ipc.bounds).toHaveBeenLastCalledWith({ x: 334, y: 610, width: 332, height: 56 })
  contents.getZoomFactor.mockReturnValueOnce(1.5)
  call('size', contents, 'microphone-blocked', 331.25, 55.5)
  expect(ipc.bounds).toHaveBeenLastCalledWith({ x: 252, y: 582, width: 497, height: 84 })
  press(); await vi.advanceTimersByTimeAsync(0)
  call('size', contents, 'microphone-blocked', 332, 56)
  expect(ipc.bounds).toHaveBeenLastCalledWith(compact)
  service.stop()
})

it('opens the mic at the shortcut and retains the first samples while the start sound is still playing', async () => {
  const { service, call, press, audio, read } = soundFixture()
  let finishStart!: () => void, finishDone!: () => void
  ipc.sound.mockImplementationOnce(() => new Promise(resolve => { finishStart = resolve }))
    .mockImplementationOnce(() => new Promise(resolve => { finishDone = resolve }))
  ipc.paste.mockResolvedValue('copied')
  press()
  expect(ipc.send).toHaveBeenCalledWith('dictation:listen', undefined)
  audio(0.75) // Speech at the shortcut, before the sound worker even starts.
  await vi.advanceTimersByTimeAsync(0)
  expect(ipc.sound.mock.calls.map(([cue]) => cue)).toEqual(['start'])
  call('ready', contents)
  audio(0.5) // Speech over the still-playing cue.
  finishStart(); await vi.advanceTimersByTimeAsync(0)
  audio(0.125)
  press(); await vi.advanceTimersByTimeAsync(0)
  expect(read).toHaveBeenCalledOnce()
  const [samples] = read.mock.calls[0]
  expect(samples.length).toBe(48000)
  for (const [i, value] of [0.75, 0.5, 0.125].entries()) {
    expect(samples.subarray(i * 16000, (i + 1) * 16000).every(sample => sample === value)).toBe(true)
  }
  expect(ipc.sound.mock.calls.map(([cue]) => cue)).toEqual(['start', 'done'])
  expect(ipc.hide).toHaveBeenCalledOnce() // Done is still playing.
  finishDone()
  service.stop()
})

// the pill was up, ready to record, while the start sound still played: nobody knew when to talk (12-09)
it('says it is listening only once the start sound is over, with the microphone open from the press', async () => {
  const { service, call, press, audio, read } = soundFixture()
  let over!: () => void
  ipc.sound.mockImplementationOnce(() => new Promise(resolve => { over = resolve }))
  ipc.paste.mockResolvedValue('pasted')
  press(); await vi.advanceTimersByTimeAsync(0)
  expect(ipc.send).toHaveBeenCalledWith('dictation:listen', undefined)
  expect(ipc.send).not.toHaveBeenCalledWith('dictation:view', { state: 'listening' })
  call('ready', contents) // the pill's page loading meanwhile doesn't show it early either
  expect(ipc.send).not.toHaveBeenCalledWith('dictation:view', { state: 'listening' })
  audio(0.5) // talking over the cue is kept
  over(); await vi.advanceTimersByTimeAsync(0)
  expect(ipc.send).toHaveBeenCalledWith('dictation:view', { state: 'listening' })
  press(); await vi.advanceTimersByTimeAsync(0)
  expect(read.mock.calls[0][0].every((sample: number) => sample === 0.5)).toBe(true)
  service.stop()

  // no start sound: it says so at once
  const quiet = soundFixture()
  await quiet.call('set', {}, { playSounds: false })
  ipc.send.mockClear()
  quiet.press(); await vi.advanceTimersByTimeAsync(0)
  expect(ipc.send).toHaveBeenCalledWith('dictation:view', { state: 'listening' })
  quiet.service.stop()
})

it('requests the start sound on the press without waiting for the renderer, and keeps speech from the press', async () => {
  const { service, press, audio, read } = soundFixture()
  ipc.paste.mockResolvedValue('pasted')
  press()
  expect(ipc.sound.mock.calls.map(([cue]) => cue)).toEqual(['start'])
  expect(ipc.send).toHaveBeenCalledWith('dictation:view', { state: 'starting' })
  expect(ipc.send).not.toHaveBeenCalledWith('dictation:view', { state: 'listening' })
  expect(ipc.show).toHaveBeenCalledOnce()
  expect(ipc.send).toHaveBeenCalledWith('dictation:listen', undefined)
  audio(0.5)
  await vi.advanceTimersByTimeAsync(0)
  expect(ipc.show.mock.invocationCallOrder[0]).toBeLessThan(ipc.sound.mock.invocationCallOrder[0])
  expect(ipc.send).toHaveBeenCalledWith('dictation:view', { state: 'listening' })
  press(); await vi.advanceTimersByTimeAsync(0)
  expect(read.mock.calls[0][0].every((sample: number) => sample === 0.5)).toBe(true)
  press()
  expect(ipc.sound.mock.calls.map(([cue]) => cue)).toEqual(['start', 'done', 'start'])
  service.stop()
})

// a cold speech model: resting bars for the start sound, then the spinner, then the bars again (12-09)
it('requests the start sound before warming the model, and shows loading until the model is ready', async () => {
  const views = () => ipc.send.mock.calls.filter(([channel]) => channel === 'dictation:view').map(([, view]) => view.state)
  let loaded!: () => void
  const warm = vi.fn(() => new Promise<void>(resolve => { loaded = resolve }))
  const { service, call, press } = soundFixture(warm)
  let over!: () => void
  ipc.sound.mockImplementationOnce(() => new Promise(resolve => { over = resolve }))
  press()
  expect(ipc.sound).toHaveBeenCalledOnce()
  expect(ipc.sound).toHaveBeenCalledBefore(warm)
  await vi.advanceTimersByTimeAsync(0)
  expect(views()).toEqual(['loading'])
  call('ready', contents) // a page loading meanwhile shows the spinner too
  over(); await vi.advanceTimersByTimeAsync(0)
  expect(views()).toEqual(['loading', 'loading', 'loading'])
  loaded(); await vi.advanceTimersByTimeAsync(0)
  expect(views()).toEqual(['loading', 'loading', 'loading', 'listening'])
  service.stop()

  // loaded while the start sound still plays: resting bars until it is over, then listening
  ipc.send.mockClear()
  const quick = soundFixture(() => new Promise<void>(resolve => { loaded = resolve }))
  ipc.sound.mockImplementationOnce(() => new Promise(resolve => { over = resolve }))
  quick.press(); await vi.advanceTimersByTimeAsync(0)
  loaded(); await vi.advanceTimersByTimeAsync(0)
  expect(views()).toEqual(['loading', 'starting'])
  over(); await vi.advanceTimersByTimeAsync(0)
  expect(views()).toEqual(['loading', 'starting', 'listening'])
  quick.service.stop()
})

it('a sleep or a screen lock ends a dictation that is listening', async () => {
  for (const event of ['suspend', 'lock-screen']) {
    const { service, press, read } = soundFixture()
    press(); await vi.advanceTimersByTimeAsync(0)
    ipc.send.mockClear()
    ipc.power.emit(event); await vi.advanceTimersByTimeAsync(0)
    expect(ipc.send).toHaveBeenCalledWith('dictation:stop-listening', undefined)
    expect(read).not.toHaveBeenCalled()
    service.stop()
    expect(ipc.power.listenerCount(event)).toBe(0)
  }
})

it('stops the microphone and cancels the cue on a quick stop without reopening capture', async () => {
  const { service, press, read } = soundFixture()
  let finish!: () => void
  ipc.sound.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  press(); await vi.advanceTimersByTimeAsync(0)
  press(); await vi.advanceTimersByTimeAsync(0)
  expect(ipc.sound.mock.calls[0][1].aborted).toBe(true)
  finish(); await vi.advanceTimersByTimeAsync(0)
  expect(ipc.send.mock.calls.filter(([channel]) => channel === 'dictation:listen')).toHaveLength(1)
  expect(ipc.send).toHaveBeenCalledWith('dictation:stop-listening', undefined)
  expect(ipc.sound.mock.calls.map(([cue]) => cue)).toEqual(['start', 'done'])
  expect(read).not.toHaveBeenCalled()
  service.stop()
})

it('defaults existing profiles to sounds on, applies changes to the active dictation and persists the switch', async () => {
  const { service, deps, call, press, audio } = soundFixture()
  expect(await call('settings', {})).toMatchObject({ playSounds: true, on: true, shortcut: 'F8' })
  await call('set', {}, { playSounds: false })
  expect(JSON.parse(readFileSync(deps.settingsFile, 'utf8')).dictation).toMatchObject({ playSounds: false, on: true, shortcut: 'F8' })
  ipc.paste.mockResolvedValue('copied')
  press(); await vi.advanceTimersByTimeAsync(0); audio(0.125); press(); await vi.advanceTimersByTimeAsync(0)
  expect(ipc.sound).not.toHaveBeenCalled()
  expect(ipc.hide).toHaveBeenCalledOnce()

  // A silent start can still finish audibly if the setting changes while speaking.
  press(); await vi.advanceTimersByTimeAsync(0); audio(0.125)
  await call('set', {}, { playSounds: true })
  ipc.paste.mockResolvedValue('pasted')
  press(); await vi.advanceTimersByTimeAsync(0)
  expect(ipc.sound.mock.calls.map(([cue]) => cue)).toEqual(['done'])
  await call('set', {}, { playSounds: false })
  expect(ipc.sound.mock.calls[0][1].aborted).toBe(true)
  service.stop()
  const reopened = hookDictation(deps)
  expect(await call('settings', {})).toMatchObject({ playSounds: false, on: true, shortcut: 'F8' })
  reopened.stop()
})

it('opens the next microphone even while an interrupted finish sound is still stopping', async () => {
  const { service, call, press, audio } = soundFixture()
  let ended!: () => void
  ipc.sound.mockResolvedValueOnce(undefined).mockImplementationOnce(() => new Promise(resolve => { ended = resolve }))
  ipc.paste.mockResolvedValue('pasted')
  press(); await vi.advanceTimersByTimeAsync(0); audio(0.125); press(); await vi.advanceTimersByTimeAsync(0)
  ipc.send.mockClear()
  await call('set', {}, { playSounds: false })
  press(); await vi.advanceTimersByTimeAsync(0)
  expect(ipc.sound.mock.calls[1][1].aborted).toBe(true)
  expect(ipc.send).toHaveBeenCalledWith('dictation:listen', undefined)
  audio(0.125)
  ended(); await vi.advanceTimersByTimeAsync(0)
  expect(ipc.send.mock.calls.filter(([channel]) => channel === 'dictation:listen')).toHaveLength(1)
  service.stop()
})

it('the shortcut opens the next dictation at once while the last one is still being read', async () => {
  const { service, press, audio, read } = soundFixture()
  let late!: (words: string) => void
  read.mockImplementationOnce(() => new Promise(resolve => { late = resolve }))
  ipc.paste.mockResolvedValue('pasted')
  press(); await vi.advanceTimersByTimeAsync(0); audio(0.125)
  press(); await vi.advanceTimersByTimeAsync(0)
  expect(read).toHaveBeenCalledOnce()
  ipc.send.mockClear()
  press()
  expect(ipc.send).toHaveBeenCalledWith('dictation:listen', undefined)
  await vi.advanceTimersByTimeAsync(0) // the start sound plays first
  expect(ipc.send).toHaveBeenCalledWith('dictation:view', { state: 'listening' })
  // the old words come quickly: typed, ahead of the new take's
  late('old words'); await vi.advanceTimersByTimeAsync(0)
  expect(ipc.paste).toHaveBeenCalledExactlyOnceWith('old words', expect.any(AbortSignal), expect.any(Function), { pasteAutomatically: true, restoreClipboard: false })
  audio(0.125); press(); await vi.advanceTimersByTimeAsync(0)
  expect(ipc.paste.mock.calls.map(([text]) => text)).toEqual(['old words', 'fixture'])
  service.stop()
})

it('Fn opens the next dictation at once while the last one is still being read', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dictation-fn-busy-'))
  const settingsFile = join(dir, 'settings.json')
  writeFileSync(settingsFile, JSON.stringify({ dictation: { on: true, shortcut: 'Fn' } }))
  let late!: (words: string) => void
  const read = vi.fn((_samples: Float32Array) => new Promise<string>(resolve => { late = resolve }))
  ipc.watchFn.mockReturnValue(() => {})
  ipc.paste.mockResolvedValue('pasted')
  const service = hookDictation({ profile: dir, settingsFile, words: () => [], read, canPaste: async () => true, allowPaste: async () => {} })
  const fn = ipc.watchFn.mock.calls[0][0]
  const speak = () => ipc.handlers.get('dictation:audio')!({ sender: contents }, new Float32Array(16000).fill(.05))
  fn('ready'); fn('down'); fn('up'); await vi.advanceTimersByTimeAsync(0); speak()
  fn('down'); fn('up'); await vi.advanceTimersByTimeAsync(0)
  expect(read).toHaveBeenCalledOnce()
  ipc.send.mockClear()
  fn('down')
  expect(ipc.send).toHaveBeenCalledWith('dictation:listen', undefined)
  await vi.advanceTimersByTimeAsync(0) // the start sound plays first
  expect(ipc.send).toHaveBeenCalledWith('dictation:view', { state: 'listening' })
  fn('up'); await vi.advanceTimersByTimeAsync(0); speak()
  // the old words come late, and its start cue was never heard (it may have started in a password field): dropped
  await vi.advanceTimersByTimeAsync(2500)
  late('old words'); await vi.advanceTimersByTimeAsync(0)
  expect(ipc.paste).not.toHaveBeenCalled()
  expect(await ipc.handlers.get('dictation:history')!({})).toEqual([])
  fn('down'); fn('up'); await vi.advanceTimersByTimeAsync(0)
  expect(read).toHaveBeenCalledTimes(2)
  service.stop()
})

it('an Fn combo stops the start sound at its second key and aborts any queued cue', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dictation-fn-combo-'))
  const settingsFile = join(dir, 'settings.json')
  writeFileSync(settingsFile, JSON.stringify({ dictation: { on: true, shortcut: 'Fn' } }))
  ipc.watchFn.mockReturnValue(() => {})
  const service = hookDictation({ profile: dir, settingsFile, words: () => [], read: async () => 'fixture', canPaste: async () => true, allowPaste: async () => {} })
  const fn = ipc.watchFn.mock.calls[0][0]
  fn('ready')
  // the sound plays until the helper is stopped
  let playing!: AbortSignal
  ipc.sound.mockImplementationOnce((_cue, signal) => { playing = signal; return new Promise(stop => signal.addEventListener('abort', () => stop())) })
  fn('down'); await vi.advanceTimersByTimeAsync(0)
  expect(playing.aborted).toBe(false)
  fn('cancel')
  expect(playing.aborted).toBe(true)
  expect(ipc.hide).toHaveBeenCalledOnce()
  expect(ipc.send).toHaveBeenCalledWith('dictation:stop-listening', undefined)

  // A second press while the interrupted helper is closing must still be cancellable.
  const asked: boolean[] = []
  ipc.sound.mockImplementation(async (_cue, signal) => { asked.push(!signal.aborted) })
  fn('down'); fn('cancel'); await vi.advanceTimersByTimeAsync(1000)
  expect(asked).not.toContain(true)
  service.stop()
})

it.each(['darwin', 'win32'])('defaults and persists both paste preferences, and keeps history for each delivery on %s', async platform => {
  const actual = process
  vi.stubGlobal('process', new Proxy(actual, { get: (obj, key) => key === 'platform' ? platform : Reflect.get(obj, key) }))
  const { service, deps, call, press, audio } = soundFixture()
  expect(await call('settings', {})).toMatchObject({ pasteAutomatically: true, restoreClipboard: false, canPaste: true })
  await call('set', {}, { pasteAutomatically: 'false', restoreClipboard: 1 })
  expect(await call('settings', {})).toMatchObject({ pasteAutomatically: true, restoreClipboard: false })
  for (const pasteAutomatically of [true, false]) for (const restoreClipboard of [false, true]) {
    const options = { pasteAutomatically, restoreClipboard }
    await call('set', {}, options)
    ipc.paste.mockResolvedValue(pasteAutomatically ? 'pasted' : 'copied')
    press(); await vi.advanceTimersByTimeAsync(0); audio(0.125); press(); await vi.advanceTimersByTimeAsync(0)
    expect(ipc.paste).toHaveBeenLastCalledWith('fixture', expect.any(AbortSignal), expect.any(Function), options)
    expect(JSON.parse(readFileSync(deps.settingsFile, 'utf8')).dictation).toMatchObject(options)
  }
  expect((await call('history', {})).map((item: { text: string }) => item.text)).toEqual(['fixture', 'fixture', 'fixture', 'fixture'])
  service.stop()
  const reopened = hookDictation(deps)
  expect(await call('settings', {})).toMatchObject({ pasteAutomatically: false, restoreClipboard: true })
  reopened.stop()
})

/** each time other apps were muted, in order: true once their sound came back */
const mutes = () => ipc.mute.mock.results.map(r => (r.value as Mock).mock.calls.length > 0)
function muteFixture(dictation: Record<string, unknown>) {
  const dir = mkdtempSync(join(tmpdir(), 'dictation-mute-'))
  const settingsFile = join(dir, 'settings.json')
  writeFileSync(settingsFile, JSON.stringify({ dictation: { on: true, ...dictation } }))
  const read = vi.fn(async (_samples: Float32Array) => 'fixture')
  ipc.paste.mockResolvedValue('pasted')
  const service = hookDictation({ profile: dir, settingsFile, words: () => [], read, canPaste: async () => true, allowPaste: async () => {} })
  const call = (key: string, sender: object, ...args: unknown[]) => ipc.handlers.get('dictation:' + key)!({ sender }, ...args)
  /** F8 pressed and let go at once: a tap */
  const tap = async () => { ipc.keys.get('F8')!(); await vi.advanceTimersByTimeAsync(0) }
  /** a second of words from now on */
  const speak = () => call('audio', contents, new Float32Array(16000).fill(0.05), performance.timeOrigin + performance.now())
  const escapeTwice = () => { const escape = ipc.watchEscape.mock.calls.at(-1)![0]; escape(); escape() }
  return { service, call, read, tap, speak, escapeTwice, press: () => ipc.keys.get('F8')!(), fn: () => ipc.watchFn.mock.calls.at(-1)![0] }
}

it('mutes other apps from the start sound until capture stops, however it stops', async () => {
  const { service, call, read, tap, speak, escapeTwice, press } = muteFixture({ shortcut: 'F8', muteOthers: true })
  press(); await vi.advanceTimersByTimeAsync(0)
  expect(mutes()).toEqual([false])
  speak(); await tap() // tapped again
  expect(mutes()).toEqual([true])
  await tap(); escapeTwice()
  expect(mutes()).toEqual([true, true])
  await tap(); call('audio', contents, new Float32Array(10 * 60 * 16_000 + 1)) // the longest a take runs
  expect(mutes()).toEqual([true, true, true])
  await tap(); call('mic-error', contents, false)
  expect(mutes()).toEqual([true, true, true, true])
  await tap(); ipc.power.emit('suspend')
  expect(mutes()).toEqual([true, true, true, true, true])

  // the next take starts while this one is still being read: its own mute, from its own press
  read.mockImplementationOnce(() => new Promise(() => {}))
  await tap(); speak(); await tap()
  expect(mutes().slice(5)).toEqual([true])
  await tap()
  expect(mutes().slice(5)).toEqual([true, false])
  speak(); await tap()
  expect(mutes().slice(5)).toEqual([true, true])

  await tap(); await call('set', {}, { muteOthers: false }) // turned off mid-take
  expect(mutes()).toHaveLength(8)
  expect(mutes().every(Boolean)).toBe(true)
  speak(); await tap()
  await tap(); speak(); await tap() // a whole take with it off
  expect(ipc.mute).toHaveBeenCalledTimes(8)
  await call('set', {}, { muteOthers: true })
  await tap(); service.stop() // Yogurt quits
  expect(mutes()).toHaveLength(9)
  expect(mutes().every(Boolean)).toBe(true)
})

// muting built its device on the speakers alongside the start sound, and the beep came after the pill (12-10)
it('mutes other apps once the start sound is over, never during it', async () => {
  const { service, call, tap, press, speak } = muteFixture({ shortcut: 'F8', muteOthers: true })
  let over!: () => void
  ipc.sound.mockImplementationOnce(() => new Promise(resolve => { over = resolve }))
  press(); await vi.advanceTimersByTimeAsync(0)
  expect(ipc.sound.mock.calls.map(([cue]) => cue)).toEqual(['start'])
  expect(ipc.mute).not.toHaveBeenCalled()
  over(); await vi.advanceTimersByTimeAsync(0)
  expect(mutes()).toEqual([false])
  speak(); await tap()
  expect(mutes()).toEqual([true])

  // stopped while the start sound still plays: other apps were never muted
  ipc.sound.mockImplementationOnce((_cue, signal) => new Promise(resolve => signal.addEventListener('abort', () => resolve())))
  await tap(); await tap()
  expect(ipc.sound.mock.calls.map(([cue]) => cue)).toEqual(['start', 'done', 'start', 'done'])
  expect(ipc.mute).toHaveBeenCalledOnce()

  // no start sound: muted from the press
  await call('set', {}, { playSounds: false })
  await tap()
  expect(mutes()).toEqual([true, false])
  service.stop()
})

const views = () => ipc.send.mock.calls.filter(([channel]) => channel === 'dictation:view').map(([, view]) => view.state)

it.each([
  { shortcut: 'Fn', playSounds: true, finishEarly: false },
  { shortcut: 'F8', playSounds: true, finishEarly: false },
  { shortcut: 'Fn', playSounds: false, finishEarly: false },
  { shortcut: 'Fn', playSounds: true, finishEarly: true },
])('keeps opening speech while sound and muting start ($shortcut, sounds=$playSounds, early=$finishEarly)', async ({ shortcut, playSounds, finishEarly }) => {
  const { service, call, read, press, fn } = muteFixture({ shortcut, playSounds, muteOthers: true })
  // Three syllables per second, with distinct audio from the first sample onward.
  const samples = Float32Array.from({ length: 32000 }, (_, i) =>
    0.08 * (0.6 + 0.4 * Math.cos(2 * Math.PI * 3 * i / 16000)) * Math.cos(2 * Math.PI * (180 * i / 16000 + 30 * (i / 16000) ** 2)))
  const phrase = 'Please send the revised document.'
  read.mockImplementation(async audio => audio.length === samples.length && audio[0] === samples[0] ? phrase : 'The revised document.')
  let soundOver!: () => void, muted!: (ok: boolean) => void
  ipc.sound.mockImplementationOnce((_cue, signal) => new Promise(resolve => {
    soundOver = resolve
    signal.addEventListener('abort', () => resolve(), { once: true })
  }))
  ipc.mute.mockImplementationOnce(ready => { muted = ready!; return vi.fn() })
  const edge = shortcut === 'Fn' ? fn() : undefined
  try {
    if (edge) { edge('ready'); edge('down') } else press()
    const start = performance.timeOrigin + performance.now()
    await vi.advanceTimersByTimeAsync(0)
    expect(ipc.send).toHaveBeenCalledWith('dictation:listen', undefined)
    // Feed 64 ms packets like the renderer. Speech begins at t=0, before either helper is ready.
    for (let at = 0; at < samples.length; at += 1024) {
      const packet = samples.slice(at, at + 1024)
      call('audio', contents, packet, start + at / 16)
      await vi.advanceTimersByTimeAsync(packet.length / 16)
      if (!finishEarly && at === 6144 && playSounds) { soundOver(); await vi.advanceTimersByTimeAsync(0) }
      if (!finishEarly && at === 12288) muted(true)
    }
    if (edge) edge('up'); else press()
    await vi.advanceTimersByTimeAsync(0)
    expect(read).toHaveBeenCalledOnce()
    expect(read.mock.calls[0][0].length).toBe(samples.length)
    expect(read.mock.calls[0][0]).toEqual(samples)
    expect(ipc.paste).toHaveBeenCalledWith(phrase, expect.any(AbortSignal), expect.any(Function), expect.any(Object))
  } finally { service.stop() }
})

it('waits for muting before saying it is listening, while retaining speech captured before then', async () => {
  const { service, call, read, tap, speak } = muteFixture({ shortcut: 'F8', muteOthers: true })
  let muted!: (ok: boolean) => void
  ipc.mute.mockImplementationOnce(ready => { muted = ready!; return vi.fn() })
  await tap()
  expect(ipc.mute).toHaveBeenCalledOnce() // the start sound is over: muting
  await vi.advanceTimersByTimeAsync(300)
  const first = new Float32Array(4800).fill(0.09)
  call('audio', contents, first)
  expect(views()).not.toContain('listening')
  muted(true)
  expect(views().at(-1)).toBe('listening')
  speak(); await tap()
  expect(read.mock.calls[0][0]).toEqual(Float32Array.of(...first, ...new Float32Array(16000).fill(0.05)))
  service.stop()
})

it('reads everything, as with muting off, when other apps could not be muted or muting was turned off meanwhile', async () => {
  const { service, call, read, tap, speak } = muteFixture({ shortcut: 'F8', muteOthers: true })
  const tv = () => call('audio', contents, new Float32Array(4800).fill(0.9))
  const all = Float32Array.of(...new Float32Array(4800).fill(0.9), ...new Float32Array(16000).fill(0.05))
  // no permission, the helper failed, or it was slow
  let muted!: (ok: boolean) => void
  ipc.mute.mockImplementationOnce(ready => { muted = ready!; return vi.fn() })
  await tap(); await vi.advanceTimersByTimeAsync(300); tv()
  muted(false)
  expect(views().at(-1)).toBe('listening')
  speak(); await tap()
  expect(read.mock.calls[0][0]).toEqual(all)

  // turned off while other apps were being muted: the helper stops and says it never muted them
  ipc.mute.mockImplementationOnce(ready => vi.fn(() => ready!(false)))
  await tap(); await vi.advanceTimersByTimeAsync(300); tv()
  expect(views().at(-1)).not.toBe('listening')
  await call('set', {}, { muteOthers: false })
  expect(views().at(-1)).toBe('listening')
  speak(); await tap()
  expect(read.mock.calls[1][0]).toEqual(all)
  service.stop()
})

it('unmutes when a held Fn is let go or an Fn chord cancels', async () => {
  const { service, speak, fn } = muteFixture({ shortcut: 'Fn', muteOthers: true })
  fn()('ready'); fn()('down'); await vi.advanceTimersByTimeAsync(0)
  expect(mutes()).toEqual([false])
  speak()
  await vi.advanceTimersByTimeAsync(450); fn()('up'); await vi.advanceTimersByTimeAsync(0)
  expect(mutes()).toEqual([true])
  fn()('down'); await vi.advanceTimersByTimeAsync(0)
  expect(mutes()).toEqual([true, false])
  fn()('cancel')
  expect(mutes()).toEqual([true, true])
  service.stop()
})

it('never mutes other apps with the setting off, or off a Mac', async () => {
  const off = muteFixture({ shortcut: 'F8' })
  expect((await off.call('settings', {})).muteOthers).toBe(false)
  // listening right after the start sound, and every sample read, as before
  await off.tap()
  expect(views().at(-1)).toBe('listening')
  off.call('audio', contents, new Float32Array(4800).fill(0.9)); off.speak(); await off.tap()
  expect(off.read.mock.calls[0][0]).toEqual(Float32Array.of(...new Float32Array(4800).fill(0.9), ...new Float32Array(16000).fill(0.05)))
  await off.tap(); off.escapeTwice()
  off.service.stop()
  const actual = process
  vi.stubGlobal('process', new Proxy(actual, { get: (obj, key) => key === 'platform' ? 'win32' : Reflect.get(obj, key) }))
  const windows = muteFixture({ shortcut: 'F8', muteOthers: true })
  expect((await windows.call('settings', {})).muteOthers).toBe(false)
  await windows.tap(); windows.speak(); await windows.tap()
  windows.service.stop()
  expect(ipc.paste).toHaveBeenCalledTimes(2) // both dictations did run
  expect(ipc.mute).not.toHaveBeenCalled()
})
