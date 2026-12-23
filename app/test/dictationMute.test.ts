import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { muteOtherAudio, MUTE_WAIT_MS, SPEAKER_TAIL_MS } from '../src/main/dictation/mute'

vi.mock('node:child_process', () => ({ spawn: vi.fn() }))
vi.mock('../src/main/capture', () => ({ audioHelperPath: () => 'fixture-audio' }))

const helper = () => {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() })
  vi.mocked(spawn).mockReturnValueOnce(child as unknown as ReturnType<typeof spawn>)
  return child
}
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

it("logs the helper's muting line and its problems, and stops it", async () => {
  const child = helper()
  const info = vi.spyOn(console, 'info').mockImplementation(() => {}), warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const stop = muteOtherAudio()
  expect(spawn).toHaveBeenCalledWith('fixture-audio', ['mute-others'], { stdio: ['pipe', 'pipe', 'pipe'] })
  await vi.advanceTimersByTimeAsync(180)
  child.stdout.write('muting\n')
  child.stderr.write('mute-others: aggregate device failed: -1\n')
  await vi.advanceTimersByTimeAsync(0)
  expect(info).toHaveBeenCalledWith('DICTATION muting after 180 ms')
  expect(warn).toHaveBeenCalledWith('DICTATION mute-others: aggregate device failed: -1')
  stop()
  expect(child.kill).toHaveBeenCalledOnce()
})

it('is ready once other apps are silent at the mic: their speakers had a moment to finish', async () => {
  const child = helper(), ready = vi.fn()
  vi.spyOn(console, 'info').mockImplementation(() => {})
  const stop = muteOtherAudio(ready)
  await vi.advanceTimersByTimeAsync(MUTE_WAIT_MS - 100)
  child.stdout.write('muting\n')
  await vi.advanceTimersByTimeAsync(SPEAKER_TAIL_MS - 1)
  expect(ready).not.toHaveBeenCalled() // past the wait, but "muting" came in time
  await vi.advanceTimersByTimeAsync(1)
  expect(ready.mock.calls).toEqual([[true]])
  stop()
  expect(ready).toHaveBeenCalledOnce()
})

it('gives up waiting when muting is slow, and leaves the helper to mute late', async () => {
  const child = helper(), ready = vi.fn()
  vi.spyOn(console, 'info').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {})
  const stop = muteOtherAudio(ready)
  await vi.advanceTimersByTimeAsync(MUTE_WAIT_MS - 1)
  expect(ready).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(ready.mock.calls).toEqual([[false]])
  expect(child.kill).not.toHaveBeenCalled()
  child.stdout.write('muting\n')
  await vi.advanceTimersByTimeAsync(SPEAKER_TAIL_MS)
  expect(ready).toHaveBeenCalledOnce()
  stop()
})

it('says at once when other apps will not be muted: no permission, no helper, or stopped first', async () => {
  vi.spyOn(console, 'info').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {})
  // no System Audio Recording permission: the helper says so and exits
  const denied = helper(), notAllowed = vi.fn()
  muteOtherAudio(notAllowed)
  denied.stderr.write('mute-others: System Audio Recording is not allowed\n'); denied.emit('exit', 0)
  expect(notAllowed.mock.calls).toEqual([[false]])

  const missing = helper(), noHelper = vi.fn()
  muteOtherAudio(noHelper)
  missing.emit('error', new Error('ENOENT')); missing.emit('exit', null)
  expect(noHelper.mock.calls).toEqual([[false]])

  const child = helper(), stopped = vi.fn()
  muteOtherAudio(stopped)()
  expect(stopped.mock.calls).toEqual([[false]])
  child.stdout.write('muting\n')
  await vi.advanceTimersByTimeAsync(MUTE_WAIT_MS + SPEAKER_TAIL_MS)
  expect(stopped).toHaveBeenCalledOnce()
})
