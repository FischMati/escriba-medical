import { app, ipcMain } from 'electron'
import { randomBytes } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { serveMcp } from '../main/mcp/socket'
import { isFake } from '../main/paths'
import type { Store } from '../main/store'
import { configureAntigravity } from './antigravityConfig'
import { protectedReading, protectedServer } from './protectedReading'

export function medicalMcp(store: Store, profile: string, active: () => boolean) {
  const win = process.platform === 'win32'
  const name = win ? 'escriba-medical-mcp.exe' : 'escriba-medical-mcp'
  const command = join(app.isPackaged ? process.resourcesPath : join(__dirname, '../../resources'), 'bin', name)
  const endpoint = join(profile, win ? 'medical-mcp.pipe' : 'medical-mcp.sock')
  const address = win ? '\\\\.\\pipe\\escriba-medical-' + randomBytes(16).toString('hex') : endpoint
  const config = (install?: boolean) => configureAntigravity(isFake() ? profile : app.getPath('home'), command, endpoint, install)
  let grant: { id: string; text: string } | null = null
  let server: ReturnType<typeof serveMcp> | null = null
  let stopped = false
  const ready = () => active() && !stopped
  function preview(id: string) {
    if (!ready() || typeof id !== 'string') return null
    const m = store.meeting(id)
    if (!m || m.trashedAt != null || m.state !== 'done' || m.transcriptionPending || m.transcriptionAgain) return null
    return protectedReading(store.segments(id))
  }
  const reader = protectedServer(() => {
    if (!grant || !ready() || !config() || grant.text !== preview(grant.id)) {
      grant = null
      return null
    }
    return grant.text
  })
  async function start() {
    if (!ready() || !existsSync(command)) throw new Error('Conector no disponible')
    if (!server) {
      server = serveMcp(address, reader, () => {})
      server.catch(() => { server = null })
    }
    await server
    if (win && ready()) writeFileSync(endpoint, address, { mode: 0o600 })
  }
  function revoke() {
    grant = null
    const pending = server
    server = null
    return pending?.then(s => s.close()).catch(() => {})
  }
  const stop = () => { stopped = true; void revoke() }
  app.once('will-quit', stop)
  // El estado se deriva de la entrada que instalamos. No hay una segunda
  // preferencia que deje un servidor habilitado tras quitarlo de Antigravity.
  try { if (ready() && config()) void start().catch(() => {}) } catch { /* Se explica en Conexiones. */ }

  ipcMain.handle('escriba:medical-mcp', async (_e, action: unknown, id?: string, reviewed?: string) => {
    if (!ready()) throw new Error('Desbloqueá la bóveda.')
    try {
      if (action === 'install') {
        await start()
        if (!ready()) throw new Error()
        config(true)
      } else if (action === 'remove') {
        grant = null
        config(false)
        await revoke()
      } else if (action === 'revoke') grant = null
      const installed = config()
      const text = id && installed ? preview(id) : null
      if (action === 'allow') {
        if (!installed || !id || !text || text !== reviewed) throw new Error()
        await start()
        if (!ready() || !config() || text !== preview(id)) throw new Error()
        grant = { id, text }
      }
      if (grant && (!installed || grant.text !== preview(grant.id))) grant = null
      return { installed, allowed: !!grant && grant.id === id, sharing: !!grant, text }
    } catch {
      if (action === 'install') await revoke()
      throw new Error(action === 'allow' ? 'Revisá la sesión de nuevo.' : 'No se pudo configurar Antigravity. Revisá el archivo mcp_config.json y el conector.')
    }
  })
  return stop
}
