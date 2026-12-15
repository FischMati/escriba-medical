import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'

type Reader = ChildProcessByStdio<Writable, Readable, null>

/** Una lectura por pedido. El auxiliar espera sin consultar dispositivos entre pedidos. */
export function createMicReader(binary: () => string, command: 'mic-apps' | 'mic-devices', idleMs: number) {
  let child: Reader | undefined
  let pending: { result: Promise<unknown>; resolve: (data: unknown) => void; reject: (error: Error) => void } | undefined
  let timer: NodeJS.Timeout | undefined

  function close(error?: Error) {
    clearTimeout(timer)
    const current = child
    child = undefined
    if (error) pending?.reject(error)
    else pending?.resolve([])
    pending = undefined
    if (!current) return
    current.stdin.end()
    if (current.exitCode === null && current.signalCode === null) current.kill()
  }

  function start() {
    const proc = spawn(binary(), [command, '--listen'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    child = proc
    const fail = (error: Error) => { if (child === proc) close(error) }
    proc.once('error', fail)
    proc.once('close', () => fail(new Error(command)))
    proc.stdin.on('error', fail)
    proc.stdout.on('error', fail)
    createInterface({ input: proc.stdout }).on('error', fail).on('line', line => {
      if (child !== proc || !pending) return
      try { pending.resolve(JSON.parse(line)) } catch { fail(new Error(command)); return }
      pending = undefined
      clearTimeout(timer)
      timer = setTimeout(close, idleMs)
      timer.unref()
    })
    return proc
  }

  function read(): Promise<unknown> {
    if (pending) return pending.result
    clearTimeout(timer)
    let resolve!: (data: unknown) => void, reject!: (error: Error) => void
    const result = new Promise<unknown>((yes, no) => { resolve = yes; reject = no })
    pending = { result, resolve, reject }
    timer = setTimeout(() => close(new Error(command)), 5000)
    timer.unref()
    try { (child ?? start()).stdin.write('read\n') }
    catch (e) { close(e instanceof Error ? e : new Error(command)) }
    return result
  }

  return { read, stop: () => close() }
}
