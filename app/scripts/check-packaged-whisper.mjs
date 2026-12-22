// node scripts/check-packaged-whisper.mjs <packaged resources/bin>
// The empty test model ships in the pinned source archive. It exercises the
// launcher, WAV and silence handling, not transcription accuracy or GPU speed.
import './check-packaged-vad.mjs'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { testModel, windowsLibraries } from './medical-whisper.mjs'

const app = fileURLToPath(new URL('../', import.meta.url))
const bin = resolve(process.argv[2])
const win = process.platform === 'win32'
const server = join(bin, 'whisper-server' + (win ? '.exe' : ''))
const help = spawnSync(server, ['--help'], { cwd: bin, encoding: 'utf8', timeout: 30000 })
if (help.error) throw help.error
assert.equal(help.status, 0, help.stderr)
assert.match(help.stdout + help.stderr, /--vad-model/)
if (win) {
  assert.match(help.stdout + help.stderr, /loaded CPU backend/i)
  // A runner may have no Vulkan device. The release still needs the loader,
  // the GPU backend and every CPU variant, including the baseline x64 one.
  const libs = windowsLibraries(join(app, 'resources/bin'), true)
  for (const file of ['vulkan-1.dll', ...libs]) {
    assert.ok(statSync(join(bin, file)).size > 0, 'Empty Whisper dependency: ' + file)
  }
} else {
  const info = execFileSync('xcrun', ['vtool', '-show-build', server], { encoding: 'utf8' })
  assert.match(info, /\bminos 14\.4\b/)
  execFileSync('lipo', ['-verify_arch', 'arm64', server])
}

execFileSync(process.execPath, [join(app, 'scripts/whisper-smoke.mjs'), '--bin', server,
  '--model', testModel,
  '--vad', join(bin, 'ggml-silero-v6.2.0.bin'), '--wav', join(dirname(bin), 'speed/clip.wav'),
  '--cpu', '--runs', '1', '--silence', ...(win ? ['--unicode-dir'] : [])], { stdio: 'inherit' })
