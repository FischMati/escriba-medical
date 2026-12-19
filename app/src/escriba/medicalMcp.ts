import { app, ipcMain } from 'electron'
import { randomBytes } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { serveMcp } from '../main/mcp/socket'
import { isFake } from '../main/paths'
import type { Store } from '../main/store'
import { configureAntigravity } from './antigravityConfig'
import { protectedReading, protectedServer } from './protectedReading'
import { incomingTranscriptOpen, transcriptionBusy } from '../shared/transcription'
import type { McpReview } from './preload'
import { loadEscribaBridge } from './bridge'

export function medicalMcp(store: Store, profile: string, active: () => boolean) {
  const win = process.platform === 'win32'
  const name = win ? 'escriba-medical-mcp.exe' : 'escriba-medical-mcp'
  const command = join(app.isPackaged ? process.resourcesPath : join(__dirname, '../../resources'), 'bin', name)
  const endpoint = join(profile, win ? 'medical-mcp.pipe' : 'medical-mcp.sock')
  const address = win ? '\\\\.\\pipe\\escriba-medical-' + randomBytes(16).toString('hex') : endpoint
  const config = (install?: boolean) => configureAntigravity(isFake() ? profile : app.getPath('home'), command, endpoint, install)
  let grant: { id: string; text: string; review: McpReview } | null = null
  let server: ReturnType<typeof serveMcp> | null = null
  let stopped = false
  let revision = 0
  const ready = () => active() && !stopped
  function available(id: string) {
    if (!ready() || typeof id !== 'string') return null
    const m = store.meeting(id)
    if (!m || m.trashedAt != null || m.state !== 'done' || m.transcriptionPending || m.transcriptionAgain ||
      incomingTranscriptOpen(m.source) || transcriptionBusy(m.transcriptionState)) return null
    return m
  }
  function preview(id: string, review: McpReview | undefined) {
    const meeting = available(id)
    if (!meeting || !review) return null
    // The voice editor works on the signed session. Do not share an older
    // snapshot if local transcription or sync advanced during confirmation.
    const session = loadEscribaBridge().vaultExportLegacySessions([id], true).find(s => s.id === id)
    if (!session || session.recording || (session.speakerRevision ?? 0) !== review.revision) return null
    const rows = session.segments.filter(s => !s.hidden && s.text.trim()).sort((a, b) => a.startMs - b.startMs)
    const local = store.segments(id).filter(s => s.text.trim())
    if (local.length !== rows.length) return null
    if (rows.some((s, i) => s.startMs !== local[i].startMs || s.endMs !== local[i].endMs ||
      s.text.trim() !== local[i].text.trim())) return null
    return protectedReading(rows.map((s, i) => ({ ...s, text: local[i].text })), review.otherNames, {
      title: meeting.title, summary: store.notes(id).enhanced,
    })
  }
  function current() {
    if (!grant) return null
    try {
      if (ready() && config() && grant.text === preview(grant.id, grant.review)) return grant
    } catch { /* Revocar también ante un error de configuración o lectura. */ }
    grant = null
    return null
  }
  const reader = protectedServer(() => current()?.text ?? null)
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
    revision++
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

  ipcMain.handle('escriba:medical-mcp', async (_e, action: unknown, id?: string, reviewed?: string, review?: McpReview) => {
    if (!ready()) throw new Error('Desbloqueá la bóveda.')
    try {
      const request = action === 'status' ? revision : ++revision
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
      const previous = current()
      const session = id && installed ? available(id) : null
      const suggestions = new Set<string>()
      if (session && id) {
        // Sharing a session or being invited to it doesn't prove someone spoke.
        // Suggest only this session's contacts. Never send this list to the MCP.
        const bridge = loadEscribaBridge()
        const self = bridge.vaultStatus(profile).displayName
        if (self) suggestions.add(self)
        for (const person of session.attendees ?? []) if (person.name) suggestions.add(person.name)
        try {
          for (const person of bridge.divisionInfo(id, true)?.participants ?? []) if (person.name) suggestions.add(person.name)
        } catch { /* A local recording may not have a shared session. */ }
      }
      const text = session && id && (action === 'preview' || action === 'allow')
        ? preview(id, review) : previous && previous.id === id ? previous.text : null
      if (action === 'allow') {
        if (!installed || !id || !review || !text || text !== reviewed) throw new Error()
        await start()
        if (request !== revision || !ready() || !config() || text !== preview(id, review)) throw new Error()
        grant = { id, text, review }
      }
      return {
        installed, allowed: !!grant && grant.id === id, sharing: !!grant,
        text, review: action === 'preview' && text ? review : undefined, available: !!session, suggestions: [...suggestions],
      }
    } catch {
      if (action === 'install') await revoke()
      throw new Error(action === 'allow' ? 'Revisá la sesión de nuevo.' : 'No se pudo configurar Antigravity. Revisá el archivo mcp_config.json y el conector.')
    }
  })
  return stop
}
