// Keep this loader independent of packages, Electron, and any particular branch.
// The application's gitlink is the sole version selector.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const path = 'vendor/escriba-core'
const core = join(root, path)
const check = process.argv.includes('--check')
const update = process.argv.includes('--update')
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
const sha = git('ls-files', '--stage', '--', path).match(/^160000 ([a-f0-9]{40}) 0\t/)?.[1]
if (!sha) throw new Error('Missing or conflicted recording Core gitlink. Use a Git checkout of this app.')
const current = () => existsSync(join(core, '.git')) && git('-C', core, 'rev-parse', 'HEAD')
if (current() !== sha) {
  if (check) throw new Error('The recording Core checkout does not match ' + sha)
  if (current() && git('-C', core, 'status', '--porcelain')) throw new Error('Save local Core edits before updating.')
  console.log('Initializing private recording Core at ' + sha)
  execFileSync('git', ['submodule', 'update', '--init', '--checkout', '--', path], { cwd: root, stdio: 'inherit' })
}
if (current() !== sha || git('-C', core, 'status', '--porcelain', '--', 'tools', 'app', 'yogurt', 'yogurt.lock.json')) {
  throw new Error('Expected an unmodified Core at ' + sha + '. Commit Core changes and stage the gitlink first.')
}
const { materialize } = await import('../vendor/escriba-core/tools/materialize.mjs')
const { files, changed } = materialize({ root, core, check, update })
console.log('Recording Core ' + sha.slice(0, 12) + ' | ' + files + ' files | ' + changed + ' updated')
const { installYogurt } = await import('../vendor/escriba-core/tools/yogurt.mjs')
console.log('Yogurt ASR | ' + installYogurt(root, check) + ' files')
