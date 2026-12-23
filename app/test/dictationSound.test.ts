import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { expect, it, vi } from 'vitest'
import { playDictationSound } from '../src/main/dictation/sound'

vi.mock('node:child_process', () => ({ spawn: vi.fn() }))
vi.mock('../src/main/calendar', () => ({ helperPath: () => 'fixture-helper' }))

it.each(['start', 'done'] as const)('waits for the %s helper to close even when cancellation has already been reported', async cue => {
  const child = new EventEmitter(), controller = new AbortController()
  vi.mocked(spawn).mockReturnValueOnce(child as ReturnType<typeof spawn>)
  let quiet = false
  const playback = playDictationSound(cue, controller.signal).then(() => { quiet = true })
  expect(spawn).toHaveBeenLastCalledWith('fixture-helper', ['dictation-sound', cue],
    expect.objectContaining({ signal: controller.signal, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }))
  controller.abort()
  child.emit('error', new Error('aborted'))
  child.emit('exit', null, 'SIGTERM')
  await Promise.resolve()
  expect(quiet).toBe(false)
  child.emit('close', null, 'SIGTERM')
  await playback
  expect(quiet).toBe(true)
})

it('opens the cue search window when the start helper spawns', async () => {
  const child = new EventEmitter(), controller = new AbortController(), started = vi.fn()
  vi.mocked(spawn).mockReturnValueOnce(child as ReturnType<typeof spawn>)
  const playback = playDictationSound('start', controller.signal, started)
  expect(started).not.toHaveBeenCalled()
  child.emit('spawn')
  expect(started).toHaveBeenCalledExactlyOnceWith(expect.any(Number))
  child.emit('close', 0); await playback
})

it("passes on the Mac helper's times, and nothing from a helper that played nothing", async () => {
  for (const [said, times] of [
    ['up 1000 play 1040 heard 1090\n', { up: 1000, play: 1040, heard: 1090 }],
    ['up 1000 play 1040\n', { up: 1000, play: 1040, heard: undefined }],
    ['', undefined],
  ] as const) {
    const child = Object.assign(new EventEmitter(), { stderr: new PassThrough() }), timed = vi.fn()
    vi.mocked(spawn).mockReturnValueOnce(child as unknown as ReturnType<typeof spawn>)
    const playback = playDictationSound('start', new AbortController().signal, undefined, timed)
    child.stderr.write(said)
    await new Promise(r => setImmediate(r))
    child.emit('close', 0); await playback
    if (times) expect(timed).toHaveBeenCalledExactlyOnceWith(times)
    else expect(timed).not.toHaveBeenCalled()
  }
})

it('skips a cancelled sound that was still queued', async () => {
  vi.mocked(spawn).mockClear()
  await playDictationSound('start', AbortSignal.abort())
  expect(spawn).not.toHaveBeenCalled()
})
