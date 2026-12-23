// Medical builds only whisper-server. Use the patches from the verified Core
// checkout, without Yogurt's Parakeet target, second VAD model or DLL cleanup.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
export const whisperCommit = 'd1be6fde11ac6e0407606b4e42fe72d34add8037'
// Keep the path short for MSVC's nested Vulkan shader generator.
const cache = 'app/native/.whisper-build/ws'
const dir = join(root, cache)
const source = join(dir, 'src')
const build = join(dir, 'b')
export const testModel = join(source, 'models/for-tests-ggml-tiny.en.bin')

export function serverOptions(platform, vulkan) {
  const common = ['-DCMAKE_BUILD_TYPE=Release', '-DWHISPER_BUILD_TESTS=OFF', '-DWHISPER_BUILD_SERVER=ON',
    '-DGGML_NATIVE=OFF', '-DGGML_OPENMP=OFF']
  if (platform === 'darwin') return {
    patches: ['whisper-server.patch'],
    flags: [...common, '-DBUILD_SHARED_LIBS=OFF', '-DGGML_METAL=ON', '-DGGML_METAL_EMBED_LIBRARY=ON',
      '-DCMAKE_OSX_ARCHITECTURES=arm64', '-DCMAKE_OSX_DEPLOYMENT_TARGET=14.4'],
  }
  if (platform !== 'win32') throw new Error('Unsupported Medical platform: ' + platform)
  return {
    patches: ['whisper-server.patch', 'whisper-vad-threads.patch'],
    flags: [...common, '-G', 'Ninja', '-DBUILD_SHARED_LIBS=ON', '-DGGML_BACKEND_DL=ON',
      '-DGGML_CPU_ALL_VARIANTS=ON', '-DGGML_VULKAN=' + (vulkan ? 'ON' : 'OFF'),
      '-DCMAKE_POLICY_DEFAULT_CMP0091=NEW', '-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded'],
  }
}

// Only the DLLs produced by this target. The Vulkan loader, VC runtime and
// other helpers share resources/bin and must survive a rebuild.
const serverDll = file => /^(whisper|ggml(?:-base|-vulkan|-cpu-[\w-]+)?)\.dll$/i.test(file)
export function windowsLibraries(built, vulkan) {
  const libs = readdirSync(built).filter(serverDll)
  for (const file of ['whisper.dll', 'ggml.dll', 'ggml-base.dll', 'ggml-cpu-x64.dll', ...(vulkan ? ['ggml-vulkan.dll'] : [])]) {
    if (!libs.includes(file)) throw new Error('Missing Whisper library: ' + file)
  }
  return libs
}

export function stageWindowsServer(built, bin, vulkan) {
  const libs = windowsLibraries(built, vulkan)
  for (const file of readdirSync(bin)) {
    if (serverDll(file) && !libs.includes(file)) rmSync(join(bin, file))
  }
  for (const file of [...libs, 'whisper-server.exe']) copyFileSync(join(built, file), join(bin, file))
}

export function buildWhisperServer({ yogurt, archive, cmake, bin, utf8Manifest }) {
  const win = process.platform === 'win32'
  const vulkan = win && !!process.env.VULKAN_SDK
  const { patches, flags } = serverOptions(process.platform, vulkan)
  const files = patches.map(file => join(yogurt, 'native', file))
  files.push(join(root, 'app/native/medical-whisper-loopback.patch'))
  const stamp = join(dir, 'inputs')
  const inputs = createHash('sha256').update(JSON.stringify([whisperCommit, process.arch, flags]))
  for (const file of files) inputs.update(readFileSync(file))
  const key = inputs.digest('hex')
  const run = (cmd, ...args) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit' })
  if (!existsSync(stamp) || readFileSync(stamp, 'utf8') !== key) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(source, { recursive: true })
    run('tar', '-xzf', archive, '-C', source, '--strip-components', '1')
    // git apply in a subdirectory of the Medical checkout can silently skip
    // paths outside that prefix. Apply from the root with an explicit target.
    for (const file of files) run('git', 'apply', '--directory=' + cache + '/src', file)
    run(cmake, '-S', source, '-B', build, ...flags)
    writeFileSync(stamp, key)
  }
  run(cmake, '--build', build, '--config', 'Release', '--target', 'whisper-server', '--parallel', '4')
  const built = join(build, 'bin')
  if (win) {
    stageWindowsServer(built, bin, vulkan)
    utf8Manifest(join(bin, 'whisper-server.exe'))
  } else {
    copyFileSync(join(built, 'whisper-server'), join(bin, 'whisper-server'))
  }
}
