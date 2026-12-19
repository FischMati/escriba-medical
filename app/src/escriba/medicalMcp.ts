import { app, ipcMain } from 'electron'
import { randomBytes } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { serveMcp } from '../main/mcp/socket'
import { isFake } from '../main/paths'
import type { Store } from '../main/store'
import { configureAntigravity } from './antigravityConfig'
import { editTools, listTurns, proposal, type Editor, type EditSnapshot } from './mcpEdits'
import { protectedDocument, protectedServer } from './protectedReading'
import { incomingTranscriptOpen, transcriptionBusy } from '../shared/transcription'
import type { McpProposal, McpReview } from './preload'
import { loadEscribaBridge } from './bridge'

export function medicalMcp(store: Store, profile: string, active: () => boolean, editor: Editor,
  display: (value: McpProposal | null) => void, isMain: (sender: Electron.WebContents) => boolean) {
  const win = process.platform === 'win32'
  const name = win ? 'escriba-medical-mcp.exe' : 'escriba-medical-mcp'
  const command = join(app.isPackaged ? process.resourcesPath : join(__dirname, '../../resources'), 'bin', name)
  const endpoint = join(profile, win ? 'medical-mcp.pipe' : 'medical-mcp.sock')
  const address = win ? '\\\\.\\pipe\\escriba-medical-' + randomBytes(16).toString('hex') : endpoint
  const config = (install?: boolean) => configureAntigravity(isFake() ? profile : app.getPath('home'), command, endpoint, install)
  type Grant = { id: string; text: string; review: McpReview; token: string; fingerprint: string }
  const token = () => randomBytes(16).toString('hex')
  let grant: Grant | null = null
  let pending: { token: string; source: Grant; plan: NonNullable<ReturnType<typeof proposal>> } | null = null
  function dismiss() {
    if (!pending) return
    pending = null
    display(null)
  }
  const fingerprint = (doc: EditSnapshot) => JSON.stringify([doc.title, doc.shared, doc.mine, doc.rows])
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
  function preview(id: string, review: McpReview | undefined): EditSnapshot | null {
    const meeting = available(id)
    if (!meeting || !review) return null
    // The voice editor works on the signed session. Do not share an older
    // snapshot if local transcription or sync advanced during confirmation.
    const session = loadEscribaBridge().vaultExportLegacySessions([id], true).find(s => s.id === id)
    if (!session || session.recording || (session.speakerRevision ?? 0) !== review.revision) return null
    const signed = session.segments.filter(s => !s.hidden && s.text.trim())
    const local = store.segments(id).filter(s => s.text.trim())
    if (local.length !== signed.length) return null
    // The signed sequence number changes after a correction, even when two tracks have equal timestamps.
    const key = (s: { startMs: number; endMs: number; text: string }) => JSON.stringify([s.startMs, s.endMs, s.text.trim()])
    const buckets = new Map<string, typeof signed>()
    for (const line of signed) {
      const k = key(line)
      if (!buckets.has(k)) buckets.set(k, [])
      buckets.get(k)!.push(line)
    }
    const rows: EditSnapshot['rows'] = []
    for (const line of local) {
      const source = buckets.get(key(line))?.shift()
      if (!source) return null
      rows.push({ ...source, text: line.text, localId: line.id })
    }
    const doc = protectedDocument(rows, review.otherNames, { title: meeting.title, summary: store.notes(id).enhanced })
    const shared = !!loadEscribaBridge().divisionInfo(id, true)?.participants.length
    return doc && { ...doc, rows, title: meeting.title, mine: session.isMine === true, shared }
  }
  function current() {
    if (!grant) return null
    try {
      const doc = ready() && config() && preview(grant.id, grant.review)
      if (doc && grant.text === doc.text && grant.fingerprint === fingerprint(doc)) return { ...grant, doc, source: grant }
    } catch { /* Revocar también ante un error de configuración o lectura. */ }
    grant = null
    dismiss()
    return null
  }
  const reader = protectedServer(() => current()?.text ?? null, {
    tools: editTools,
    call(name, args) {
      const access = current()
      if (!access || access.review.edit !== true) return null
      if (name === 'listar_turnos') return listTurns(access.doc, access.token, args, !!pending)
      if (pending || access.token !== args.revision) return null
      const plan = proposal(access.doc, name, args)
      if (!plan) return null
      pending = { token: token(), source: access.source, plan }
      try {
        display({ token: pending.token, title: access.doc.title, shared: access.doc.shared,
          kind: plan.kind, changes: plan.changes })
      } catch { pending = null; return null }
      return 'Propuesta pendiente en Escriba. Todavía no se guardó ni se sincronizó. Esperá la decisión del usuario y consultá listar_turnos.'
    },
  })
  ipcMain.handle('escriba:mcp:decision', (event, key: unknown, accept: unknown) => {
    if (!isMain(event.sender) || !pending || pending.token !== key) return false
    const { source, plan } = pending
    pending = null
    if (accept !== true) return true
    const access = current()
    if (!access || source !== access.source || !source.review.edit) return false
    const { id, review } = source
    grant = null
    try {
      const revision = plan.apply(editor, id, review.revision)
      // A rename must not uncover the participant's previous name in existing text.
      const updated = { ...review, revision, otherNames: [...new Set([...review.otherNames, ...access.doc.names])] }
      const doc = preview(id, updated)
      if (doc) grant = { id, text: doc.text, review: updated, token: token(), fingerprint: fingerprint(doc) }
      return true
    } catch { return false }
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
    revision++
    dismiss()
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
    if (!ready() || !isMain(_e.sender)) throw new Error('Desbloqueá la bóveda.')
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
      } else if (action === 'revoke') { grant = null; dismiss() }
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
        ? preview(id, review)?.text ?? null : previous && previous.id === id ? previous.text : null
      if (action === 'allow') {
        if (!installed || !id || !review || !text || text !== reviewed) throw new Error()
        await start()
        const doc = preview(id, review)
        if (request !== revision || !ready() || !config() || !doc || text !== doc.text) throw new Error()
        dismiss()
        grant = { id, text, review, token: token(), fingerprint: fingerprint(doc) }
      }
      return {
        installed, editable: grant?.review.edit === true, allowed: !!grant && grant.id === id, sharing: !!grant,
        text, review: action === 'preview' && text ? review : undefined, available: !!session, suggestions: [...suggestions],
      }
    } catch {
      if (action === 'install') await revoke()
      throw new Error(action === 'allow' ? 'Revisá la sesión de nuevo.' : 'No se pudo configurar Antigravity. Revisá el archivo mcp_config.json y el conector.')
    }
  })
  return stop
}
