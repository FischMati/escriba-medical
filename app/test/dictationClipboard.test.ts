import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { createDictationClipboard } from '../src/main/dictation/clipboard'

vi.mock('node:child_process', () => ({ spawn: vi.fn() }))
vi.mock('../src/main/calendar', () => ({ helperPath: () => 'fixture-helper' }))
afterEach(() => { vi.useRealTimers(); vi.mocked(spawn).mockReset() })

function helper() {
  const stdin = new PassThrough(), stdout = new PassThrough()
  const child = Object.assign(new EventEmitter(), { stdin, stdout })
  let input = ''
  stdin.on('data', bytes => { input += bytes.toString() })
  vi.mocked(spawn).mockReturnValueOnce(child as unknown as ReturnType<typeof spawn>)
  return {
    input: () => input, ready: (mode: string) => stdout.write(mode + '\n'), say: (line: string) => stdout.write(line + '\n'),
    close(code: number) { stdout.end(); child.emit('close', code) },
  }
}

const text = 'two\nlines'
const payload = JSON.stringify(text) + '\n'

it.each([
  [true, false, ['paste']], [true, true, ['paste', 'restore']],
  [false, false, ['copy-only']], [false, true, ['copy-only']],
] as const)('passes paste=%s and restore=%s to the native helper', async (pasteAutomatically, restoreClipboard, args) => {
  const child = helper(), beforePaste = vi.fn()
  const done = createDictationClipboard().paste(text, new AbortController().signal, beforePaste, { pasteAutomatically, restoreClipboard })
  await setImmediate()
  expect(spawn).toHaveBeenCalledExactlyOnceWith('fixture-helper', ['dictation-deliver', ...args], expect.anything())
  child.ready(pasteAutomatically ? 'paste' : 'copy')
  child.close(pasteAutomatically ? 0 : 2)
  expect(await done).toBe(pasteAutomatically ? 'pasted' : 'copied')
  expect(beforePaste).toHaveBeenCalledTimes(pasteAutomatically ? 1 : 0)
})

it('never authorizes a paste when automatic pasting is off', async () => {
  const child = helper(), beforePaste = vi.fn()
  const done = createDictationClipboard().paste(text, new AbortController().signal, beforePaste, { pasteAutomatically: false })
  await setImmediate()
  child.ready('paste'); child.close(0)
  expect(await done).toBe('failed')
  expect(beforePaste).not.toHaveBeenCalled()
  expect(child.input()).toBe(payload)
})

it.each([
  { ready: 'paste', code: 0, result: 'pasted' },
  { ready: 'paste', code: 2, result: 'copied' }, // App refused paste. The original write stays available.
  { ready: 'copy', code: 2, result: 'copied' }, // No writable field or missing macOS Accessibility.
  { ready: 'paste', code: 3, result: 'secure' }, // Focus moved before commit.
  { ready: 'copy', code: 3, result: 'secure' },
  { ready: 'paste', code: 1, result: 'failed' }, // A newer clipboard owner or a failed write.
  { ready: 'copy', code: 1, result: 'failed' },
])('finishes a $ready transfer with $result (native status $code)', async ({ ready, code, result }) => {
  const child = helper(), beforePaste = vi.fn()
  const done = createDictationClipboard().paste(text, new AbortController().signal, beforePaste)
  await setImmediate()
  expect(spawn).toHaveBeenCalledExactlyOnceWith('fixture-helper', ['dictation-deliver', 'paste'],
    expect.objectContaining({ windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }))
  expect(child.input()).toBe(payload)
  expect(beforePaste).not.toHaveBeenCalled()
  child.ready(ready)
  expect(beforePaste).toHaveBeenCalledTimes(ready === 'paste' ? 1 : 0)
  expect(child.input()).toBe(payload + 'commit\n')
  child.close(code)
  expect(await done).toBe(result)
})

it.each([3, 1, -2])('handles an initially protected field or unavailable helper (%s) without authorizing any write', async code => {
  const child = helper(), beforePaste = vi.fn()
  const done = createDictationClipboard().paste(text, new AbortController().signal, beforePaste)
  await setImmediate()
  child.close(code)
  expect(await done).toBe(code === 3 ? 'secure' : 'failed')
  expect(beforePaste).not.toHaveBeenCalled()
  expect(child.input()).toBe(payload)
})

it('leaves a successful copy in place and starts the next request as soon as the first one exits', async () => {
  vi.useFakeTimers()
  const first = helper(), next = helper(), writer = createDictationClipboard()
  const a = writer.paste('first', new AbortController().signal, vi.fn())
  const b = writer.copy('second')
  await Promise.resolve()
  expect(spawn).toHaveBeenCalledTimes(1)
  first.ready('paste'); first.close(0)
  expect(await a).toBe('pasted')
  await Promise.resolve()
  expect(spawn).toHaveBeenCalledTimes(2)
  expect(spawn).toHaveBeenLastCalledWith('fixture-helper', ['dictation-deliver', 'copy'], expect.anything())
  next.ready('copy'); next.close(2)
  expect(await b).toBe(true)
  await vi.advanceTimersByTimeAsync(1500)
  expect(first.input()).toBe('"first"\ncommit\n')
  expect(next.input()).toBe('"second"\ncommit\n')
  expect(spawn).toHaveBeenCalledTimes(2)
})

// Restoring the clipboard keeps the helper open half a second after its paste: the words are in, so the pill must not
// wait for that. The next transfer still does, so it never takes the dictated text for the person's own clipboard.
it('reports the paste the moment the helper sends it, and the next transfer waits for the helper to exit', async () => {
  const first = helper(), next = helper(), writer = createDictationClipboard()
  const a = writer.paste('first', new AbortController().signal, vi.fn(), { restoreClipboard: true })
  const b = writer.copy('second')
  await setImmediate()
  first.ready('paste'); first.say('pasted')
  expect(await a).toBe('pasted')
  await setImmediate()
  expect(spawn).toHaveBeenCalledTimes(1)
  first.close(0)
  await setImmediate()
  expect(spawn).toHaveBeenCalledTimes(2)
  next.ready('copy'); next.close(2)
  expect(await b).toBe(true)
})

it.each(['copy', 'paste', 'showing-paste'])('cancels before the native clipboard write (%s)', async when => {
  const stop = new AbortController(), child = helper()
  const beforePaste = vi.fn(() => stop.abort())
  const done = createDictationClipboard().paste(text, stop.signal, beforePaste)
  await setImmediate()
  if (when !== 'showing-paste') stop.abort()
  child.ready(when === 'copy' ? 'copy' : 'paste'); child.close(1)
  expect(await done).toBe('failed')
  expect(child.input()).toBe(payload)
  expect(beforePaste).toHaveBeenCalledTimes(when === 'showing-paste' ? 1 : 0)
})

it('never opens a helper for a cancelled queued dictation', async () => {
  const child = helper(), writer = createDictationClipboard(), stop = new AbortController()
  const first = writer.copy(text), second = writer.paste('discard', stop.signal, vi.fn())
  await setImmediate()
  stop.abort()
  child.ready('copy'); child.close(2)
  expect(await first).toBe(true)
  expect(await second).toBe('failed')
  expect(spawn).toHaveBeenCalledOnce()
})

it.each(['unrecognized', 'paste'])('does not authorize an unexpected manual copy receipt (%s)', async ready => {
  const child = helper(), result = createDictationClipboard().copy(text)
  await setImmediate()
  child.ready(ready); child.close(2)
  expect(await result).toBe(false)
  expect(child.input()).toBe(payload)
})

it('aborts the transfer if the pill disappears before dispatch', async () => {
  const child = helper()
  const work = createDictationClipboard().paste(text, new AbortController().signal, () => { throw new Error('window closed') })
  await setImmediate()
  child.ready('paste'); child.close(1)
  expect(await work).toBe('failed')
  expect(child.input()).toBe(payload)
})

it('only reports paste after authorizing the actual shortcut', async () => {
  const child = helper(), beforePaste = vi.fn()
  const work = createDictationClipboard().paste(text, new AbortController().signal, beforePaste)
  await setImmediate()
  child.ready('copy'); child.close(0)
  expect(await work).toBe('failed')
  expect(beforePaste).not.toHaveBeenCalled()
})

// A clipboard owner that hangs (an app that renders its data on request) used to leave the pill spinning for good, and
// every later press was ignored while it waited
it('gives up on a helper that never answers, and stops it', async () => {
  vi.useFakeTimers()
  const h = helper()
  const kill = vi.fn(() => { h.close(1) })
  const clip = createDictationClipboard()
  const result = clip.paste(text, new AbortController().signal, () => {})
  await vi.advanceTimersByTimeAsync(0)
  const child = vi.mocked(spawn).mock.results[0].value as { kill?: () => void }
  child.kill = kill
  await vi.advanceTimersByTimeAsync(8_000)
  expect(kill).toHaveBeenCalled()
  expect(await result).toBe('failed')
})
