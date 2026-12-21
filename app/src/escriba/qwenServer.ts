// The same /inference wire format Yogurt uses. Only the current process receives
// this per-launch capability. No file, meeting ID or speaker leaves the device.
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { requestTimeoutMs } from '../main/yogurt/transcribe'
import type { WhisperServer } from '../main/yogurt/server'
import type { Qwen3TranscribeOpts } from './bridge'
import { workerBinaryPath } from './bridge'

type Infer = (input: Qwen3TranscribeOpts) => Promise<string>
type Detect = (wav: Buffer, signal: AbortSignal) => Promise<boolean>
const maxBody = 2 * 1024 * 1024

// Unmodified whisper.cpp CLI, same Silero model and defaults as whisper-server.
// The pipe carries the exact WAV that Yogurt emitted. No decoded audio on disk.
export const containsSpeech: Detect = (wav, signal) => new Promise((resolve, reject) => {
  const dir = dirname(workerBinaryPath())
  const binary = join(dir, 'whisper-vad-speech-segments' + (process.platform === 'win32' ? '.exe' : ''))
  const child = spawn(binary, ['-f', '-', '-vm', join(dir, 'ggml-silero-v6.2.0.bin'), '-np', '-t', '1'],
    { windowsHide: true, signal, stdio: ['pipe', 'pipe', 'ignore'] })
  let output = ''
  child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk })
  child.on('error', reject)
  child.stdin.on('error', reject)
  child.on('close', code => {
    const count = output.match(/^Detected (\d+) speech segments:/m)
    if (code !== 0 || !count) reject(new Error('Speech detection failed'))
    else resolve(Number(count[1]) > 0)
  })
  child.stdin.end(wav)
})

export function qwenServer(infer: Infer, detect: Detect = containsSpeech): WhisperServer {
  let address: string | undefined
  let opening: Promise<string> | undefined
  let launches = 0
  let server: ReturnType<typeof createServer> | undefined
  function url(): Promise<string> {
    if (address) return Promise.resolve(address)
    if (opening) return opening
    const secret = '/' + randomBytes(32).toString('hex')
    const http = createServer({ requestTimeout: 10_000 }, async (req, res) => {
      const stop = new AbortController()
      res.once('close', () => stop.abort())
      try {
        if (req.method !== 'POST' || req.url !== secret + '/inference' || req.headers.origin ||
            req.headers.host !== '127.0.0.1:' + req.socket.localPort) {
          res.writeHead(404).end()
          return
        }
        const type = req.headers['content-type'] ?? ''
        const size = Number(req.headers['content-length'])
        if (!type.startsWith('multipart/form-data;') || !Number.isSafeInteger(size) || size < 44 || size > maxBody) {
          res.writeHead(400).end()
          return
        }
        const buffers: Buffer[] = []
        for await (const chunk of req) buffers.push(chunk)
        const data = await new Response(new Uint8Array(Buffer.concat(buffers)), { headers: { 'content-type': type } }).formData()
        const file = data.get('file')
        if (!file || typeof file === 'string') throw new Error('Missing audio')
        const wav = Buffer.from(await file.arrayBuffer())
        if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 ||
            wav.readUInt32LE(24) !== 16000 || wav.readUInt16LE(34) !== 16 || wav.toString('ascii', 36, 40) !== 'data' ||
            wav.readUInt32LE(40) !== wav.length - 44 || wav.length % 2) throw new Error('Invalid audio')
        const samples = (wav.length - 44) / 2
        const segments = []
        if (samples && await detect(wav, stop.signal)) {
          stop.signal.throwIfAborted()
          const pcm = Float32Array.from({ length: samples }, (_, i) => wav.readInt16LE(44 + i * 2) / 32768)
          const partial = data.get('beam_size') === '1'
          const language = String(data.get('language') ?? 'auto')
          const prompt = String(data.get('prompt') ?? '') || undefined
          const text = await infer({ pcm, language, prompt, partial, maxTokens: partial ? 192 : 384 })
          // Qwen reports one string, no word timestamps, language probabilities or logprobs.
          if (text) segments.push({ start: 0, end: samples / 16000, text })
        }
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ segments }))
      } catch {
        if (!res.destroyed) res.writeHead(500).end()
      }
    })
    server = http
    opening = new Promise<string>((resolve, reject) => {
      http.once('error', reject)
      http.once('close', () => reject(new Error('Stopped Qwen endpoint')))
      http.listen(0, '127.0.0.1', () => {
        const port = http.address()
        if (!port || typeof port === 'string' || server !== http) {
          http.close()
          reject(new Error('Stopped Qwen endpoint'))
          return
        }
        launches++
        address = 'http://127.0.0.1:' + port.port + secret
        resolve(address)
      })
      http.unref()
    }).finally(() => { if (http === server) opening = undefined })
    return opening
  }
  function kill() {
    const prior = server
    address = opening = server = undefined
    prior?.close()
    prior?.closeAllConnections()
  }
  return {
    url, kill, async stop() { kill() },
    get running() { return !!address }, get ready() { return !!address }, get launches() { return launches },
    async alive(at) { return !!server?.listening && (!at || at === address) },
    async wedged(at) { if (at === address) kill(); return url() },
    // Hardware selection and the life of the native worker belong to its bridge.
    cpuOnly: false, cpuRtf: null, tooSlow: false, timeoutMs: requestTimeoutMs,
    gpuAgain: () => false, resetBudget() {}, timed() {}, slow() {},
  }
}
