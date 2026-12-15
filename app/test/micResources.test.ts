import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createMicReader } from '../src/main/micReader'
import { helperWatch, killAllWatches } from '../src/main/callNames/watch'
import { helperDecode } from '../src/main/asr/backfill'

const spawn = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async importOriginal => ({ ...await importOriginal<typeof import('node:child_process')>(), spawn }))

function createChild() {
  return Object.assign(new EventEmitter(), {
    stdout: new PassThrough(), stdin: new PassThrough(), stderr: new PassThrough(),
    exitCode: null, signalCode: null, kill: vi.fn(),
  })
}

beforeEach(() => { vi.useFakeTimers(); spawn.mockReset() })
afterEach(() => { killAllWatches(); vi.useRealTimers(); vi.restoreAllMocks() })

it('comparte la consulta pendiente, lee datos nuevos y cierra el auxiliar inactivo', async () => {
  const proc = createChild()
  spawn.mockReturnValue(proc)
  const reader = createMicReader(() => 'helper', 'mic-devices', 5000)
  const pending = Array.from({ length: 100 }, () => reader.read())
  expect(spawn).toHaveBeenCalledTimes(1)
  expect(proc.stdin.read().toString()).toBe('read\n')
  proc.stdout.write('[1]\n')
  expect(await Promise.all(pending)).toEqual(Array(100).fill([1]))
  await vi.advanceTimersByTimeAsync(1500)
  const next = reader.read()
  proc.stdout.write('[2]\n')
  expect(await next).toEqual([2])
  expect(spawn).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(4999)
  expect(proc.kill).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(proc.kill).toHaveBeenCalledOnce()
})

it('descarta la respuesta tardía de un lector bloqueado y permite volver a consultar', async () => {
  const old = createChild(), current = createChild()
  spawn.mockReturnValueOnce(old).mockReturnValueOnce(current)
  const reader = createMicReader(() => 'helper', 'mic-apps', 10000)
  const stalled = expect(reader.read()).rejects.toThrow('mic-apps')
  await vi.advanceTimersByTimeAsync(5000)
  await stalled
  expect(old.kill).toHaveBeenCalledOnce()
  const query = reader.read()
  old.stdout.write('[1]\n')
  old.emit('close')
  current.stdout.write('[2]\n')
  expect(await query).toEqual([2])
  const last = reader.read()
  reader.stop()
  expect(await last).toEqual([])
  expect(current.kill).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('libera lectores de hablantes que fallan antes de iniciar', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const proc = createChild()
  spawn.mockReturnValue(proc)
  helperWatch(() => 'missing')([], () => {})
  proc.emit('error', new Error('ENOENT'))
  proc.emit('close', -1)
  killAllWatches()
  expect(proc.kill).not.toHaveBeenCalled()
})

it('espera el cierre del decodificador antes de liberar el archivo', async () => {
  const proc = createChild()
  spawn.mockReturnValue(proc)
  const iterator = helperDecode('helper', 'prueba.ogg')
  proc.stdout.write(Buffer.alloc(4096))
  await iterator.next()
  let done = false
  const close = iterator.return(undefined).then(() => { done = true })
  await vi.advanceTimersByTimeAsync(10)
  expect(proc.kill).toHaveBeenCalledOnce()
  expect(done).toBe(false)
  proc.emit('close', 0)
  await close
  expect(done).toBe(true)
})
