// The VAD-only executable in the exact whisper.cpp revision used by Yogurt.
// No Whisper weights or transcription server are necessary for Qwen.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const app = fileURLToPath(new URL('../', import.meta.url))
const source = readFileSync(join(app, '../vendor/escriba-core/yogurt/app/scripts/native.sh'), 'utf8')
const commit = 'd1be6fde11ac6e0407606b4e42fe72d34add8037'
if (!source.includes('WHISPER_COMMIT=' + commit + '\n')) throw new Error('Recheck whisper.cpp source archive against Yogurt')
const model = source.match(/^VAD_URL=(https:\/\/huggingface.co\/ggml-org\/whisper-vad\/resolve\/\w+\/ggml-silero-v6.2.0.bin)$/m)?.[1]
const hash = source.match(/^VAD_SHA256=([0-9a-f]{64})$/m)?.[1]
if (!model || !hash) throw new Error('Missing upstream VAD reference')
const dir = join(app, 'native/.whisper-build', commit)
const bin = join(app, 'resources/bin')
const win = process.platform === 'win32'
const run = (cmd, ...args) => execFileSync(cmd, args, { cwd: dir, stdio: 'inherit' })
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex')
function download(url, file, sha) {
  if (existsSync(file) && digest(file) === sha) return
  run('curl', '--proto', '=https', '--proto-redir', '=https', '-fsSL', '--retry', '3', '-o', file + '.part', url)
  if (digest(file + '.part') !== sha) throw new Error('Checksum mismatch for ' + file)
  renameSync(file + '.part', file)
}
mkdirSync(dir, { recursive: true })
mkdirSync(bin, { recursive: true })
download(model, join(bin, 'ggml-silero-v6.2.0.bin'), hash)
const build = join(dir, 'build-' + process.platform + '-' + process.arch)
const target = 'whisper-vad-speech-segments'
const name = target + (win ? '.exe' : '')
const output = join(build, 'bin', win ? 'Release' : '', name)
if (!existsSync(output)) {
  const archive = join(dir, 'whisper.tar.gz')
  download('https://codeload.github.com/ggml-org/whisper.cpp/tar.gz/' + commit, archive,
    '645445da884df6dbd52b30f82d7be7c01d1767c938714e477e786b88d529e9f4')
  run('tar', '-xzf', archive)
  const cmake = process.env.CMAKE || 'cmake'
  run(cmake, '-S', 'whisper.cpp-' + commit, '-B', build, '-DCMAKE_BUILD_TYPE=Release',
    '-DBUILD_SHARED_LIBS=OFF', '-DGGML_METAL=OFF', '-DGGML_NATIVE=OFF', '-DWHISPER_BUILD_TESTS=OFF',
    '-DGGML_OPENMP=OFF', ...(win ? ['-G', 'Visual Studio 17 2022', '-A', 'x64'] : []))
  run(cmake, '--build', build, '--config', 'Release', '--target', target, '--parallel', '4')
}
copyFileSync(output, join(bin, name))
