import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'

const root = mkdtempSync(join(tmpdir(), 'escriba-native-'))
afterEach(() => rmSync(root, { recursive: true, force: true }))

// The real script over a made-up repository, with compilers that only leave an artifact behind.
it.skipIf(process.platform === 'win32')('builds the bridge and the worker again when only the workspace manifest or its lockfile changes', () => {
  const file = (path: string, text = '', mode = 0o644) => {
    const out = join(root, path)
    mkdirSync(dirname(out), { recursive: true }); writeFileSync(out, text); chmodSync(out, mode)
    return out
  }
  const lib = process.platform === 'darwin' ? 'libescriba_bridge.dylib' : 'libescriba_bridge.so'
  for (const name of ['rustc', 'xcrun']) file('bin/' + name, '#!/bin/sh\n', 0o755)
  file('bin/cargo', `#!/bin/sh\nmkdir -p target/release && touch target/release/escriba-llm-worker target/release/${lib}\n`, 0o755)
  for (const name of ['notification-native', 'qwen-vad']) file(`app/scripts/${name}.mjs`)
  const sources = [...['bridge', 'llm-worker', 'ipc', 'core'].map(name => file(`rust/crates/${name}/src/lib.rs`)), file('rust/Cargo.toml'), file('rust/Cargo.lock')]
  const script = join(root, 'app/scripts/escriba-native.mjs')
  copyFileSync(join(import.meta.dirname, '../../scripts/escriba-native.mjs'), script)
  const { ESCRIBA_NO_WORKER: _worker, ESCRIBA_LICENSE_PUBKEY: _key, ESCRIBA_DEFAULT_RELAY: _relay, ...env } = process.env
  const build = () => {
    const out = execFileSync(process.execPath, [script], { encoding: 'utf8', env: { ...env, HOME: root, PATH: `${join(root, 'bin')}:/usr/bin:/bin` } })
    return ['escriba-bridge.node', 'escriba-llm-worker'].filter(name => !out.includes(name + ' is up to date'))
  }
  const both = ['escriba-bridge.node', 'escriba-llm-worker']
  const old = new Date(Date.now() - 60_000), later = new Date(Date.now() + 60_000)
  for (const source of sources) utimesSync(source, old, old)
  expect(build()).toEqual(both)
  expect(build()).toEqual([])
  for (const name of ['Cargo.toml', 'Cargo.lock']) {
    utimesSync(join(root, 'rust', name), later, later)
    expect(build(), name).toEqual(both)
    utimesSync(join(root, 'rust', name), old, old)
    expect(build()).toEqual([])
  }
})
