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

type Infer = (input: Qwen3TranscribeOpts, signal: AbortSignal) => Promise<string>
type Speech = false | { start: number; end: number }
type Detect = (wav: Buffer, signal: AbortSignal) => Promise<Speech>
const maxBody = 2 * 1024 * 1024

// Unmodified whisper.cpp CLI, same Silero model and defaults as whisper-server.
// Only the detector gets silence at the edges. No decoded audio on disk.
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
    else if (Number(count[1]) === 0) resolve(false)
    else {
      // whisper.cpp emits centiseconds. Qwen produces one line per input, so
      // retain interior pauses and map that line back to the first/last speech.
      const times = [...output.matchAll(/^Speech segment \d+: start = ([\d.]+), end = ([\d.]+)/gm)]
      const start = Math.max(0, Math.round(Number(times[0]?.[1]) * 160) - 8000)
      const end = Math.min((wav.length - 44) / 2, Math.round(Number(times.at(-1)?.[2]) * 160) - 8000)
      if (times.length !== Number(count[1]) || !(start >= 0 && start < end)) reject(new Error('Invalid speech timing'))
      else resolve({ start, end })
    }
  })
  // Context for the detector only. Leave both the audio and clock of the
  // transcription intact, including very quiet words near a cut.
  const framed = Buffer.concat([wav.subarray(0, 44), Buffer.alloc(16000), wav.subarray(44), Buffer.alloc(16000)])
  framed.writeUInt32LE(framed.length - 8, 4)
  framed.writeUInt32LE(framed.length - 44, 40)
  child.stdin.end(framed)
})

export function qwenServer(infer: Infer, detect: Detect = containsSpeech): WhisperServer {
  let address: string | undefined
  let opening: Promise<string> | undefined
  let launches = 0
  const active = new Set<AbortController>()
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
        active.add(stop)
        const data = await new Response(new Uint8Array(Buffer.concat(buffers)), { headers: { 'content-type': type } }).formData()
        const file = data.get('file')
        if (!file || typeof file === 'string') throw new Error('Missing audio')
        const wav = Buffer.from(await file.arrayBuffer())
        if (wav.length < 44 || wav.toString('latin1', 0, 4) !== 'RIFF' || wav.readUInt32LE(4) !== wav.length - 8 ||
            wav.toString('latin1', 8, 16) !== 'WAVEfmt ' || wav.readUInt32LE(16) !== 16 ||
            wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 ||
            wav.readUInt32LE(24) !== 16000 || wav.readUInt32LE(28) !== 32000 ||
            wav.readUInt16LE(32) !== 2 || wav.readUInt16LE(34) !== 16 || wav.toString('latin1', 36, 40) !== 'data' ||
            wav.readUInt32LE(40) !== wav.length - 44 || wav.length % 2) throw new Error('Invalid audio')
        const samples = (wav.length - 44) / 2
        const segments = []
        const speech = samples && await detect(wav, stop.signal)
        if (speech) {
          const { start, end } = speech
          stop.signal.throwIfAborted()
          const from = Math.max(0, start - 8000)
          const until = Math.min(samples, end + 8000)
          const pcm = Float32Array.from({ length: until - from }, (_, i) => wav.readInt16LE(44 + (from + i) * 2) / 32768)
          const partial = data.get('beam_size') === '1'
          const language = String(data.get('language') ?? 'auto')
          const prompt = String(data.get('prompt') ?? '') || undefined
          const text = await infer({ pcm, language, prompt, partial, maxTokens: partial ? 192 : 384 }, stop.signal)
          // Qwen reports one string, no word timestamps, language probabilities or logprobs.
          if (text) segments.push({ start: start / 16000, end: end / 16000, text })
        }
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ segments }))
      } catch {
        if (!res.destroyed) res.writeHead(500).end()
      } finally { active.delete(stop) }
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
    for (const pending of active) pending.abort()
    const prior = server
    address = opening = server = undefined
    prior?.close()
    prior?.closeAllConnections()
  }
  return {
    url, kill, async stop() { kill() },
    get running() { return !!address }, get ready() { return !!address }, get launches() { return launches },
    async alive(at) { return !active.size && !!server?.listening && (!at || at === address) },
    async wedged(at) {
      // Restarting the HTTP listener cannot interrupt an in-flight native call.
      // Hand control back to Yogurt's failure path instead of queuing duplicates.
      if (active.size) throw new Error('Qwen is still processing audio')
      if (at === address) kill()
      return url()
    },
    // Hardware selection and the life of the native worker belong to its bridge.
    cpuOnly: false, cpuRtf: null, tooSlow: false, timeoutMs: requestTimeoutMs,
    gpuAgain: () => false, resetBudget() {}, timed() {}, slow() {},
  }
}
