import { dirname, join } from 'node:path'
import { createWhisperServer, type WhisperServer } from '../main/yogurt/server'
import { clipStart, hearsClip } from '../main/yogurt/speedCheck'
import { workerBinaryPath } from './bridge'
import type { EscribaSetup } from './qwen3Setup'
import type { Qwen3AsrController } from './qwen3Asr'

export function whisperFiles() {
  const dir = dirname(workerBinaryPath())
  return {
    binary: join(dir, process.platform === 'win32' ? 'whisper-server.exe' : 'whisper-server'),
    vadModel: join(dir, 'ggml-silero-v6.2.0.bin'),
  }
}

// The primary slot is named "parakeet" in the pinned Yogurt code. Qwen
// implements that protocol. Without a verified backup it also speaks the
// single-engine protocol, so an offline upgrade keeps working.
export function medicalSpeech(
  setup: Pick<EscribaSetup, 'qwen3Paths' | 'backup' | 'wantWhisper'>,
  qwen: Pick<Qwen3AsrController, 'server'>,
  off: () => string | null = () => null,
  onGpuOff?: () => void,
) {
  const server = (model: string, pidFile?: string): WhisperServer => {
    if (model === setup.qwen3Paths()?.model) return qwen.server()
    const cpuOnly = process.platform !== 'darwin' && !!setup.backup()?.smaller.includes(model)
    const whisper = createWhisperServer({
      ...whisperFiles(), model, pidFile, cpuOnly, onGpuOff, gpuFallback: process.platform !== 'darwin' && !cpuOnly,
      checkGpu: async url => { const clip = clipStart(); return !clip || hearsClip(url, clip) },
    })
    // A Whisper that doesn't come back is no reason to pause the meeting: Qwen goes on reading it.
    const relaunch = whisper.wedged
    whisper.wedged = at => relaunch(at).catch(() => '')
    return whisper
  }
  return {
    server,
    routes: {
      modelPath: () => setup.backup()?.model ?? setup.qwen3Paths()?.model,
      parakeet: () => {
        const model = setup.qwen3Paths()?.model
        // Qwen also hears which language is spoken.
        if (model && setup.backup() && !off()) return { model, lid: model }
      },
      smallerModels: () => setup.backup()?.smaller ?? [],
      parakeetOff: () => off() ?? (setup.backup() ? null : 'Qwen3-ASR sin respaldo de Whisper'),
      wantWhisper: setup.wantWhisper,
      uncovered: setup.wantWhisper,
    },
  }
}
