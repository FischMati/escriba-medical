import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { helperPath } from '../calendar'

export type DictationDelivery = 'pasted' | 'copied' | 'secure' | 'failed'

/** delivered: the words are in (a paste resolves as soon as it is sent). exited: the helper is done, old clipboard put back. */
function transfer(text: string, mode: 'paste' | 'copy' | 'copy-only', signal?: AbortSignal, beforePaste?: () => void, restoreClipboard = false) {
  if (signal?.aborted) return { delivered: Promise.resolve<DictationDelivery>('failed'), exited: Promise.resolve() }
  let resolve!: (result: DictationDelivery) => void
  const delivered = new Promise<DictationDelivery>(r => { resolve = r })
  const exited = new Promise<void>(exit => {
    const child = spawn(helperPath(), ['dictation-deliver', mode, ...(mode === 'paste' && restoreClipboard ? ['restore'] : [])],
      { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    const lines = createInterface({ input: child.stdout })
    let approved: 'copy' | 'paste' | undefined
    // The helper waits for this session before publishing a normal clipboard entry.
    const cancel = () => {
      approved = undefined
      if (!child.stdin.writableEnded) child.stdin.end()
    }
    signal?.addEventListener('abort', cancel, { once: true })
    lines.once('line', ready => {
      if (child.stdin.writableEnded || signal?.aborted) return
      if (ready !== 'copy' && !(mode === 'paste' && ready === 'paste')) { cancel(); return }
      if (ready === 'paste') {
        try { beforePaste?.() } catch { cancel(); return }
      }
      if (signal?.aborted || child.stdin.writableEnded) return
      approved = ready
      child.stdin.end('commit\n')
      // the helper says so the moment its paste is sent; putting the old clipboard back can take it another 500 ms
      if (ready === 'paste') lines.once('line', line => { if (line === 'pasted' && approved) resolve('pasted') })
    })
    // an app that hangs while handing over its clipboard data would leave the pill spinning, and every later press
    // waiting: give up after 8 s (the helper's own steps take well under one)
    const stuck = setTimeout(() => { cancel(); child.kill?.() }, 8_000)
    child.on('error', () => { /* close follows a failed spawn */ })
    child.stdin.on('error', () => { /* the helper can exit immediately on secure focus */ })
    child.once('close', code => {
      clearTimeout(stuck)
      signal?.removeEventListener('abort', cancel)
      lines.close()
      if (code === 3) resolve('secure')
      else if (code === 0 && approved === 'paste') resolve('pasted')
      else resolve(code === 2 && approved ? 'copied' : 'failed')
      exit()
    })
    child.stdin.write(JSON.stringify(text) + '\n')
  }).catch(() => resolve('failed'))
  return { delivered, exited }
}

export function createDictationClipboard() {
  let idle: Promise<unknown> = Promise.resolve()
  // one helper at a time: the next starts once the last has exited, its clipboard put back
  function queue(...args: Parameters<typeof transfer>) {
    const started = idle.then(() => transfer(...args))
    idle = started.then(t => t.exited).catch(() => {})
    return started.then(t => t.delivered)
  }
  return {
    paste: (text: string, signal: AbortSignal, beforePaste: () => void, options: { pasteAutomatically?: boolean; restoreClipboard?: boolean } = {}) =>
      queue(text, options.pasteAutomatically === false ? 'copy-only' : 'paste', signal, beforePaste, options.restoreClipboard),
    copy: async (text: string) => await queue(text, 'copy') === 'copied',
  }
}
