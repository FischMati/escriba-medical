import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const LEGACY_APP_ID = 'com.fischmati.escriba'

/** Dónde pudo guardar sus datos cada sistema, de lo más probable a lo menos. */
function dataFolders(appData?: string): Array<string | undefined> {
  const { LOCALAPPDATA, APPDATA, XDG_DATA_HOME } = process.env
  if (process.platform === 'win32') return [LOCALAPPDATA, APPDATA || appData]
  if (process.platform === 'darwin') return [appData || join(homedir(), 'Library', 'Application Support')]
  return [XDG_DATA_HOME || join(homedir(), '.local', 'share'), appData]
}

/**
 * Resuelve la carpeta de datos de Escriba v0.1.x (`com.fischmati.escriba`).
 *
 * En Tauri v0.1.x (`state.rs::init_paths`), la bóveda y los modelos se guardaban explícitamente
 * en `app.path().app_local_data_dir()` → `%LOCALAPPDATA%\com.fischmati.escriba` en Windows
 * (Local, NO Roaming). En Windows se prioriza `%LOCALAPPDATA%` y se usa `%APPDATA%` (Roaming)
 * únicamente como fallback si el marcador buscado existiera allí.
 */
export function resolveLegacyEscribaDir({ appData, marker = 'vault.db' }: {
  /** Valor de `app.getPath('appData')` cuando corre dentro de Electron. */
  appData?: string
  /** Archivo o subcarpeta esperada dentro de `com.fischmati.escriba` (p. ej. `vault.db` o `models`). */
  marker?: string
} = {}): string | undefined {
  if (process.env.ESCRIBA_LEGACY_DIR) return process.env.ESCRIBA_LEGACY_DIR
  const dirs = dataFolders(appData).flatMap(base => base ? [join(base, LEGACY_APP_ID)] : [])
  return dirs.find(dir => existsSync(join(dir, marker))) ?? dirs[0]
}

/** Resuelve la carpeta `models/` de Escriba v0.1.x para reutilizar Qwen3-ASR 1.7B sin redescargar ~2.5 GB. */
export function resolveLegacyModelsDir(): string | undefined {
  if (process.env.ESCRIBA_MODELS_DIR) return process.env.ESCRIBA_MODELS_DIR
  const dir = resolveLegacyEscribaDir({ marker: 'models' })
  return dir ? join(dir, 'models') : undefined
}
