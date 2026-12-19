import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// electron-builder skips this file for --mac dir. DMG/ZIP from --prepackaged
// reuse the signed bundle, so the release feed needs to be part of it first.
const entries = [
  'owner: FischMati',
  'repo: escriba-descargas',
  'provider: github',
  'releaseType: release',
  'updaterCacheDirName: escriba-updater',
]
export function medicalUpdateFeed(app, { create = false } = {}) {
  const path = join(app, 'Contents/Resources/app-update.yml')
  if (create && !existsSync(path)) writeFileSync(path, entries.join('\n') + '\n', { flag: 'wx', mode: 0o644 })
  if (!existsSync(path) || !lstatSync(path).isFile()) throw new Error('Falta app-update.yml en Medical')
  const lines = readFileSync(path, 'utf8').trimEnd().split(/\r?\n/)
  if (lines.length !== entries.length || !entries.every(line => lines.includes(line))) {
    throw new Error('El canal de actualizaciones de Medical no coincide con la publicación oficial')
  }
}
