// The same /inference wire format Yogurt uses. Only the current process receives
// this per-launch capability. No file, meeting ID or speaker leaves the device.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { buffer } from 'node:stream/consumers'
import { requestTimeoutMs, wavBytes } from '../main/yogurt/transcribe'
import { LIVE_CPU_RTF, type WhisperServer } from '../main/yogurt/server'
import type { ParakeetToken } from '../main/yogurt/parakeet'
import { workerBinaryPath, type Qwen3TranscriptResult, type Qwen3TranscribeOpts } from './bridge'
import { knownLanguages, readByLanguage, type Clip, type Part, type Span, type Spoken } from './spokenLanguages'

type Infer = (input: Qwen3TranscribeOpts, signal: AbortSignal) => Promise<Qwen3TranscriptResult>
/** where there is voice, in samples. Nowhere: silence */
type Detect = (wav: Buffer, signal: AbortSignal) => Promise<Span[]>
type Written = Part<Qwen3TranscriptResult>
type Readings = { parts: Written[]; spoken: Spoken }
const maxBody = 2 * 1024 * 1024
/** Work per second of speech, lately, over which there is no time to look for a second language inside each phrase. */
const HURRY = 0.5

/** the header Yogurt writes (16 kHz, mono, 16 bits) for this many bytes of audio */
function headerOf(bytes: number): Buffer {
  const header = wavBytes(new Float32Array(0))
  header.writeUInt32LE(36 + bytes, 4)
  header.writeUInt32LE(bytes, 40)
  return header
}

function samplesOf(wav: Buffer): Float32Array {
  const bytes = wav.length - 44
  if (bytes < 0 || bytes % 2 || !wav.subarray(0, 44).equals(headerOf(bytes))) throw new Error('Invalid audio')
  return Float32Array.from({ length: bytes / 2 }, (_, i) => wav.readInt16LE(44 + i * 2) / 32768)
}

// Unmodified whisper.cpp CLI, same Silero model and defaults as whisper-server.
// Only the detector gets silence at the edges. No decoded audio on disk.
const detectSpeech: Detect = (wav, signal) => new Promise((resolve, reject) => {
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
    if (code !== 0 || !count) return reject(new Error('Speech detection failed'))
    // whisper.cpp emits centiseconds.
    const samples = (wav.length - 44) / 2
    const speech = [...output.matchAll(/^Speech segment \d+: start = ([\d.]+), end = ([\d.]+)/gm)].map(([, start, end]) => ({
      start: Math.max(0, Math.round(Number(start) * 160) - 8000), end: Math.min(samples, Math.round(Number(end) * 160) - 8000),
    }))
    if (speech.length !== Number(count[1]) || speech.some(({ start, end }) => start >= end)) reject(new Error('Invalid speech timing'))
    else resolve(speech)
  })
  // Context for the detector only. Leave both the audio and clock of the
  // transcription intact, including very quiet words near a cut.
  const quiet = Buffer.alloc(16000)
  child.stdin.end(Buffer.concat([headerOf(wav.length - 44 + 2 * quiet.length), quiet, wav.subarray(44), quiet]))
})

// Yogurt uses the number and mean log probability of emitted pieces. Never
// substitute a mean for all tokens, count the language header or guess a score.
export function qwenTokens(result: Qwen3TranscriptResult, start: number, end: number): ParakeetToken[] {
  const { text, pieces, logprobs } = result
  if (!pieces?.length || pieces.length !== logprobs?.length ||
      logprobs.some(p => !Number.isFinite(p) || p > 0) ||
      pieces.join('').replace(/\s+/gu, ' ').trim() !== text) {
    throw new Error('Missing or invalid Qwen confidence')
  }
  let space = false
  return pieces.map((piece, i) => {
    const value = ((space ? ' ' : '') + piece).replace(/\s+/gu, ' ')
    space = value.endsWith(' ')
    return { text: value.trimEnd(), logprob: logprobs[i], start, end }
  })
}

const speechIn = (part: Span, speech: Span[]) => speech.filter(s => s.end > part.start && s.start < part.end)

/** Qwen gives no times. Each part has those of its first and last speech, in seconds. */
function timesOf(part: Span, speech: Span[]): { start: number; end: number } {
  const inside = speechIn(part, speech)
  return { start: Math.max(part.start, inside[0].start) / 16000, end: Math.min(part.end, inside.at(-1)!.end) / 16000 }
}

/** the parts as whisper-server would answer them. Yogurt starts a word at a leading space */
const segmentsOf = (parts: Written[], speech: Span[]) =>
  parts.map(part => ({ ...timesOf(part, speech), text: ' ' + part.reading.text }))

/** the parts as parakeet-server would answer them */
function tokensOf(parts: Written[], speech: Span[]): ParakeetToken[] {
  const tokens: ParakeetToken[] = []
  for (const part of parts) {
    const { start, end } = timesOf(part, speech), said = qwenTokens(part.reading, start, end)
    // Cut short for repeating itself: the rest is missing, so Whisper reads it again.
    if (part.reading.looped) for (const token of said) token.logprob = -1
    if (tokens.length) said[0].text = ' ' + said[0].text.trimStart()
    tokens.push(...said)
  }
  return tokens
}

/** Only this process knows the path, and all it sends there is chunks of audio. */
function refusal(req: IncomingMessage, path: string): 404 | 400 | undefined {
  const { host, origin, 'content-type': type } = req.headers, size = Number(req.headers['content-length'])
  if (req.method !== 'POST' || req.url !== path || origin || host !== '127.0.0.1:' + req.socket.localPort) return 404
  if (!type?.startsWith('multipart/form-data;') || !(size >= 44 && size <= maxBody)) return 400
}

export function qwenServer(infer: Infer, detect: Detect = detectSpeech, cpu = () => false): WhisperServer {
  /** `address`: the same as `url`, once it is open */
  type Endpoint = { http: Server; url: Promise<string>; address?: string }
  let endpoint: Endpoint | undefined
  let launches = 0
  const active = new Set<AbortController>()
  let pace = 0
  // The bridge may have fallen back to the CPU even when GPU was requested.
  // Report real elapsed/audio ratios to Yogurt. It owns the handoff.
  let ratios: number[] = []
  let timedOut = false
  const average = () => ratios.reduce((n, value) => n + value, 0) / ratios.length

  /** A quick look, or a slow computer: one reading, in the best heard of the languages of this meeting. */
  async function readAtOnce({ start, end, main, spoken, read }: Clip<Qwen3TranscriptResult>): Promise<Readings> {
    const language = knownLanguages(spoken, main).join(',') || 'auto'
    return { parts: [{ start, end, language, reading: await read(start, end, language) }], spoken }
  }

  async function readEachLanguage(clip: Clip<Qwen3TranscriptResult>): Promise<Readings> {
    const began = performance.now()
    const readings = await readByLanguage({ ...clip, hurry: pace > HURRY })
    pace = (pace + (performance.now() - began) / ((clip.end - clip.start) / 16)) / 2
    return readings
  }

  async function transcribe(samples: Float32Array, speech: Span[], form: FormData, signal: AbortSignal): Promise<Readings> {
    // What was spoken so far in this meeting travels with each request: this server knows nothing about meetings.
    const before: Spoken = JSON.parse(String(form.get('spoken') ?? '{}'))
    if (!speech.length) return { parts: [], spoken: before }
    const start = Math.max(0, speech[0].start - 8000), end = Math.min(samples.length, speech.at(-1)!.end + 8000)
    const partial = form.get('beam_size') === '1' || form.has('partial')
    const asked = String(form.get('language') ?? 'auto')
    const main = asked === 'auto' ? undefined : asked
    const prompt = String(form.get('prompt') ?? '') || undefined
    const read = (from: number, to: number, language: string, maxTokens = partial ? 192 : 384) =>
      infer({ pcm: samples.subarray(from, to), language, prompt, partial, maxTokens }, signal)
    const listen = async (from: number, to: number) => (await read(from, to, 'auto', 0)).heard ?? []
    const clip = { start, end, pcm: samples.subarray(start, end), speech, main, spoken: before, read, listen }
    const { parts, spoken } = await (partial || cpu() ? readAtOnce(clip) : readEachLanguage(clip))
    // Where the detector or the model itself hears no speech, what it writes is made up.
    const said = parts.filter(part => part.reading.text && part.reading.heard?.[0]?.language !== 'none' && speechIn(part, speech).length)
    return { parts: said, spoken }
  }

  /** a chunk as whisper-server or parakeet-server would answer it, and what medicalReader.ts wants to know besides */
  async function answer(form: FormData, signal: AbortSignal) {
    const wav = Buffer.from(await (form.get('file') as File).arrayBuffer()), samples = samplesOf(wav)
    const speech = samples.length ? await detect(wav, signal) : []
    const { parts, spoken } = await transcribe(samples, speech, form, signal)
    const said = form.has('response_format') ? { segments: segmentsOf(parts, speech) }
      : { text: parts.map(part => part.reading.text).join(' '), tokens: tokensOf(parts, speech) }
    return { ...said, spoken, languages: [...new Set(parts.map(part => part.reading.language ?? part.language))] }
  }

  async function serve(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const stop = new AbortController()
    res.once('close', () => stop.abort())
    try {
      const refused = refusal(req, path)
      if (refused) {
        res.writeHead(refused).end()
        return
      }
      const body = await buffer(req)
      active.add(stop)
      const form = await new Response(body, { headers: { 'content-type': req.headers['content-type']! } }).formData()
      const said = JSON.stringify(await answer(form, stop.signal))
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(said)
    } catch (error) {
      if (!stop.signal.aborted) console.error('ESCRIBA ASR', 'Qwen did not read a chunk:', error instanceof Error ? error.message : error)
      if (!res.destroyed) res.writeHead(500).end()
    } finally { active.delete(stop) }
  }

  function open(): Endpoint {
    const secret = '/' + randomBytes(32).toString('hex')
    const http = createServer({ requestTimeout: 10_000 }, (req, res) => serve(req, res, secret + '/inference'))
    const own: Endpoint = { http, url: new Promise((resolve, reject) => {
      http.once('error', reject)
      http.once('close', () => reject(new Error('Stopped Qwen endpoint')))
      http.listen(0, '127.0.0.1', () => {
        launches++
        own.address = 'http://127.0.0.1:' + (http.address() as AddressInfo).port + secret
        resolve(own.address)
      })
    }) }
    own.url.catch(() => { if (endpoint === own) endpoint = undefined })
    http.unref()
    return own
  }

  const url = () => (endpoint ??= open()).url
  function kill() {
    for (const pending of active) pending.abort()
    const prior = endpoint?.http
    endpoint = undefined
    prior?.close()
    prior?.closeAllConnections()
  }
  return {
    url, kill, async stop() { kill() },
    get running() { return !!endpoint?.address }, get ready() { return !!endpoint?.address }, get launches() { return launches },
    async alive(at) { return !active.size && !!endpoint?.http.listening && (!at || at === endpoint.address) },
    async wedged(at) {
      // Restarting the HTTP listener cannot interrupt an in-flight native call.
      // Hand control back to Yogurt's failure path instead of queuing duplicates.
      if (active.size) throw new Error('Qwen is still processing audio')
      if (at === endpoint?.address) kill()
      return url()
    },
    get cpuOnly() { return cpu() },
    get cpuRtf() { return cpu() && ratios.length ? average() : null },
    get tooSlow() { return cpu() && (timedOut || (ratios.length >= 2 && average() > LIVE_CPU_RTF)) },
    timeoutMs(samples) {
      // On the graphics card, time to start a hung worker again and read the chunk once more (qwen3Asr.ts).
      const base = requestTimeoutMs(samples) * (cpu() ? 1 : 3)
      return cpu() && ratios.length ? Math.max(base, Math.round(samples / 16 * Math.max(...ratios) * 4)) : base
    },
    gpuAgain: () => false,
    resetBudget() { ratios = []; timedOut = false },
    timed(samples, ms, at) {
      if (!cpu() || samples <= 0 || (at && at !== endpoint?.address)) return
      ratios = [...ratios, ms / (samples / 16)].slice(-5)
    },
    slow() { if (cpu()) timedOut = true },
  }
}
