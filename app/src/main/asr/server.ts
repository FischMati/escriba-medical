import { spawn, type ChildProcess } from 'node:child_process'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { availableParallelism } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { helperFile } from '../../shared/platform'
import { requestTimeoutMs } from './transcribe'

/**
 * whisper-server (whisper.cpp, built by scripts/native.sh) on 127.0.0.1 with a random port.
 * It starts the first time something asks for its address; asr/index.ts stops it a while after the last meeting, and on quit.
 */
export function whisperServerPath(): string {
  const file = helperFile('whisper', process.platform)
  const candidates = [
    process.resourcesPath && join(process.resourcesPath, 'bin', file),
    join(__dirname, '../../resources/bin', file),
    join(__dirname, '../../../resources/bin', file),
    join(__dirname, '../../../../resources/bin', file),
  ].filter((x): x is string => !!x)
  return candidates.find((c) => existsSync(c)) ?? candidates.at(-1)!
}

const VAD_MODEL = 'ggml-silero-v6.2.0.bin'
/**
 * Silero VAD (scripts/native.sh fetches it, pinned with a sha256): whisper-server reads only the stretches with speech,
 * so a click or a notification on a quiet track is never made into words. Undefined when it is not there (a dev build
 * before native.sh ran): whisper reads everything, as before.
 */
export function vadModelPath(): string | undefined {
  const candidates = [
    process.resourcesPath && join(process.resourcesPath, 'vad', VAD_MODEL),
    join(__dirname, '../../resources/vad', VAD_MODEL),
    join(__dirname, '../../../resources/vad', VAD_MODEL),
    join(__dirname, '../../../../resources/vad', VAD_MODEL),
  ].filter((x): x is string => !!x)
  return candidates.find((c) => existsSync(c))
}
const freePort = (): Promise<number> => new Promise((resolve, reject) => {
  const s = createServer()
  s.once('error', reject)
  s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)) })
})

/** Windows has no ps: tasklist prints "whisper-server.exe","4242",... for a pid that exists, and an INFO line otherwise */
const windowsName = (pid: number): string | null =>
  execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true }).match(/^"([^"]+)"/m)?.[1] ?? null

/** Parakeet's server (native/parakeet-server), next to whisper-server: the same whisper.cpp, its parakeet.h */
export function parakeetServerPath(): string {
  const file = helperFile('parakeet', process.platform)
  const candidates = [
    process.resourcesPath && join(process.resourcesPath, 'bin', file),
    join(__dirname, '../../resources/bin', file),
    join(__dirname, '../../../resources/bin', file),
    join(__dirname, '../../../../resources/bin', file),
  ].filter((x): x is string => !!x)
  return candidates.find((c) => existsSync(c)) ?? candidates.at(-1)!
}

/** How a left-over process is looked up and killed; tests stand in for it */
export type ProcessLookup = { name(pid: number): string | null; kill(pid: number): void }
const realLookup: ProcessLookup = {
  name: (pid) => { try { return process.platform === 'win32' ? windowsName(pid) : execFileSync('ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8' }).trim() || null } catch { return null } },
  kill: (pid) => { try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ } },
}

/** the speech programs Yogurt starts: a left-over one of either is cleaned up */
const SERVERS = ['whisper-server', 'parakeet-server']
/**
 * A whisper-server (or parakeet-server) left over from a Yogurt that was killed would hold memory and a port forever.
 * The pid file names it; it is killed only if that pid is still a program called that (pids get reused).
 */
export function killStale(pidFile: string, deps: ProcessLookup = realLookup) {
  let pid = NaN
  try { pid = Number(readFileSync(pidFile, 'utf8').trim()) } catch { return }
  rmSync(pidFile, { force: true })
  if (!Number.isInteger(pid) || pid <= 1) return
  const name = deps.name(pid)
  if (name && SERVERS.includes(basename(name).replace(/\.exe$/i, ''))) deps.kill(pid)
}

type Opts = {
  binary: string
  model: string
  /** parakeet: parakeet-server, which takes the model, the address and the threads, and has no VAD or beam */
  engine?: 'whisper' | 'parakeet'
  /** the VAD model: whisper skips what isn't speech */
  vadModel?: string
  /** how long loading the model may take before giving up (it takes seconds) */
  startTimeoutMs?: number
  threads?: number
  /** where the running program's pid is kept, so a later start can clean up after a crash */
  pidFile?: string
  lookup?: ProcessLookup
  /** the wait before each relaunch in a meeting (tests: none) */
  backoffMs?: number[]
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  /**
   * Windows and Linux: a server that dies while loading is most likely a graphics driver failing under Vulkan, so every
   * launch after that runs on the processor (-ng): slower, but it works. A Mac never needs it (Metal).
   */
  gpuFallback?: boolean
  /** told once when that happens (the speed check measured with the graphics, so it times again on the next start) */
  onGpuOff?: () => void
  /**
   * With gpuFallback: does a launch on the graphics card hear words in a known clip? Some cards (#92 an Adreno, #76 a
   * Radeon RX 9070 XT) load whisper and answer every request with nothing; then it runs on the processor instead.
   */
  checkGpu?: (url: string) => Promise<boolean>
  /** start on the processor (a smaller model taking over in a meeting that already set the graphics card aside) */
  cpuOnly?: boolean
}

/** a meeting relaunches a dead or hung server at most this often, waiting longer each time */
export const RELAUNCH_BACKOFF_MS = [1000, 5000, 15_000]
/** this long without trouble since the last relaunch, and the relaunches are all there again */
export const HEALTHY_RESET_MS = 10 * 60_000
/**
 * On the processor, a model that takes longer than the audio it reads can't keep up with a meeting (#156: large-v3-turbo
 * took 1.7 times a clip's length on an i5-10400F). The time counts waiting behind the other track's request, which is
 * what keeping up means.
 */
export const LIVE_CPU_RTF = 1
/** finished requests on the processor it takes to judge its speed */
const CPU_SAMPLES = 2

export function createWhisperServer(o: Opts) {
  /** the program's name in the log and in errors */
  const name = o.engine === 'parakeet' ? 'parakeet-server' : 'whisper-server'
  let child: ChildProcess | null = null
  let starting: Promise<string> | null = null
  let address: string | null = null
  let launches = 0
  /** the address of the newest launch (known before it has loaded); a request tells which launch it used by this */
  let launchUrl: string | null = null
  const backoff = o.backoffMs ?? RELAUNCH_BACKOFF_MS
  const now = o.now ?? Date.now
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  /** relaunches used in this meeting, and when the last one was */
  let used = 0
  let lastRelaunch = 0
  /** the program went away without being asked to */
  let died = false
  /** with gpuFallback: the graphics card was set aside, until gpuAgain (the next meeting, or a saved recording) */
  let cpuOnly = o.cpuOnly ?? false
  /** why and when it was set aside, for the log when it is tried again */
  let offReason = ''
  /** time over audio length of the latest finished requests on the processor */
  let cpuRtfs: number[] = []
  /** requests on the processor that ran out of time while the server still answered */
  let slowOnCpu = 0
  const gpuOff = (why: string) => {
    cpuOnly = true
    offReason = `${why} (${new Date(now()).toISOString()})`
    cpuRtfs = []; slowOnCpu = 0
    console.error(`${name} ${why}; starting it again without the graphics card`)
    o.onGpuOff?.()
  }
  /** hangs on the graphics card (gpuFallback): the second one turns them off (#76) */
  let gpuHangs = 0
  /** a hang on the graphics card twice (#76: a GTX 1050 Ti under Vulkan never answered) turns them off for good */
  const GPU_HANGS = 2
  /** launches Yogurt itself ended (quitting, stopping): dying while loading is then no sign of a graphics driver (#127) */
  const ended = new WeakSet<ChildProcess>()

  const launch = async (): Promise<string> => {
    if (o.pidFile) { mkdirSync(dirname(o.pidFile), { recursive: true }); killStale(o.pidFile, o.lookup) }
    const port = await freePort()
    // beam 5, as in the model eval
    // 4 threads, never more than the computer has: with more, ggml's spinning threads made whisper 5 to 200 times slower
    const args = ['-m', o.model, '--host', '127.0.0.1', '--port', String(port), '-t', String(o.threads ?? Math.min(4, availableParallelism()))]
    if (o.engine !== 'parakeet') args.push('-bs', '5')
    if (o.vadModel && o.engine !== 'parakeet') args.push('--vad', '-vm', o.vadModel)
    if (cpuOnly) args.push('-ng')
    // which model goes in the log too: a report of poor transcripts needs to know if a smaller model was picked (#107)
    console.info('ASR', `${name} starts with ${basename(o.model)} on ${cpuOnly ? 'the processor' : 'the graphics card if it can'}`)
    const p = spawn(o.binary, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
    launches++
    child = p
    died = false
    if (o.pidFile && p.pid) writeFileSync(o.pidFile, String(p.pid))
    let err = ''
    // which graphics card whisper took goes in the log (on a computer with two, it says if it took the right one)
    let told = false
    p.stderr?.on('data', (d: Buffer) => {
      if (told) return
      err = (err + d.toString()).slice(-2000)
      const dev = err.match(/(?:whisper|parakeet)_backend_init_gpu: using ((?:Metal|Vulkan|CUDA|ROCm|HIP|SYCL|OpenCL|CPU)\d*) backend/i)?.[1]
      if (dev) { told = true; console.info('ASR', `${name} runs on ${dev}`) }
    })
    const gone = new Promise<never>((_, reject) => {
      p.once('error', () => reject(new Error(`${name} could not start`)))
      p.once('exit', (code, sig) => reject(new Error(`${name} exited (${code ?? sig})`)))
    })
    gone.catch(() => {})
    p.once('exit', () => {
      if (child === p) { child = null; address = null; died = true }
      if (o.pidFile) { try { if (Number(readFileSync(o.pidFile, 'utf8')) === p.pid) rmSync(o.pidFile, { force: true }) } catch { /* no file */ } }
    })
    const url = `http://127.0.0.1:${port}`
    launchUrl = url
    const healthy = (async () => {
      const deadline = Date.now() + (o.startTimeoutMs ?? 90_000)
      while (Date.now() < deadline) {
        try { if ((await fetch(url + '/', { signal: AbortSignal.timeout(2000) })).ok) return url } catch { /* not up yet */ }
        await new Promise((r) => setTimeout(r, 150))
      }
      throw new Error(`${name} did not start in time`)
    })()
    let up: string
    try { up = await Promise.race([healthy, gone]) } catch (e) {
      healthy.catch(() => {})
      if (o.gpuFallback && !cpuOnly && !ended.has(p) && (p.exitCode !== null || p.signalCode !== null)) gpuOff('stopped while loading')
      p.kill('SIGKILL')
      throw e
    }
    if (o.gpuFallback && !cpuOnly && o.checkGpu) {
      let hears = true
      try { hears = await o.checkGpu(up) } catch { console.warn('ASR gpu-check-failed') }
      if (!hears) {
        gpuOff('heard no words on the graphics card')
        if (child === p) { child = null; died = false }
        p.kill('SIGKILL')
        return launch()
      }
    }
    return up
  }

  const self = {
    get running() { return !!child && !!address },
    /** how many times the program has been started */
    get launches() { return launches },
    /** running and answering: a request now gets no start-up wait */
    get ready() { return !!(address && child) },
    /** it runs without the graphics card from now on (gpuFallback) */
    get cpuOnly() { return cpuOnly },
    /**
     * The address, starting the server if it is not running. A first start is free; starting again after the program
     * died or was killed uses one of the meeting's relaunches (3, each after a longer wait; all back after 10 minutes
     * without trouble). Once they are spent this throws instead of trying again.
     */
    url(): Promise<string> {
      if (address && child) return Promise.resolve(address)
      if (starting) return starting
      let wait = 0
      if (died) {
        if (used && now() - lastRelaunch >= HEALTHY_RESET_MS) used = 0
        if (used >= backoff.length) return Promise.reject(new Error(`${name} stopped and will not be started again this meeting`))
        wait = backoff[used]
        used++
        lastRelaunch = now()
      }
      starting = (wait ? sleep(wait) : Promise.resolve()).then(launch).then((u) => { address = u; return u }).finally(() => { starting = null })
      return starting
    },
    /** a new meeting: all relaunches again */
    resetBudget() { used = 0 },
    /**
     * The graphics card gets another chance (#156: once set aside it stayed off until Yogurt restarted, and the saved
     * recording was read on a processor too slow for the model). Asked with no meeting using the server, at the next
     * meeting and before a saved recording; within a meeting, a card that failed twice stays off. true: it will try.
     */
    gpuAgain(why: string): boolean {
      if (!o.gpuFallback || !cpuOnly || starting) return false
      console.info('ASR', `${name} tries the graphics card again for ${why}; it was set aside because it ${offReason || 'failed earlier'}`)
      cpuOnly = false; gpuHangs = 0; cpuRtfs = []; slowOnCpu = 0
      const p = child
      if (p) { ended.add(p); child = null; address = null; p.kill('SIGKILL') }
      died = false
      return true
    },
    /** how long a request with this many samples may take: on the processor, as long as its measured speed needs */
    timeoutMs(samples: number): number {
      const base = requestTimeoutMs(samples)
      if (!cpuOnly || !cpuRtfs.length) return base
      return Math.max(base, Math.round((samples / 16) * Math.max(...cpuRtfs) * 4))
    },
    /** a careful (final) request finished in ms: on the processor, that is its speed (not if it went to an older launch) */
    timed(samples: number, ms: number, at?: string) {
      if (!cpuOnly || samples <= 0 || (at !== undefined && at !== launchUrl)) return
      cpuRtfs = [...cpuRtfs, ms / (samples / 16)].slice(-5)
    },
    /** a request on the processor ran out of time while the server still answered: slow, not stuck */
    slow() { if (cpuOnly) slowOnCpu++ },
    /** the processor's speed with this model, time over audio length (null: not measured yet) */
    get cpuRtf(): number | null { return cpuOnly && cpuRtfs.length ? cpuRtfs.reduce((a, b) => a + b, 0) / cpuRtfs.length : null },
    /** on the processor and too slow to keep up with a meeting */
    get tooSlow(): boolean { return cpuOnly && (slowOnCpu > 0 || (cpuRtfs.length >= CPU_SAMPLES && (self.cpuRtf ?? 0) > LIVE_CPU_RTF)) },
    /**
     * It hangs or died: kill it and start another (the same relaunch as after a crash). `used` is the address the failed
     * request went to (`at`); if a newer launch exists or is starting, another request already did this, so just wait for that one.
     */
    async wedged(at?: string): Promise<string> {
      if (at === undefined || starting || launchUrl !== at) return self.url()
      const p = child
      if (p) { child = null; address = null; p.kill('SIGKILL') }
      died = true
      if (o.gpuFallback && !cpuOnly && ++gpuHangs >= GPU_HANGS) {
        // a new way of running: the meeting's relaunches start over for it
        used = 0
        gpuOff('hung twice on the graphics card')
      }
      return self.url()
    },
    /** does the server at this address (default: the current one) answer? */
    async alive(at?: string): Promise<boolean> {
      const a = at ?? address
      if (!a) return false
      try { return (await fetch(a + '/', { signal: AbortSignal.timeout(2000) })).ok } catch { return false }
    },
    /** hard stop, for quitting (no waiting) */
    kill() { if (child) { ended.add(child); child.kill('SIGKILL') } },
    async stop(): Promise<void> {
      await starting?.catch(() => {})
      const p = child
      child = null; address = null; died = false
      // only our own pid: a newer server may have written its own
      if (o.pidFile && p?.pid) { try { if (Number(readFileSync(o.pidFile, 'utf8')) === p.pid) rmSync(o.pidFile, { force: true }) } catch { /* no file */ } }
      if (!p || p.exitCode !== null || p.signalCode) return
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => p.kill('SIGKILL'), 3000)
        p.once('exit', () => { clearTimeout(t); resolve() })
        p.kill('SIGTERM')
      })
    },
  }
  return self
}
export type WhisperServer = ReturnType<typeof createWhisperServer>

/**
 * What the transcriber does when a request fails. Anything but a timeout is checked with a ping. A timeout on the
 * graphics card means it hung (#76: the health check still answers then). On the processor, a server that still
 * answers is slow, not stuck (#156): relaunching it would only start the same slow work again and spend the meeting's
 * relaunches, so the request just fails (the saved recording fills it in) and `slow` is told.
 */
export const recoverer = (srv: WhisperServer, on: { slow?: () => void; gaveUp?: () => void } = {}) => async (reason: 'gone' | 'timeout', used?: string): Promise<boolean> => {
  try {
    if (reason === 'gone' && used && (await srv.alive(used))) return true
    if (reason === 'timeout' && srv.cpuOnly && used && (await srv.alive(used))) {
      console.warn(`whisper-server on the processor is slow, not stuck${srv.cpuRtf ? ` (${srv.cpuRtf.toFixed(2)} x the audio's length)` : ''}: not relaunched`)
      srv.slow()
      on.slow?.()
      return false
    }
    await srv.wedged(used)
    return true
  } catch {
    console.error('ASR server-recovery-failed')
    on.gaveUp?.()
    return false
  }
}
