import { voiceLabel } from './voiceLabels'
import { incomingTranscriptOpen } from '../shared/transcription'
import { LONG_PAUSE_MS, splitTimeline } from './sessionTimeline'
import { LiveSharing } from './liveSharing'
import { SessionPlans } from './sessionPlans'
import { ipcMain } from 'electron'
import { speakerName } from '../main/speakerName'
import type { LegacyMeetingExport, LegacySegmentExport } from './bridge'
import type { Store } from '../main/store'
import { loadEscribaBridge, type EscribaNativeBridge, type SyncStatusDto } from './bridge'
import { importLegacySessionsIntoStore, localSegment } from './legacyMigration'

export type EscribaIpcDeps = {
  store: Store
  userDataDir: () => string
  meetingsDir: () => string
  isVaultActive: () => boolean
  onMeetingsChanged: (index?: boolean) => void
  onNotesChanged?: (id: string) => void
  summarize?: (id: string) => void
  isVisible?: () => boolean
  broadcast: (channel: string, payload: unknown) => void
  bridgeLoader?: () => EscribaNativeBridge
}

const DEFAULT_SYNC_STATUS: SyncStatusDto = {
  online: false,
  disabled: true,
  pending: 0,
  error: null,
  at: 0,
}

export type ReconcileOptions = {
  /** IDs de reuniones con eventos entrantes en este `syncTick` (evita tocar sesiones no afectadas). */
  affectedIds?: ReadonlySet<string>
  /** IDs de reuniones con evento explícito `meetingUpdated` (único caso que puede recortar una sesión propia). */
  ownSplitIds?: ReadonlySet<string>
  transcriptOnly?: boolean
  ownerTitles?: ReadonlyMap<string, string>
  plans?: SessionPlans
  /** Una sesión dividida cuyo resumen, que nadie editó, contaba lo de las dos. */
  summarize?: (id: string) => void
}

// La pista de audio pertenece al dispositivo que grabó. Una corrección de voz
// siempre apunta al fragmento firmado, nunca a su posición en la lista visible.
export function projectSpeakers(store: Store, m: LegacyMeetingExport): boolean {
  if (!m.segments.some(s => s.corrected)) return false
  const key = (s: { startMs: number; endMs: number; text: string; hidden?: boolean }) => JSON.stringify([s.startMs, s.endMs, s.text.trim(), !!s.hidden])
  const byKey = new Map<string, LegacySegmentExport[]>()
  for (const seg of m.segments) {
    const k = key(seg)
    if (!byKey.has(k)) byKey.set(k, [])
    byKey.get(k)!.push(seg)
  }
  const changes = []
  for (const seg of store.segments(m.id, { hidden: true })) {
    const original = byKey.get(key(seg))?.shift()
    if (original?.corrected && original.speaker && original.speaker !== seg.speaker) {
      changes.push({ id: seg.id, speaker: original.speaker })
    }
  }
  if (changes.length) store.setSegmentSpeakers(changes)
  return !!changes.length
}

/** Lines corrected before the store told them apart: the vault still hides them as they were heard. */
function markCorrections(store: Store, m: LegacyMeetingExport): void {
  const place = (s: LegacySegmentExport) => [s.track, s.startMs, s.endMs].join()
  const heard = new Map(m.segments.filter(s => s.hidden).map(s => [place(s), s.text]))
  const mark = store.db.prepare('UPDATE segments SET corrected = 1 WHERE meeting_id = ? AND track = ? AND start_ms = ? AND end_ms = ? AND text = ?')
  for (const s of m.segments) {
    if (!s.hidden && (heard.get(place(s)) ?? s.text) !== s.text) mark.run(m.id, s.track, s.startMs, s.endMs, s.text)
  }
}

const labels = (s: LegacySegmentExport): [number, string][] =>
  s.turns?.length ? s.turns : [[0, voiceLabel(s.speaker)]]

export function voiceGroups(m: LegacyMeetingExport) {
  const counts = new Map<string, number>()
  for (const s of m.segments) {
    if (!s.hidden) for (const [, name] of labels(s)) counts.set(name, (counts.get(name) || 0) + 1)
  }
  return [...counts].map(([label, count]) => ({ label, count }))
}

export function voiceChanges(m: LegacyMeetingExport, names: Record<string, string>) {
  const changes: Record<number, [number, string][]> = {}
  for (const s of m.segments) {
    if (s.hidden) continue
    const turns = labels(s)
    if (turns.some(([, label]) => Object.hasOwn(names, label))) {
      changes[s.seq] = turns.map(([at, label]) => {
        if (!Object.hasOwn(names, label)) return [at, label]
        const name = speakerName(names[label])
        if (!name || name === 'me') throw new Error('Revisá el nombre de la voz.')
        return [at, name]
      })
    }
  }
  return changes
}

/**
 * Reconcilia `vault.db` hacia `yogurt.db` cifrado sin alterar su schema ni pisar notas editadas:
 * 1) Importa sesiones compartidas nuevas o hijas creadas por una división remota.
 * 2) Para sesiones propias (`isMine === true`): nunca pisa segmentos locales ni ecos ocultos
 *    ante eventos ajenos o reanudaciones en curso; solo recorta segmentos posteriores al corte
 *    cuando `syncTick` emitió un `meetingUpdated` explícito para esa sesión y el conteo visible
 *    en `vault.db` efectivamente se redujo.
 * 3) Para sesiones remotas (`!isMine`): propaga título, segmentos nuevos, recortes por división
 *    remota y resúmenes compartidos (respetando ediciones locales).
 */
export async function reconcileVaultIntoStore(
  store: Store,
  meetingsDir: string,
  bridge: Pick<EscribaNativeBridge, 'vaultExportLegacySessions' | 'vaultExportLegacyAudioEnc'> = loadEscribaBridge(),
  opts?: ReconcileOptions,
): Promise<boolean> {
  const sessions = bridge.vaultExportLegacySessions(opts?.affectedIds && [...opts.affectedIds], !!opts?.transcriptOnly)
  // A split event identifies the parent only. Fetch its new children without
  // decrypting the rest of the library on each line of a live session.
  const byId = new Map(sessions.map(m => [m.id, m]))
  const missing = new Set<string>()
  for (const m of sessions) {
    if (!opts?.ownSplitIds?.has(m.id)) continue
    for (const cut of m.cuts ?? []) if (!byId.has(cut.child)) missing.add(cut.child)
  }
  if (missing.size) {
    for (const child of bridge.vaultExportLegacySessions([...missing])) byId.set(child.id, child)
  }
  const imported = await importLegacySessionsIntoStore(store, meetingsDir, bridge, undefined, [...byId.values()])
  let updated = imported.importedMeetings > 0 || imported.importedAudio > 0

  for (const m of byId.values()) {
    const existing = store.meeting(m.id)
    if (!existing || existing.state === 'recording') continue
    if (opts?.affectedIds && !opts.affectedIds.has(m.id)) continue

    if (m.isMine) {
      if (projectSpeakers(store, m)) updated = true
      if (store.correctionsUnmarked && !opts?.affectedIds) markCorrections(store, m)
      if (opts?.ownerTitles?.has(m.id) && (existing.titleSource !== 'user' || opts.ownerTitles.get(m.id) === existing.title) && m.title !== existing.title) {
        store.updateMeeting(m.id, { title: m.title, titleSource: 'user' })
        updated = true
      }
      // Remove only rows demonstrably moved to an imported child. A recording
      // can have unsent lines, earlier hidden echoes and out-of-order tracks.
      if (!m.cuts?.length || (opts?.affectedIds && !opts.ownSplitIds?.has(m.id))) continue
      opts?.plans?.keepCuts(m.id, m.cuts)
      const moved = new Map<string, number>()
      const identity = (start: number, end: number, text: string, hidden = false) => JSON.stringify([start, end, text.trim(), !!hidden])
      const count = (key: string) => moved.set(key, (moved.get(key) ?? 0) + 1)
      for (const cut of m.cuts) {
        const child = byId.get(cut.child)
        if (!child || !store.meeting(child.id)) continue
        for (const s of child.segments) {
          if (s.seq >= cut.first && s.seq <= cut.last) count(identity(s.startMs + cut.offset, s.endMs + cut.offset, s.text, s.hidden))
        }
      }
      const kept = new Map<string, number>()
      for (const s of m.segments) {
        const key = identity(s.startMs, s.endMs, s.text, s.hidden)
        kept.set(key, (kept.get(key) ?? 0) + 1)
      }
      const idsToDelete: number[] = []
      for (const s of store.segments(m.id, { hidden: true })) {
        const key = identity(s.startMs, s.endMs, s.text, s.hidden)
        if (kept.get(key)) {
          kept.set(key, kept.get(key)! - 1)
        } else if (moved.get(key)) {
          idsToDelete.push(s.id)
          moved.set(key, moved.get(key)! - 1)
        }
      }
      if (idsToDelete.length) {
        const { child } = m.cuts.at(-1)!
        const { enhanced, edited } = store.notes(m.id)
        // Each session tells its own part. Stopped, as after a recording: a summary the app closes on is written at launch.
        const owed = !edited && !existing.summaryManual && (existing.state === 'stopped' || enhanced?.trim()) ? [m.id, child] : []
        store.writeAtomically(() => {
          store.deleteSegments(idsToDelete)
          if (m.endedAt != null) store.updateMeeting(m.id, { endedAt: m.endedAt })
          // Not its people: they could be someone else's.
          store.updateMeeting(child, { app: existing.app, language: existing.language, summaryManual: existing.summaryManual })
          for (const id of owed) store.updateMeeting(id, { state: 'stopped' })
        })
        for (const id of owed) opts?.summarize?.(id)
        updated = true
      }
      continue
    }

    // Receiving text never starts a microphone, a local recorder or a summary job.
    const source = opts?.plans?.incomingSource(m.id, !!m.recording, !!opts.affectedIds?.has(m.id)) ??
      (m.recording ? 'escriba-live' : 'escriba-vault')
    const endedAt = m.recording ? null : m.endedAt ?? m.startedAt
    if (existing.source !== source || existing.endedAt !== endedAt) {
      store.updateMeeting(m.id, { source, endedAt })
      updated = true
    }
    const sharedTitle = opts?.plans?.reconcile(m.id, m.title) ?? m.title
    if (sharedTitle && sharedTitle !== existing.title) {
      store.updateMeeting(m.id, { title: sharedTitle })
      updated = true
    }

    const currentSegs = store.segments(m.id, { hidden: true })
    const ordered = [...m.segments].sort((a, b) => a.startMs - b.startMs || a.seq - b.seq)
    const prefixMatches = currentSegs.length <= ordered.length && currentSegs.every((a, i) => {
      const b = ordered[i]
      return a.text === b.text && a.startMs === b.startMs && a.endMs === b.endMs &&
        a.track === b.track && (a.speaker ?? null) === (b.speaker ?? null) && !!a.hidden === !!b.hidden
    })
    if (!prefixMatches || currentSegs.length < ordered.length) {
      store.writeAtomically(() => {
        if (!prefixMatches) store.deleteSegments(currentSegs.map(s => s.id))
        const added = prefixMatches ? ordered.slice(currentSegs.length) : ordered
        if (added.length) store.addSegments(added.map(s => localSegment(m.id, s)))
      })
      updated = true
    }

    if (m.summary && m.summary.trim()) {
      const localNotes = store.notes(m.id)
      const canApplySummary = !localNotes.enhanced || (!localNotes.edited && localNotes.enhanced !== m.summary)
      if (canApplySummary && localNotes.enhanced !== m.summary) {
        store.setNotes(m.id, { enhanced: m.summary, edited: false })
        updated = true
      }
    }
  }

  return updated
}

/**
 * Registra todos los canales IPC de Fase 3/4 de Escriba (licencias, plantillas, contactos,
 * invitaciones, sync E2EE y división de sesiones) sin alterar el schema de `yogurt.db`.
 */
export function registerEscribaIpc(deps: EscribaIpcDeps): {
  applyAssignments: (id: string, revision: number, changes: Record<number, [number, string][]>) => number
  correctText: (id: string, revision: number, row: LegacySegmentExport & { localId: number }, text: string, offsets: number[]) => number
  proposeTitle: (id: string, title: string) => void
  stop: () => void
  syncNow: () => Promise<SyncStatusDto>
  syncMeetingUpdate: (meetingId: string, debounceMs?: number) => void
  drainBeforeClose: () => Promise<void>
  resumed: (id: string, previousEnd: number | null, startMs: number) => void
  transcriptSaved: (id: string) => void
  transcriptSettled: (id: string, partial?: boolean) => void
} {
  const getBridge = deps.bridgeLoader ?? loadEscribaBridge

  const plans = new SessionPlans(deps.store, getBridge)
  const live = new LiveSharing(deps.store, getBridge, plans)
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let batch: ReturnType<typeof setTimeout> | undefined
  let retryProjection: Array<{ kind: string; [k: string]: unknown }> = []
  let lastSyncStatus: SyncStatusDto = { ...DEFAULT_SYNC_STATUS }
  let ticking: Promise<SyncStatusDto> | null = null
  let queued = false
  const pendingUpdates = new Map<string, ReturnType<typeof setTimeout>>()

  const serializeSegments = (meetingId: string): string => {
    const segs = deps.store.segments(meetingId).map((s) => ({
      startMs: s.startMs,
      endMs: s.endMs,
      speaker: s.speaker || (s.track === 'me' ? 'me' : null),
      text: s.text,
    }))
    return JSON.stringify(segs)
  }

  const mirrorMeetingFromStore = (meetingId: string, shareWithIds: string[] = []): void => {
    const m = deps.store.meeting(meetingId)
    if (!m) throw new Error('Sesión no encontrada')
    const notes = deps.store.notes(meetingId)
    getBridge().syncMirrorAndShare(
      m.id,
      m.title || 'Sesión',
      m.language || 'es',
      m.startedAt,
      m.endedAt,
      serializeSegments(meetingId),
      shareWithIds,
      notes.enhanced?.trim() ? notes.enhanced : null,
      notes.edited,
    )
  }

  const projectIncomingVaultUpdates = async (events: Array<{ kind: string; [k: string]: unknown }>): Promise<void> => {
    if (!deps.isVaultActive()) return
    const affectedIds = new Set<string>()
    const ownerTitles = new Map<string, string>()
    const ownSplitIds = new Set<string>()
    for (const ev of events) {
      if (typeof ev.meetingId === 'string') {
        affectedIds.add(ev.meetingId)
        if (ev.kind === 'titleUpdated' && typeof ev.previous === 'string' && !ownerTitles.has(ev.meetingId)) {
          ownerTitles.set(ev.meetingId, ev.previous)
          queued = true
        }
        if (ev.kind === 'meetingUpdated') ownSplitIds.add(ev.meetingId)
      }
    }
    if (!affectedIds.size) return
    const transcriptOnly = events.every(ev => ev.kind === 'segments') &&
      [...affectedIds].every(id => deps.store.meeting(id)?.source === 'escriba-live')
    const updated = await reconcileVaultIntoStore(deps.store, deps.meetingsDir(), getBridge(), {
      affectedIds, ownSplitIds, ownerTitles, plans, transcriptOnly, summarize: deps.summarize,
    })
    if (updated && !stopped && deps.isVaultActive()) {
      // Index completed sessions. Indexing every live fragment needlessly wakes the model.
      deps.onMeetingsChanged([...affectedIds].some(id => deps.store.meeting(id)?.source !== 'escriba-live'))
      for (const id of affectedIds) {
        deps.broadcast('transcript:replaced', id)
        if (events.some(e => e.meetingId === id && e.kind === 'summaryShared')) deps.onNotesChanged?.(id)
      }
    }
  }

  const tick = async (): Promise<SyncStatusDto> => {
    if (stopped || !deps.isVaultActive()) return lastSyncStatus
    try {
      let localError: string | null = null
      try {
        if (plans.expireIncoming()) deps.onMeetingsChanged(false)
      } catch { localError = 'No se pudo actualizar el estado de recepción.' }
      try {
        const { closed, failed } = live.flush()
        if (failed) localError = 'Faltan frases por enviar. Escriba va a reintentar.'
        for (const id of closed) {
          flushMeetingUpdate(id, true)
          deps.broadcast('escriba:division:changed', id)
        }
        if (closed.length) deps.onMeetingsChanged()
      } catch { localError = 'No se pudo preparar la transcripción. Escriba va a reintentar.' }
      try {
        if (plans.flush(mirrorMeetingFromStore)) deps.onMeetingsChanged()
      } catch { localError ??= 'Hay una sesión pendiente. Revisá el contacto y volvé a sincronizar.' }
      const res = await getBridge().syncTick()
      if (stopped || !deps.isVaultActive()) return lastSyncStatus
      if (localError) res.status.error ??= localError
      lastSyncStatus = res.status
      // Network ACKs refer to durable vault writes. If the SQL projection fails,
      // retry it even when the relay has no new messages. Unlock also reconciles.
      retryProjection.push(...res.events)
      if (retryProjection.length) {
        await projectIncomingVaultUpdates(retryProjection)
        if (stopped || !deps.isVaultActive()) return lastSyncStatus
        const events = retryProjection
        retryProjection = []
        deps.broadcast('escriba:sync:changed', events)
        if (events.some(ev => ev.kind === 'paired' || ev.kind === 'meetingUpdated')) queued = true
      }
    } catch (err) {
      if (stopped || !deps.isVaultActive()) return lastSyncStatus
      lastSyncStatus = {
        online: false, disabled: false, pending: lastSyncStatus.pending,
        error: err instanceof Error ? err.message : String(err), at: Date.now(),
      }
    }
    deps.broadcast('escriba:sync:status', lastSyncStatus)
    return lastSyncStatus
  }

  // Keep the active reader current, including discovery of a new session. With
  // no contacts or with disabled sync, keep the original cadence.
  const schedule = () => {
    if (stopped || !deps.isVaultActive()) return
    let delay = 30_000
    try {
      if (!lastSyncStatus.disabled) {
        const receiving = deps.store.db.prepare("SELECT 1 FROM meetings WHERE source='escriba-live' AND trashed_at IS NULL LIMIT 1").get()
        if (receiving || live.active) delay = 2_000
        else if (getBridge().contactsList().length || getBridge().invitesList().length) delay = deps.isVisible?.() ? 4_000 : 8_000
        if (lastSyncStatus.error) delay = Math.max(delay, 8_000)
      }
    } catch { /* The vault might be locking. */ }
    clearTimeout(timer)
    timer = setTimeout(() => { void syncNow() }, delay)
    timer.unref?.()
  }

  // Si una edición llega durante un envío, el segundo ciclo toma la nueva
  // bandeja de salida. «Sincronizar ahora» espera también ese ciclo.
  const syncNow = (): Promise<SyncStatusDto> => {
    if (stopped || !deps.isVaultActive()) return Promise.resolve(lastSyncStatus)
    clearTimeout(timer)
    if (ticking) {
      queued = true
      return ticking
    }
    const drain = async () => {
      do {
        queued = false
        await tick()
      } while (queued && !stopped && deps.isVaultActive())
      return lastSyncStatus
    }
    ticking = drain().finally(() => { ticking = null; schedule() })
    return ticking
  }

  const flushMeetingUpdate = (meetingId: string, inTick = false): void => {
    if (!deps.isVaultActive()) return
    const m = deps.store.meeting(meetingId)
    if (!m || m.trashedAt != null || m.state === 'recording' || m.source === 'escriba-live' || live.has(meetingId)) return
    try {
      if (plans.finish(meetingId, mirrorMeetingFromStore)) {
        deps.onMeetingsChanged()
        void syncNow()
        return
      }
      if (plans.pending(meetingId)) {
        void syncNow()
        return
      }
      const notes = deps.store.notes(meetingId)
      const changed = getBridge().syncUpdateSharedMeeting(
        m.id,
        m.title || 'Sesión',
        serializeSegments(meetingId),
        notes.enhanced?.trim() ? notes.enhanced : null,
        notes.edited,
        m.endedAt,
        m.transcriptionState === 'done' && !m.transcriptionPending && !m.transcriptionAgain,
      )
      if (changed && !inTick) void syncNow()
    } catch (err) {
      console.warn('escriba syncMeetingUpdate failed', meetingId, err)
    }
  }

  const syncMeetingUpdate = (meetingId: string, debounceMs = 0): void => {
    if (!deps.isVaultActive()) return
    const existing = pendingUpdates.get(meetingId)
    if (existing) clearTimeout(existing)
    if (debounceMs <= 0) {
      pendingUpdates.delete(meetingId)
      flushMeetingUpdate(meetingId)
      return
    }
    const handle = setTimeout(() => {
      pendingUpdates.delete(meetingId)
      flushMeetingUpdate(meetingId)
    }, debounceMs)
    handle.unref?.()
    pendingUpdates.set(meetingId, handle)
  }

  // ---------- Licencias offline Ed25519 ----------
  ipcMain.handle('escriba:license:status', () => getBridge().licenseStatus(deps.userDataDir()))
  ipcMain.handle('escriba:license:activate', (_e, args: { key: string }) =>
    getBridge().licenseActivate(deps.userDataDir(), String(args?.key ?? '')),
  )
  ipcMain.handle('escriba:license:remove', () => getBridge().licenseRemove(deps.userDataDir()))

  // ---------- Sync E2EE ----------
  ipcMain.handle('escriba:sync:status', () => lastSyncStatus)
  ipcMain.handle('escriba:sync:now', () => syncNow())
  ipcMain.handle('escriba:sync:settings', () => {
    if (!deps.isVaultActive()) return { syncEnabled: false, relayUrl: 'https://escriba-relay.escriba-relay-cf.workers.dev' }
    return getBridge().syncGetSettings()
  })
  ipcMain.handle('escriba:sync:set-settings', (_e, args: { syncEnabled?: boolean; relayUrl?: string }) => {
    if (!deps.isVaultActive()) throw new Error('La bóveda está bloqueada')
    const st = getBridge().syncSaveSettings(args?.syncEnabled ?? null, args?.relayUrl ?? null)
    void syncNow()
    return st
  })

  ipcMain.handle('escriba:vault:rename-profile', (_e, args: { expected: string; name: string }) => {
    if (!deps.isVaultActive()) throw new Error('La bóveda está bloqueada.')
    if (typeof args?.expected !== 'string' || typeof args.name !== 'string' || !args.name.trim()) {
      throw new Error('Ingresá un nombre para tus contactos.')
    }
    const saved = getBridge().vaultRenameProfile(args.expected, args.name.trim())
    if (saved !== args.expected) void syncNow()
    return saved
  })

  // ---------- Contactos e invitaciones ----------
  ipcMain.handle('escriba:contacts:list', () => (deps.isVaultActive() ? getBridge().contactsList() : []))
  ipcMain.handle('escriba:invites:list', () => (deps.isVaultActive() ? getBridge().invitesList() : []))
  ipcMain.handle('escriba:invites:create', async (_e, args: { label?: string | null }) => {
    if (!deps.isVaultActive()) throw new Error('La bóveda está bloqueada')
    return getBridge().inviteCreate(args?.label ?? null)
  })
  ipcMain.handle('escriba:invites:code', (_e, args: { inviteId: string }) => {
    if (!deps.isVaultActive()) throw new Error('La bóveda está bloqueada')
    return getBridge().inviteCode(String(args?.inviteId ?? ''))
  })
  ipcMain.handle('escriba:invites:cancel', async (_e, args: { inviteId: string }) => {
    if (!deps.isVaultActive()) throw new Error('La bóveda está bloqueada')
    return getBridge().inviteCancel(String(args?.inviteId ?? ''))
  })
  ipcMain.handle('escriba:invites:join', async (_e, args: { code: string }) => {
    if (!deps.isVaultActive()) throw new Error('La bóveda está bloqueada')
    const contact = await getBridge().inviteJoin(String(args?.code ?? ''))
    void syncNow()
    return contact
  })
  ipcMain.handle('escriba:contacts:verify', (_e, args: { id: string; verified: boolean }) => {
    if (!deps.isVaultActive()) throw new Error('La bóveda está bloqueada')
    return !!getBridge().contactVerify(String(args?.id ?? ''), args?.verified === true)
  })
  ipcMain.handle('escriba:contacts:delete', (_e, args: { id: string }) => {
    if (!deps.isVaultActive()) throw new Error('La bóveda está bloqueada')
    const id = String(args?.id ?? '')
    const result = getBridge().contactDelete(id)
    plans.forget(id)
    return result
  })
  ipcMain.handle('escriba:session:incoming', () => {
    if (!deps.isVaultActive()) return []
    return deps.store.db.prepare(
      "SELECT id FROM meetings WHERE source='escriba-live' AND trashed_at IS NULL ORDER BY started_at DESC",
    ).all().map(row => String(row.id))
  })
  ipcMain.handle('escriba:session:live', (_e, { id, recipients }) => {
    if (!deps.isVaultActive() || typeof id !== 'string' || !Array.isArray(recipients)) {
      throw new Error('No se pudo compartir esta sesión.')
    }
    live.start(id, recipients)
    deps.onMeetingsChanged(false)
    deps.broadcast('escriba:sync:changed', [{ kind: 'liveStarted', meetingId: id }])
    void syncNow()
  })
  ipcMain.handle('escriba:session:plan', (_e, { id, contact }) => {
    if (!deps.isVaultActive() || typeof id !== 'string' || (contact !== null && typeof contact !== 'string')) {
      throw new Error('No se pudo guardar el contacto.')
    }
    plans.plan(id, contact)
    deps.onMeetingsChanged()
  })
  const editableSession = (id: string) => {
    if (!deps.isVaultActive()) throw new Error('La bóveda está bloqueada.')
    const local = deps.store.meeting(id)
    if (!local || local.trashedAt != null) throw new Error('No se encontró la sesión.')
    if (local.state === 'recording' || incomingTranscriptOpen(local.source) || local.state === 'prepared' || live.has(id)) {
      throw new Error('Esperá a que termine la grabación.')
    }
    if (local.transcriptionPending || local.transcriptionAgain) {
      throw new Error('Esperá a que termine la transcripción.')
    }
    return local
  }

  // A private session and a resumed one may respectively have no signed copy
  // or an older one. Refresh it only for explicit edits, never on page load.
  const prepareEdits = (id: string) => {
    const local = editableSession(id)
    const bridge = getBridge()
    const previous = bridge.divisionInfo(id, true)
    if (previous?.recording) throw new Error('Esperá a que termine la grabación.')
    if (previous?.mine !== false) {
      if (!previous && local.source === 'escriba-vault') throw new Error('No se encontró la sesión en la bóveda.')
      mirrorMeetingFromStore(id)
    }
    return bridge
  }
  ipcMain.handle('escriba:session:review', (_e, id: string) => {
    const m = prepareEdits(id).vaultExportLegacySessions([id], true).find(x => x.id === id)
    if (!m) return null
    const estimates = plans.estimates(id)
    const rows = m.segments.filter(s => !s.hidden && !s.turns?.length).map(s => ({
      seq: s.seq, text: s.text, startMs: s.startMs, label: labels(s)[0][1],
      estimated: estimates.has(s.seq) && estimates.get(s.seq) === s.speaker,
    }))
    return { revision: m.speakerRevision ?? 0, voices: voiceGroups(m), rows, shared: !!getBridge().divisionInfo(id, true)?.participants.length }
  })
  const applyAssignments = (id: string, revision: number, changes: Record<number, [number, string][]>) => {
    editableSession(id)
    const bridge = getBridge()
    const keys = Object.keys(changes)
    if (!keys.length) return revision
    bridge.syncEditSpeakers(id, revision, JSON.stringify(changes))
    const next = bridge.vaultExportLegacySessions([id], true).find(x => x.id === id)
    if (!next) throw new Error('Volvé a abrir la sesión para revisar las voces.')
    deps.store.writeAtomically(() => {
      for (const seq of keys) plans.reviewed(id, Number(seq))
      projectSpeakers(deps.store, next)
    })
    deps.broadcast('transcript:speakers', id)
    deps.onMeetingsChanged()
    void syncNow()
    return next.speakerRevision ?? 0
  }
  const correctText = (id: string, revision: number, row: LegacySegmentExport & { localId: number }, text: string, offsets: number[]) => {
    editableSession(id)
    deps.store.writeAtomically(() => {
      const result = deps.store.db.prepare(
        'UPDATE segments SET text = ?, corrected = 1 WHERE meeting_id = ? AND id = ? AND hidden = 0 AND text = ? AND start_ms = ? AND end_ms = ?',
      ).run(text, id, row.localId, row.text, row.startMs, row.endMs)
      if (Number(result.changes) !== 1) throw new Error('La transcripción cambió.')
      getBridge().syncCorrectTranscript(id, revision, row.seq, row.text.trim(), text.trim(), offsets)
    })
    deps.broadcast('transcript:replaced', id)
    deps.broadcast('escriba:division:changed', id)
    deps.onMeetingsChanged()
    void syncNow()
    return revision + 1
  }
  ipcMain.handle('escriba:session:turns', (_e, { id, revision, edits }) => {
    if (!deps.isVaultActive()) throw new Error('La bóveda está bloqueada.')
    const local = deps.store.meeting(id)
    const bridge = getBridge()
    const m = bridge.vaultExportLegacySessions([id], true).find(x => x.id === id)
    if (!m || m.recording || !local || local.trashedAt != null || local.state === 'recording' || m.speakerRevision !== revision) {
      throw new Error('Las voces cambiaron. Volvé a abrir la sesión.')
    }
    const changes: Record<number, [number, string][]> = {}
    for (const [key, raw] of Object.entries(edits)) {
      const s = m.segments.find(x => String(x.seq) === key)
      const name = typeof raw === 'string' ? speakerName(raw) : ''
      if (!name || name === 'me' || !s || s.hidden || s.turns?.length) throw new Error('Revisá el fragmento y el nombre.')
      changes[s.seq] = [[0, name]]
    }
    applyAssignments(id, revision, changes)
  })
  ipcMain.handle('escriba:session:details', (_e, id: string) => {
    if (!deps.isVaultActive() || typeof id !== 'string') return null
    const local = deps.store.meeting(id)
    if (!local || local.trashedAt != null) return null
    const bridge = getBridge()
    const info = bridge.divisionInfo(id, true)
    const m = info && !info.recording && local.state !== 'recording' ? bridge.vaultExportLegacySessions([id], true).find(x => x.id === id) : null
    return {
      planned: plans.planned(id),
      live: local.source !== 'escriba-idle' && !!info?.recording && !!info.participants.length,
      inactive: local.source === 'escriba-idle',
      partial: !!m?.partial,
      deferred: !!local.transcriptionDeferred,
      textCorrected: deps.store.hasCorrections(id),
      hasTranscript: !!m?.segments.length || (!info && !!deps.store.segments(id, { last: 1 }).length),
      titlePending: !!plans.pending(id),
      mine: info?.mine ?? true,
      contacts: info?.participants.map(c => c.id) ?? [],
      revision: m?.speakerRevision ?? 0,
      voices: m && local.state !== 'recording' ? voiceGroups(m) : [],
    }
  })
  ipcMain.handle('escriba:session:voices', (_e, { id, revision, names }) => {
    editableSession(id)
    const bridge = getBridge()
    const m = bridge.vaultExportLegacySessions([id], true).find(x => x.id === id)
    if (!m || m.recording || (m.speakerRevision ?? 0) !== revision) {
      throw new Error('La sesión cambió. Volvé a abrirla para revisar las voces.')
    }
    const changes = voiceChanges(m, names)
    return applyAssignments(id, revision, changes)
  })
  ipcMain.handle('escriba:meetings:share', (_e, args: { meetingId: string; contactIds: string[] }) => {
    if (!deps.isVaultActive()) throw new Error('La bóveda está bloqueada')
    const ids = Array.isArray(args?.contactIds) ? args.contactIds.map(String) : []
    const id = String(args?.meetingId ?? '')
    const local = deps.store.meeting(id)
    if (!local || local.trashedAt != null || local.state === 'recording' || incomingTranscriptOpen(local.source) || !ids.length || live.has(id) || getBridge().divisionInfo(id, true)?.mine === false) {
      throw new Error('Solo quien grabó puede compartir la sesión cuando esté lista.')
    }
    editableSession(id)
    mirrorMeetingFromStore(id, ids)
    void syncNow()
    return true
  })

  // ---------- División de sesiones (estado en crates/core, proyección a yogurt.db sin cambiar schema) ----------
  const timeline = (id: string) => {
    const info = getBridge().divisionInfo(id)
    if (!info) return null
    return { ...info, segments: splitTimeline(info.segments, info.resumes, info.dismissed, info.thresholdMs, info.hiddenEchoes) }
  }

  ipcMain.handle('escriba:division:pauses', (_e, { meetingId: id }) => {
    if (!deps.isVaultActive() || typeof id !== 'string') return []
    const local = deps.store.meeting(id)
    if (!local || local.trashedAt != null || incomingTranscriptOpen(local.source) || local.state === 'recording' ||
        local.transcriptionPending || local.transcriptionAgain || live.has(id)) return []
    // A private session has no signed copy until edited or shared. Reading
    // the timeline alone must not create one or queue a message.
    const info = timeline(id)
    if (info?.recording) return []
    const rows = info?.segments ?? splitTimeline(
      deps.store.segments(id).map((s, seq) => ({ ...s, seq })), {}, [], LONG_PAUSE_MS,
    )
    return rows.flatMap(({ boundary, startMs, pauseMs }) =>
      boundary == null || !pauseMs ? [] : [{ seq: boundary, startMs, pauseMs }])
  })
  ipcMain.handle('escriba:division:info', (_e, args: { meetingId: string }) => {
    if (!deps.isVaultActive()) return null
    const id = String(args?.meetingId ?? '')
    prepareEdits(id)
    const info = timeline(id), { enhanced, edited } = deps.store.notes(id)
    return info && { ...info, summaryStays: !!enhanced?.trim() && (edited || !!deps.store.meeting(id)?.summaryManual) }
  })
  ipcMain.handle('escriba:division:split', async (_e, args: { meetingId: string; seq: number }) => {
    const id = String(args?.meetingId ?? '')
    const seq = args?.seq
    if (!Number.isSafeInteger(seq) || seq < 0) throw new Error('Elegí dónde empieza la segunda sesión.')
    editableSession(id)
    const bridge = getBridge()
    const current = bridge.vaultExportLegacySessions([id], true).find(m => m.id === id)
    if (current?.isMine === false || current?.recording) throw new Error('Solo quien grabó puede dividir esta sesión.')
    // Rust commits the split first. On retry, never re-sign rows which already
    // belong to the child, even if the previous SQL projection was interrupted.
    const previous = current?.cuts?.find(cut => cut.first === seq)
    if (!previous) {
      prepareEdits(id)
      if (!timeline(id)?.segments.some(row => row.boundary === seq)) throw new Error('Elegí otro punto de corte. Las voces se superponen.')
    }
    const childId = previous?.child ?? bridge.divisionSplit(id, seq).childId
    await reconcileVaultIntoStore(deps.store, deps.meetingsDir(), bridge, {
      affectedIds: new Set([id, childId]), ownSplitIds: new Set([id]), plans, summarize: deps.summarize,
    })
    if (!deps.store.meeting(childId)) throw new Error('No se encontró la segunda sesión en la bóveda.')
    deps.broadcast('transcript:replaced', id)
    deps.onMeetingsChanged()
    void syncNow()
    return childId
  })
  ipcMain.handle('escriba:division:request', (_e, args: { meetingId: string; seq: number }) => {
    const id = String(args?.meetingId ?? '')
    editableSession(id)
    if (!timeline(id)?.segments.some(row => row.boundary === args?.seq && row.boundary != null)) throw new Error('Revisá el punto de corte.')
    const ok = getBridge().divisionRequestSplit(id, args.seq)
    void syncNow()
    return ok
  })
  ipcMain.handle('escriba:division:dismiss', (_e, args: { meetingId: string; seq: number }) => {
    if (!deps.isVaultActive()) throw new Error('La bóveda está bloqueada')
    const id = String(args?.meetingId ?? '')
    const bridge = prepareEdits(id)
    if (!timeline(id)?.segments.some(row => row.boundary === args?.seq && row.pauseMs)) throw new Error('Esta pausa ya no está disponible.')
    return bridge.divisionDismissSplit(id, args.seq)
  })

  if (deps.isVaultActive()) void syncNow()

  return {
    applyAssignments, correctText,
    proposeTitle: (id, title) => {
      if (deps.isVaultActive()) plans.propose(id, title)
    },
    stop: () => {
      stopped = true
      clearTimeout(timer)
      clearTimeout(batch)
      for (const h of pendingUpdates.values()) clearTimeout(h)
      pendingUpdates.clear()
    },
    async drainBeforeClose() {
      if (stopped || !deps.isVaultActive()) return
      // Do not depend on the network to persist the last line and stop event.
      // A locked or offline profile will resume its encrypted outbox on unlock.
      const { closed } = live.flush()
      for (const id of closed) flushMeetingUpdate(id, true)
      if (!closed.length && !ticking && !lastSyncStatus.pending) return
      let wait: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([syncNow(), new Promise<void>(resolve => { wait = setTimeout(resolve, 1250) })])
      } finally { clearTimeout(wait) }
    },
    resumed(id, previousEnd, startMs) {
      const at = Date.now()
      if (!deps.isVaultActive()) return
      getBridge().syncLocalCapture(id, true)
      getBridge().divisionResumed(id, previousEnd, startMs)
      if (!previousEnd || at - previousEnd < LONG_PAUSE_MS) return
      const m = deps.store.meeting(id)
      if (!m || m.state !== 'recording') return
      // The media clock continues directly after the prior audio. Retain the
      // real pause without announcing a recording or changing its audience.
      getBridge().syncRememberPause(id, m.title, m.language || 'es', m.startedAt, previousEnd, at, startMs, serializeSegments(id))
    },
    transcriptSaved(id) {
      if (stopped || !live.saved(id) || batch) return
      // The first committed line starts the timer. Subsequent lines do not
      // postpone it, even if the person keeps talking without pauses.
      batch = setTimeout(() => { batch = undefined; void syncNow() }, 180)
      batch.unref?.()
    },
    transcriptSettled(id, partial = false) {
      if (stopped || !deps.isVaultActive()) return
      if (deps.store.meeting(id)?.state === 'recording') return
      const broadcasting = live.finish(id, partial)
      if (!broadcasting) syncMeetingUpdate(id)
      getBridge().syncLocalCapture(id, false)
      // Stop can render before the final lines enter the signed timeline.
      // For a live recording, the cut is safe only after live.flush closes it.
      if (broadcasting) void syncNow()
      else deps.broadcast('escriba:division:changed', id)
    },
    syncNow,
    syncMeetingUpdate,
  }
}
