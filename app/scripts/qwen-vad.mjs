// Qwen's standalone detector. Medical also builds Yogurt's fallback server
// from this archive, in a separate tree so its patches never change the detector.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildWhisperServer, whisperCommit as commit } from './medical-whisper.mjs'

const app = fileURLToPath(new URL('../', import.meta.url))
const yogurt = join(app, '../vendor/escriba-core/yogurt/app')
const source = readFileSync(join(yogurt, 'scripts/native.sh'), 'utf8').replaceAll('\r\n', '\n')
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
// Reuse the same MSVC environment and single-config generator as the other Windows workers.
const build = join(dir, 'build-' + process.platform + '-' + process.arch + (win ? '-ninja-utf8' : '-mac14.4-utf8'))
const target = 'whisper-vad-speech-segments'
const name = target + (win ? '.exe' : '')
const output = join(build, 'bin', name)
const withServer = process.argv.includes('--with-server')
const archive = join(dir, 'whisper.tar.gz')
const cmake = process.env.CMAKE || 'cmake'
if (!existsSync(output) || withServer) {
  download('https://codeload.github.com/ggml-org/whisper.cpp/tar.gz/' + commit, archive,
    '645445da884df6dbd52b30f82d7be7c01d1767c938714e477e786b88d529e9f4')
}
if (!existsSync(output)) {
  run('tar', '-xzf', archive)
  run(cmake, '-S', 'whisper.cpp-' + commit, '-B', build, '-DCMAKE_BUILD_TYPE=Release',
    '-DBUILD_SHARED_LIBS=OFF', '-DGGML_METAL=OFF', '-DGGML_NATIVE=OFF', '-DWHISPER_BUILD_TESTS=OFF',
    '-DGGML_OPENMP=OFF', ...(process.platform === 'darwin' ? ['-DCMAKE_OSX_DEPLOYMENT_TARGET=14.4'] : []), ...(win ? ['-G', 'Ninja'] : []))
  run(cmake, '--build', build, '--config', 'Release', '--target', target, '--parallel', '4')
}
// Match the Windows UTF-8 manifest of Yogurt's whisper-build.mjs (MIT, Frigade).
function utf8Manifest(exe) {
  const kits = 'C:\\Program Files (x86)\\Windows Kits\\10\\bin'
  const mt = readdirSync(kits).filter((v) => /^10\./.test(v)).sort().reverse()
    .map((v) => join(kits, v, 'x64', 'mt.exe')).find((p) => existsSync(p))
  if (!mt) { console.error('mt.exe (Windows SDK) is needed'); process.exit(1) }
  const manifest = join(build, 'utf8.manifest')
  writeFileSync(manifest, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3">
    <security><requestedPrivileges><requestedExecutionLevel level="asInvoker" uiAccess="false"/></requestedPrivileges></security>
  </trustInfo>
  <application xmlns="urn:schemas-microsoft-com:asm.v3">
    <windowsSettings><activeCodePage xmlns="http://schemas.microsoft.com/SMI/2019/WindowsSettings">UTF-8</activeCodePage></windowsSettings>
  </application>
</assembly>
`)
  run(mt, '-nologo', '-manifest', manifest, `-outputresource:${exe};#1`)
}
copyFileSync(output, join(bin, name))
if (win) utf8Manifest(join(bin, name))
if (withServer) buildWhisperServer({ yogurt, archive, cmake, bin, utf8Manifest })
