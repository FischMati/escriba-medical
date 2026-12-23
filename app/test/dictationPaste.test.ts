import { execFile } from 'node:child_process'
import { afterEach, expect, it, vi } from 'vitest'
import { untilReleased } from '../src/main/dictation/paste'

vi.mock('node:child_process', () => ({ execFile: vi.fn() }))
vi.mock('../src/main/calendar', () => ({ helperPath: () => '/fixture/helper' }))
afterEach(() => { vi.clearAllMocks(); delete process.env.YOGURT_FAKE })

it.each(['darwin', 'win32'])('stops watching the chosen modifiers when the native helper exits on %s', async platform => {
  vi.mocked(execFile).mockImplementation(((_file: string, _args: string[], _options: object, done: () => void) => done()) as never)
  const signal = new AbortController().signal
  await untilReleased('ctrl,shift', signal, platform)
  expect(execFile).toHaveBeenCalledExactlyOnceWith('/fixture/helper', ['held', 'ctrl,shift'], expect.objectContaining({ signal }), expect.any(Function))
})

it('skips the watcher with no modifiers, an unsupported platform, or a simulated dictation', async () => {
  const signal = new AbortController().signal
  await untilReleased('', signal, 'darwin')
  await untilReleased('ctrl', signal, 'linux')
  process.env.YOGURT_FAKE = '1'
  await untilReleased('cmd', signal, 'darwin')
  expect(execFile).not.toHaveBeenCalled()
})
