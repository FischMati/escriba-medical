import { SessionPlans } from './sessionPlans'
import { ipcMain } from 'electron'
import { speakerName } from '../main/speakerName'
import type { LegacyMeetingExport, LegacySegmentExport } from './bridge'
import type { Store } from '../main/store'
import { loadEscribaBridge, type EscribaNativeBridge, type SyncStatusDto } from './bridge'
import { importLegacySessionsIntoStore } from './legacyMigration'

export type EscribaIpcDeps = {
  store: Store
  userDataDir: () => string
  meetingsDir: () => string
  isVaultActive: () => boolean
  onMeetingsChanged: () => void
  stopActiveMeeting: (id: string) => void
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
  ownerTitles?: ReadonlyMap<string, string>
  plans?: SessionPlans
}

// La pista de audio pertenece al dispositivo que grabó. Una corrección de voz
// siempre apunta al fragmento firmado, nunca a su posición en la lista visible.
export function projectSpeakers(store: Store, m: LegacyMeetingExport): boolean {
  if (!m.segments.some(s => s.corrected)) return false
  const key = (s: { startMs: number; endMs: number; text: string }) => JSON.stringify([s.startMs, s.endMs, s.text])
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

const labels = (s: LegacySegmentExport): [number, string][] =>
  s.turns?.length ? s.turns : [[0, s.speaker === 'me' ? 'Micrófono' : s.speaker || 'Sin identificar']]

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
  const imported = await importLegacySessionsIntoStore(store, meetingsDir, bridge)
  let updated = imported.importedMeetings > 0 || imported.importedAudio > 0

  for (const m of bridge.vaultExportLegacySessions()) {
    const existing = store.meeting(m.id)
    if (!existing || existing.state === 'recording') continue
    if (opts?.affectedIds && !opts.affectedIds.has(m.id)) continue

    if (projectSpeakers(store, m)) updated = true

    if (m.isMine) {
      if (opts?.ownerTitles?.has(m.id) && (existing.titleSource !== 'user' || opts.ownerTitles.get(m.id) === existing.title) && m.title !== existing.title) {
        store.updateMeeting(m.id, { title: m.title, titleSource: 'user' })
        updated = true
      }
      // Para sesiones propias, yogurt.db es la fuente local (incluye ecos `hidden: true` y
      // segmentos recién grabados/reanudados aún pendientes de espejar). Solo aplicamos un
      // recorte si `syncTick` notificó explícitamente `meetingUpdated` para este ID.
      if (!opts?.ownSplitIds?.has(m.id) || m.splitCount === 0) continue
      const vaultVisible = m.segments.filter((s) => !s.hidden)
      const localVisible = store.segments(m.id)
      if (vaultVisible.length >= localVisible.length) continue

      const allLocal = store.segments(m.id, { hidden: true })
      const lastKeptVisible = vaultVisible.length > 0 ? localVisible[vaultVisible.length - 1] : undefined
      const idsToDelete = lastKeptVisible
        ? allLocal.filter((s) => s.id > lastKeptVisible.id).map((s) => s.id)
        : allLocal.map((s) => s.id)
      if (idsToDelete.length > 0) {
        store.deleteSegments(idsToDelete)
        updated = true
      }
      continue
    }

    const sharedTitle = opts?.plans?.reconcile(m.id, m.title) ?? m.title
    if (sharedTitle && sharedTitle !== existing.title) {
      store.updateMeeting(m.id, { title: sharedTitle })
      updated = true
    }

    const currentSegs = store.segments(m.id, { hidden: true })
    const sameSegment = (a: (typeof currentSegs)[number], b: (typeof m.segments)[number]) =>
      a.text === b.text &&
      a.startMs === b.startMs &&
      a.endMs === b.endMs &&
      (a.speaker ?? null) === (b.speaker ?? null) &&
      !!a.hidden === !!b.hidden

    const exactMatch =
      m.segments.length === currentSegs.length &&
      currentSegs.every((seg, i) => sameSegment(seg, m.segments[i]))

    if (!exactMatch) {
      const prefixMatches =
        m.segments.length > currentSegs.length &&
        currentSegs.every((seg, i) => sameSegment(seg, m.segments[i]))

      if (prefixMatches) {
        const added = m.segments.slice(currentSegs.length).map((s) => ({
          meetingId: m.id,
          track: s.track,
          startMs: s.startMs,
          endMs: s.endMs,
          text: s.text,
          speaker: s.speaker,
          ...(s.hidden ? { hidden: true } : {}),
        }))
        store.addSegments(added)
        updated = true
      } else {
        // División remota o actualización de segmentos en una sesión recibida:
        // reconciliar de forma exacta sin tocar las notas locales.
        if (currentSegs.length > 0) {
          store.deleteSegments(currentSegs.map((s) => s.id))
        }
        if (m.segments.length > 0) {
          store.addSegments(
            m.segments.map((s) => ({
              meetingId: m.id,
              track: s.track,
              startMs: s.startMs,
              endMs: s.endMs,
              text: s.text,
              speaker: s.speaker,
              ...(s.hidden ? { hidden: true } : {}),
            })),
          )
        }
        updated = true
      }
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
  proposeTitle: (id: string, title: string) => void
  stop: () => void
  syncNow: () => Promise<SyncStatusDto>
  syncMeetingUpdate: (meetingId: string, debounceMs?: number) => void
} {
  const getBridge = deps.bridgeLoader ?? loadEscribaBridge

  const plans = new SessionPlans(deps.store, getBridge)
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
    const updated = await reconcileVaultIntoStore(deps.store, deps.meetingsDir(), getBridge(), { affectedIds, ownSplitIds, ownerTitles, plans })
    if (updated) {
      deps.onMeetingsChanged()
      for (const id of affectedIds) deps.broadcast('transcript:speakers', id)
    }
  }

  const tick = async (): Promise<SyncStatusDto> => {
    if (!deps.isVaultActive()) return lastSyncStatus
    try {
      // Un error al preparar una sesión no debe bloquear las demás.
      let planFailed = false
      try {
        if (plans.flush(mirrorMeetingFromStore)) deps.onMeetingsChanged()
      } catch { planFailed = true }
      const res = await getBridge().syncTick()
      if (planFailed && !res.status.error) res.status.error = 'Hay una sesión pendiente. Revisá el contacto y volvé a sincronizar.'
      lastSyncStatus = res.status
      deps.broadcast('escriba:sync:status', res.status)
      if (res.events.length > 0) {
        // Un cambio de nombre actualiza la agenda sin importar ni reprocesar sesiones.
        const other = res.events.filter(ev => ev.kind !== 'contactNameChanged')
        if (other.length) await projectIncomingVaultUpdates(other)
        deps.broadcast('escriba:sync:changed', res.events)
      }
      return res.status
    } catch (err) {
      lastSyncStatus = {
        online: false,
        disabled: false,
        pending: lastSyncStatus.pending,
        error: err instanceof Error ? err.message : String(err),
        at: Date.now(),
      }
      deps.broadcast('escriba:sync:status', lastSyncStatus)
      return lastSyncStatus
    }
  }

  // Si una edición llega durante un envío, el segundo ciclo toma la nueva
  // bandeja de salida. «Sincronizar ahora» espera también ese ciclo.
  const syncNow = (): Promise<SyncStatusDto> => {
    if (ticking) {
      queued = true
      return ticking
    }
    const drain = async () => {
      do {
        queued = false
        await tick()
      } while (queued && deps.isVaultActive())
      return lastSyncStatus
    }
    ticking = drain().finally(() => { ticking = null })
    return ticking
  }

  const flushMeetingUpdate = (meetingId: string): void => {
    if (!deps.isVaultActive()) return
    const m = deps.store.meeting(meetingId)
    if (!m || m.trashedAt != null || m.state === 'recording') return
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
      )
      if (changed) void syncNow()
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
  ipcMain.handle('escriba:session:plan', (_e, { id, contact }) => {
    if (!deps.isVaultActive() || typeof id !== 'string' || (contact !== null && typeof contact !== 'string')) {
      throw new Error('No se pudo guardar el contacto.')
    }
    plans.plan(id, contact)
    deps.onMeetingsChanged()
  })
  ipcMain.handle('escriba:session:review', (_e, id: string) => {
    if (!deps.isVaultActive()) throw new Error('La bóveda está bloqueada.')
    const local = deps.store.meeting(id)
    if (!local || local.trashedAt != null || local.state === 'recording') return null
    const m = getBridge().vaultExportLegacySessions().find(x => x.id === id)
    if (!m) return null
    const estimates = plans.estimates(id)
    const rows = m.segments.filter(s => !s.hidden && !s.turns?.length).map(s => ({
      seq: s.seq, text: s.text, startMs: s.startMs, label: labels(s)[0][1],
      estimated: estimates.has(s.seq) && estimates.get(s.seq) === s.speaker,
    }))
    return { revision: m.speakerRevision, rows }
  })
  ipcMain.handle('escriba:session:turns', (_e, { id, revision, edits }) => {
    if (!deps.isVaultActive()) throw new Error('La bóveda está bloqueada.')
    const local = deps.store.meeting(id)
    const bridge = getBridge()
    const m = bridge.vaultExportLegacySessions().find(x => x.id === id)
    if (!m || !local || local.trashedAt != null || local.state === 'recording' || m.speakerRevision !== revision) {
      throw new Error('Las voces cambiaron. Volvé a abrir la sesión.')
    }
    const changes: Record<number, [number, string][]> = {}
    for (const [key, raw] of Object.entries(edits)) {
      const s = m.segments.find(x => String(x.seq) === key)
      const name = typeof raw === 'string' ? speakerName(raw) : ''
      if (!name || name === 'me' || !s || s.hidden || s.turns?.length) throw new Error('Revisá el fragmento y el nombre.')
      changes[s.seq] = [[0, name]]
    }
    if (!Object.keys(changes).length) return
    bridge.syncEditSpeakers(id, revision, JSON.stringify(changes))
    for (const seq of Object.keys(changes)) plans.reviewed(id, Number(seq))
    const next = bridge.vaultExportLegacySessions().find(x => x.id === id)
    if (next) projectSpeakers(deps.store, next)
    deps.broadcast('transcript:speakers', id)
    deps.onMeetingsChanged()
    void syncNow()
  })
  ipcMain.handle('escriba:session:details', (_e, id: string) => {
    if (!deps.isVaultActive() || typeof id !== 'string') return null
    const local = deps.store.meeting(id)
    if (!local || local.trashedAt != null) return null
    const bridge = getBridge()
    const info = bridge.divisionInfo(id)
    const m = info && local.state !== 'recording' ? bridge.vaultExportLegacySessions().find(x => x.id === id) : null
    return {
      planned: plans.planned(id),
      titlePending: !!plans.pending(id),
      mine: info?.mine ?? true,
      contacts: info?.participants.map(c => c.id) ?? [],
      revision: m?.speakerRevision ?? 0,
      voices: m && local.state !== 'recording' ? voiceGroups(m) : [],
    }
  })
  ipcMain.handle('escriba:session:voices', (_e, { id, revision, names }) => {
    if (!deps.isVaultActive()) throw new Error('La bóveda está bloqueada.')
    const local = deps.store.meeting(id)
    const bridge = getBridge()
    const m = bridge.vaultExportLegacySessions().find(x => x.id === id)
    if (!local || local.trashedAt != null || local.state === 'recording' || !m || m.speakerRevision !== revision) {
      throw new Error('La sesión cambió. Volvé a abrirla para revisar las voces.')
    }
    const changes = voiceChanges(m, names)
    if (!Object.keys(changes).length) return
    bridge.syncEditSpeakers(id, revision, JSON.stringify(changes))
    const next = bridge.vaultExportLegacySessions().find(x => x.id === id)
    if (next) projectSpeakers(deps.store, next)
    deps.broadcast('transcript:speakers', id)
    deps.onMeetingsChanged()
    void syncNow()
  })
  ipcMain.handle('escriba:meetings:share', (_e, args: { meetingId: string; contactIds: string[] }) => {
    if (!deps.isVaultActive()) throw new Error('La bóveda está bloqueada')
    const ids = Array.isArray(args?.contactIds) ? args.contactIds.map(String) : []
    const id = String(args?.meetingId ?? '')
    const local = deps.store.meeting(id)
    if (!local || local.trashedAt != null || local.state === 'recording' || getBridge().divisionInfo(id)?.mine === false) {
      throw new Error('Solo quien grabó puede compartir la sesión cuando esté lista.')
    }
    mirrorMeetingFromStore(id, ids)
    void syncNow()
    return true
  })

  // ---------- División de sesiones (estado en crates/core, proyección a yogurt.db sin cambiar schema) ----------
  ipcMain.handle('escriba:division:info', (_e, args: { meetingId: string }) => {
    if (!deps.isVaultActive()) return null
    const id = String(args?.meetingId ?? '')
    let info = getBridge().divisionInfo(id)
    if (!info && deps.store.meeting(id)) {
      mirrorMeetingFromStore(id, [])
      info = getBridge().divisionInfo(id)
    }
    return info
  })
  ipcMain.handle('escriba:division:split', (_e, args: { meetingId: string; seq: number; stopRecording?: boolean }) => {
    if (!deps.isVaultActive()) throw new Error('La bóveda está bloqueada')
    const id = String(args?.meetingId ?? '')
    if (args?.stopRecording) deps.stopActiveMeeting(id)
    if (!getBridge().divisionInfo(id)) mirrorMeetingFromStore(id, [])
    const split = getBridge().divisionSplit(id, Number(args?.seq))

    // Proyectar el corte en yogurt.db sin alterar el schema ni borrar notas previas del padre.
    const parent = deps.store.meeting(id)
    const oldSegs = deps.store.segments(id, { hidden: true })
    if (oldSegs.length > 0) {
      deps.store.deleteSegments(oldSegs.map((s) => s.id))
    }
    if (split.parentSegments.length > 0) {
      deps.store.addSegments(
        split.parentSegments.map((s) => ({
          meetingId: id,
          track: s.speaker === 'me' ? 'me' : 'them',
          startMs: s.startMs,
          endMs: s.endMs,
          text: s.text,
          speaker: s.speaker,
        })),
      )
    }
    if (!deps.store.meeting(split.childId)) {
      deps.store.db
        .prepare(
          `INSERT INTO meetings (id, title, started_at, ended_at, event_id, app, attendees, state, language, title_source, source)
           VALUES (?, ?, ?, ?, NULL, ?, ?, 'done', ?, 'user', 'escriba-split')`,
        )
        .run(
          split.childId,
          split.childTitle || `${parent?.title || 'Sesión'} (parte 2)`,
          split.childStartedAt,
          parent?.endedAt ?? split.childStartedAt,
          parent?.app ?? null,
          JSON.stringify(parent?.attendees ?? []),
          parent?.language ?? 'spanish',
        )
    }
    if (split.childSegments.length > 0) {
      deps.store.addSegments(
        split.childSegments.map((s) => ({
          meetingId: split.childId,
          track: s.speaker === 'me' ? 'me' : 'them',
          startMs: s.startMs,
          endMs: s.endMs,
          text: s.text,
          speaker: s.speaker,
        })),
      )
    }
    for (const m of getBridge().vaultExportLegacySessions()) {
      if (m.id === id || m.id === split.childId) projectSpeakers(deps.store, m)
    }
    deps.onMeetingsChanged()
    void syncNow()
    return split.childId
  })
  ipcMain.handle('escriba:division:request', (_e, args: { meetingId: string; seq: number }) => {
    if (!deps.isVaultActive()) throw new Error('La bóveda está bloqueada')
    const ok = getBridge().divisionRequestSplit(String(args?.meetingId ?? ''), Number(args?.seq))
    void syncNow()
    return ok
  })
  ipcMain.handle('escriba:division:dismiss', (_e, args: { meetingId: string; seq: number }) => {
    if (!deps.isVaultActive()) throw new Error('La bóveda está bloqueada')
    return getBridge().divisionDismissSplit(String(args?.meetingId ?? ''), Number(args?.seq))
  })

  // Sincronización periódica en segundo plano (cada 30s mientras la bóveda esté abierta).
  const timer = setInterval(() => {
    if (deps.isVaultActive()) void syncNow()
  }, 30_000)
  timer.unref?.()
  if (deps.isVaultActive()) {
    void syncNow()
  }

  return {
    proposeTitle: (id, title) => {
      if (deps.isVaultActive()) plans.propose(id, title)
    },
    stop: () => {
      clearInterval(timer)
      for (const h of pendingUpdates.values()) clearTimeout(h)
      pendingUpdates.clear()
    },
    syncNow,
    syncMeetingUpdate,
  }
}
