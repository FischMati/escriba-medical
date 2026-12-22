import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { serverOptions, stageWindowsServer, whisperCommit } from './medical-whisper.mjs'

test('Medical uses the same pinned whisper.cpp for both Yogurt builds', () => {
  const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
  const mac = read('../../vendor/escriba-core/yogurt/app/scripts/native.sh')
  const win = read('../../vendor/escriba-core/yogurt/app/scripts/whisper-build.mjs')
  const commit = mac.match(/^WHISPER_COMMIT=([a-f0-9]{40})$/m)?.[1]
  assert.equal(commit, whisperCommit)
  assert.ok(win.includes("WHISPER_COMMIT = '" + whisperCommit + "'"))
})

test('Mac embeds Metal, Windows adds the VAD thread patch and portable backends', () => {
  const mac = serverOptions('darwin', false)
  assert.deepEqual(mac.patches, ['whisper-server.patch'])
  for (const flag of ['-DBUILD_SHARED_LIBS=OFF', '-DGGML_METAL=ON', '-DGGML_METAL_EMBED_LIBRARY=ON',
    '-DCMAKE_OSX_ARCHITECTURES=arm64', '-DCMAKE_OSX_DEPLOYMENT_TARGET=14.4']) assert.ok(mac.flags.includes(flag))
  const win = serverOptions('win32', true)
  assert.deepEqual(win.patches, [...mac.patches, 'whisper-vad-threads.patch'])
  for (const flag of ['Ninja', '-DGGML_NATIVE=OFF', '-DGGML_BACKEND_DL=ON', '-DGGML_CPU_ALL_VARIANTS=ON',
    '-DGGML_VULKAN=ON', '-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded']) assert.ok(win.flags.includes(flag))
  assert.ok(serverOptions('win32', false).flags.includes('-DGGML_VULKAN=OFF'))
})

test('Windows keeps the Qwen runtime and replaces only its Whisper binaries across builds', t => {
  const dir = mkdtempSync(join(tmpdir(), 'medical whisper-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const built = join(dir, 'built'), bin = join(dir, 'bin')
  mkdirSync(built)
  mkdirSync(bin)
  const runtime = ['vulkan-1.dll', 'vcruntime140.dll', 'escriba-llm-worker.exe', 'ggml-silero-v6.2.0.bin']
  const files = ['whisper-server.exe', 'whisper.dll', 'ggml.dll', 'ggml-base.dll', 'ggml-cpu-x64.dll', 'ggml-cpu-haswell.dll']
  for (const f of [...runtime, 'ggml-cpu-obsolete.dll']) writeFileSync(join(bin, f), 'keep')
  for (const f of [...files, 'vulkan-1.dll', 'unrelated.dll', 'parakeet-server.exe']) writeFileSync(join(built, f), 'new')
  assert.throws(() => stageWindowsServer(built, bin, true), /ggml-vulkan.dll/)
  writeFileSync(join(built, 'ggml-vulkan.dll'), 'new')
  stageWindowsServer(built, bin, true)
  assert.deepEqual(readdirSync(bin).sort(), [...runtime, ...files, 'ggml-vulkan.dll'].sort())
  for (const f of runtime) assert.equal(readFileSync(join(bin, f), 'utf8'), 'keep')
  rmSync(join(built, 'ggml-vulkan.dll'))
  stageWindowsServer(built, bin, false)
  assert.deepEqual(readdirSync(bin).sort(), [...runtime, ...files].sort())
  rmSync(join(built, 'ggml-cpu-x64.dll'))
  assert.throws(() => stageWindowsServer(built, bin, false), /ggml-cpu-x64.dll/)
})
