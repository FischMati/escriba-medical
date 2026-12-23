// The same /inference wire format Yogurt uses. Only the current process receives
// this per-launch capability. No file, meeting ID or speaker leaves the device.
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { requestTimeoutMs } from '../main/yogurt/transcribe'
import { LIVE_CPU_RTF, type WhisperServer } from '../main/yogurt/server'
import type { ParakeetToken } from '../main/yogurt/parakeet'
import type { Qwen3TranscriptResult, Qwen3TranscribeOpts } from './bridge'
import { workerBinaryPath } from './bridge'
import { knownLanguages, readByLanguage, type Part, type Span, type Spoken } from './spokenLanguages'

type Infer = (input: Qwen3TranscribeOpts, signal: AbortSignal) => Promise<Qwen3TranscriptResult>
/** cada tramo con voz, en muestras; ninguno: silencio */
type Detect = (wav: Buffer, signal: AbortSignal) => Promise<Span[]>
type Written = Part<Qwen3TranscriptResult>
const maxBody = 2 * 1024 * 1024
/** Work per second of speech, lately, over which there is no time to look for a second language inside each phrase. */
const HURRY = 0.5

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
    if (speech.length !== Number(count[1]) || speech.some(({ start, end }) => !(start >= 0 && start < end))) reject(new Error('Invalid speech timing'))
    else resolve(speech)
  })
  // Context for the detector only. Leave both the audio and clock of the
  // transcription intact, including very quiet words near a cut.
  const framed = Buffer.concat([wav.subarray(0, 44), Buffer.alloc(16000), wav.subarray(44), Buffer.alloc(16000)])
  framed.writeUInt32LE(framed.length - 8, 4)
  framed.writeUInt32LE(framed.length - 44, 40)
  child.stdin.end(framed)
})

// Yogurt uses the number and mean log probability of emitted pieces. Never
// substitute a mean for all tokens, count the language header or guess a score.
export function qwenTokens(result: Qwen3TranscriptResult, start: number, end: number): ParakeetToken[] {
  const { text, pieces, logprobs } = result
  if (!text.trim()) return []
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

/** what was spoken so far in this meeting: it travels with each request, so this server knows nothing about meetings */
function parseSpoken(field: unknown): Spoken {
  if (typeof field !== 'string') return {}
  return Object.fromEntries(Object.entries(JSON.parse(field) as Spoken).filter(([, seconds]) => Number.isFinite(seconds)))
}

/** how many samples the WAV holds. Yogurt always sends 16 kHz, mono, 16 bits */
function samplesIn(wav: Buffer): number {
  if (wav.length < 44 || wav.toString('latin1', 0, 4) !== 'RIFF' || wav.readUInt32LE(4) !== wav.length - 8 ||
      wav.toString('latin1', 8, 16) !== 'WAVEfmt ' || wav.readUInt32LE(16) !== 16 ||
      wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 ||
      wav.readUInt32LE(24) !== 16000 || wav.readUInt32LE(28) !== 32000 ||
      wav.readUInt16LE(32) !== 2 || wav.readUInt16LE(34) !== 16 || wav.toString('latin1', 36, 40) !== 'data' ||
      wav.readUInt32LE(40) !== wav.length - 44 || wav.length % 2) throw new Error('Invalid audio')
  return (wav.length - 44) / 2
}

/** Qwen gives no times. Each part has those of its first and last speech, in seconds. */
function timesOf(part: Span, speech: Span[]): { start: number; end: number } {
  const inside = speech.filter(s => s.end > part.start && s.start < part.end)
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

export function qwenServer(infer: Infer, detect: Detect = detectSpeech, cpu = () => false): WhisperServer {
  // The bridge may have fallen back to the CPU even when GPU was requested.
  // Report real elapsed/audio ratios to Yogurt. It owns the handoff.
  let ratios: number[] = []
  let timedOut = false
  const average = () => ratios.reduce((n, value) => n + value, 0) / ratios.length
  let pace = 0
  let address: string | undefined
  let opening: Promise<string> | undefined
  let launches = 0
  const active = new Set<AbortController>()
  let server: ReturnType<typeof createServer> | undefined

  async function transcribe(wav: Buffer, speech: Span[], form: FormData, signal: AbortSignal): Promise<{ parts: Written[]; spoken: Spoken }> {
    const before = parseSpoken(form.get('spoken'))
    if (!speech.length) return { parts: [], spoken: before }
    signal.throwIfAborted()
    const start = Math.max(0, speech[0].start - 8000), end = Math.min((wav.length - 44) / 2, speech.at(-1)!.end + 8000)
    const pcm = Float32Array.from({ length: end - start }, (_, i) => wav.readInt16LE(44 + (start + i) * 2) / 32768)
    const partial = form.get('beam_size') === '1' || form.has('partial')
    const asked = String(form.get('language') ?? 'auto')
    const main = asked === 'auto' ? undefined : asked
    const prompt = String(form.get('prompt') ?? '') || undefined
    const read = (from: number, to: number, language: string, maxTokens = partial ? 192 : 384) =>
      infer({ pcm: pcm.subarray(from - start, to - start), language, prompt, partial, maxTokens }, signal)
    let parts: Written[], spoken = before
    if (partial || cpu()) {
      // A quick look, or a slow computer: one reading, in the best heard of the languages of this meeting.
      const language = knownLanguages(before, main).join(',') || 'auto'
      parts = [{ start, end, language, reading: await read(start, end, language) }]
    } else {
      const began = performance.now();
      ({ parts, spoken } = await readByLanguage({ start, end, pcm, speech, main, spoken, hurry: pace > HURRY, read,
        listen: async (from, to) => (await read(from, to, 'auto', 0)).heard ?? [] }))
      pace = (pace + (performance.now() - began) / ((end - start) / 16)) / 2
    }
    // Where the model itself hears no speech, what it writes is made up.
    return { parts: parts.filter(({ reading }) => reading.text && reading.heard?.[0]?.language !== 'none'), spoken }
  }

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
        const speech = samplesIn(wav) ? await detect(wav, stop.signal) : []
        const { parts, spoken } = await transcribe(wav, speech, data, stop.signal)
        const languages = [...new Set(parts.map(part => part.reading.language ?? part.language))]
        const answer = data.has('response_format') ? { segments: segmentsOf(parts, speech) }
          : { text: parts.map(part => part.reading.text).join(' '), tokens: tokensOf(parts, speech) }
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ ...answer, spoken, languages }))
      } catch (error) {
        if (!stop.signal.aborted) console.error('ESCRIBA ASR', 'Qwen did not read a chunk:', error instanceof Error ? error.message : error)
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
      if (!cpu() || samples <= 0 || (at && at !== address)) return
      ratios = [...ratios, ms / (samples / 16)].slice(-5)
    },
    slow() { if (cpu()) timedOut = true },
  }
}
