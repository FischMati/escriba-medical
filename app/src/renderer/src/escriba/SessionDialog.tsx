import { useCallback, useContext, useEffect, useState } from 'react'
import { needsVoiceName } from '../../../escriba/voiceLabels'
import type { Meeting } from '../../../shared/types'
import type { EscribaContact, EscribaSyncStatus, ReviewTurn, SharedSession } from '../../../escriba/preload'
import { AudioLines, ChevronRight, Circle, Lock, Users } from '../components/Icons'
import { People } from '../components/People'
import { cleanError, MedicalContext, Messages, sessionChanged, SmallButton, syncOff, useAction } from './MedicalTools'
import { MedicalDialog } from './MedicalDialog'
import { ContactSummary, Recipients, scope, ShareTiming } from './SessionStart'

function useSession(id: string, state?: string) {
  const [session, setSession] = useState<SharedSession | null>(null)
  const [contacts, setContacts] = useState<EscribaContact[]>([])
  const [error, setError] = useState('')
  const [version, setVersion] = useState(0)
  const refresh = useCallback(() => setVersion(i => i + 1), [])
  useEffect(() => {
    let active = true
    void Promise.all([window.escriba.session.details(id), window.escriba.contacts.list()]).then(([s, c]) => {
      if (!active) return
      setSession(s)
      setContacts(c.filter(x => x.status === 'active'))
      setError(s ? '' : 'La sesión ya no está disponible.')
    }).catch(e => { if (active) setError(cleanError(e)) })
    return () => { active = false }
  }, [id, state, version])
  useEffect(() => {
    const off = window.escriba.sync.onChanged(events => {
      if (events.some(ev => ev.kind !== 'segments')) refresh()
    })
    const onMeeting = state === 'recording' || state === 'receiving' ? () => {} : window.yogurt.meetings.onChange(refresh)
    window.addEventListener('medical:session', refresh)
    return () => { off(); onMeeting(); window.removeEventListener('medical:session', refresh) }
  }, [refresh, state])
  return { session, contacts, error }
}

/** A resumed session can be months back in the library. Keep it one click away
 * while the receiver browses other notes, without navigating on their behalf. */
export function useIncomingSessions() {
  const enabled = !!useContext(MedicalContext)
  const [ids, setIds] = useState<string[]>([])
  useEffect(() => {
    if (!enabled) return
    let active = true, version = 0
    const refresh = () => {
      const request = ++version
      void window.escriba.session.incoming().then(next => {
        if (active && request === version) setIds(old => old.join() === next.join() ? old : next)
      }).catch(() => { if (active && request === version) setIds([]) })
    }
    const off = window.yogurt.meetings.onChange(refresh)
    window.addEventListener('focus', refresh)
    refresh()
    return () => { active = false; off(); window.removeEventListener('focus', refresh) }
  }, [enabled])
  return enabled ? ids : []
}

type IncomingProps = { ids: string[]; navigate: (route: string) => void }

export function IncomingShortcuts({ ids, navigate }: IncomingProps) {
  return ids.map(id =>
    <button key={id} type="button" className="workspace-nav medical-incoming-shortcut" data-sidebar="menu-button"
      data-testid="incoming-shortcut" onClick={() => navigate('/note/' + id)}>
      <AudioLines size={16} aria-hidden="true" /><IncomingLive id={id} shortcut />
    </button>)
}

// Keep the invitation inside the unlocked window. Closing it never declines
// the share, and an open transcript must not be interrupted by each new line.
export function IncomingNotice({ ids, navigate }: IncomingProps) {
  const [dismissed, dismiss] = useState<string[]>([])
  useEffect(() => {
    dismiss(previous => previous.some(id => !ids.includes(id)) ? previous.filter(id => ids.includes(id)) : previous)
  }, [ids])
  const id = ids.find(id => !dismissed.includes(id))
  if (!id) return null
  return <div role="status" className="medical-incoming-notice no-drag" key={id}>
    <button type="button" data-testid="incoming-open" onClick={() => navigate('/note/' + id)}>
      <AudioLines size={16} aria-hidden="true" />
      <IncomingLive id={id} shortcut />
      <strong>Ver transcripción</strong>
    </button>
    <button type="button" aria-label="Cerrar aviso" onClick={() => dismiss(previous => [...previous, id])}>×</button>
  </div>
}

export function IncomingLive({ id, shortcut }: { id: string; shortcut?: boolean }) {
  const { session, contacts } = useSession(id, 'receiving')
  const sync = useContext(MedicalContext)?.sync
  const name = contacts.find(c => session?.contacts.includes(c.id))?.displayName
  let label = 'En vivo'
  if (syncOff(sync)) label = 'Sincronización desactivada'
  else if (sync?.error) label = 'Sin conexión'
  return <span className="medical-live-label" data-testid={shortcut ? undefined : 'incoming-live'}>
    {!shortcut && <Circle size={6} fill="currentColor" />}{label}{name ? ' · ' + name : ''}
  </span>
}

type Sync = EscribaSyncStatus | null | undefined

/** El servidor no acepta el envío hasta que la otra persona abra Escriba. */
const waitsForContact = (session: SharedSession | null, sync: Sync) =>
  !!session?.mine && !sync?.error && session.contacts.some(id => sync?.inactiveContacts?.includes(id))

function linkLabel(session: SharedSession | null, names: string, recording: boolean, sync: Sync) {
  if (!session) return 'Compartir'
  if (session.inactive) return 'Sin actividad · ' + names
  if (session.partial && !recording) return 'Transcripción parcial'
  if (session.live) {
    if (syncOff(sync)) return 'En pausa · ' + names
    if (waitsForContact(session, sync)) return 'Envío pendiente · ' + names
    if (sync?.error) return 'Sin conexión · ' + names
    return (session.mine ? 'En vivo con ' : 'Recibiendo de ') + names
  }
  if (names && recording) return 'Al terminar · ' + names
  if (session.planned) return 'Pendiente · ' + names
  if (names) return 'Con ' + names
  return recording && !session.deferred ? 'Compartir en vivo' : 'Solo para mí'
}

function contactsTitle(session: SharedSession, recording: boolean) {
  if (session.live) return 'Transcripción en vivo'
  return session.planned || recording ? 'Envío al terminar la transcripción' : 'Contactos de esta sesión'
}

function connection(sync: Sync) {
  if (sync?.disabled) return 'Sincronización desactivada'
  if (sync?.error) return 'Sin conexión'
  if (sync?.pending) return 'Envíos pendientes'
  return sync?.online ? 'Conectado al servidor' : 'Conectando…'
}

/** Cómo se comparte según el momento de la sesión: el botón, el envío y el aviso de que salió bien. */
function sharing(id: string, live: boolean, recording: boolean) {
  if (live) return {
    label: 'Compartir en vivo', done: 'Ahora compartís en vivo.', send: (contact: string) => window.escriba.session.live(id, [contact]),
  }
  if (recording) return {
    label: 'Enviar al terminar', done: 'Se enviará cuando esté lista la transcripción.', send: (contact: string) => window.escriba.session.plan(id, contact),
  }
  return {
    label: 'Compartir sesión', done: 'Sesión compartida.', send: (contact: string) => window.escriba.contacts.shareMeeting(id, [contact]),
  }
}

export function SessionLink({ id, state }: { id: string; state: string }) {
  const medical = useContext(MedicalContext)
  const sync = medical?.sync
  const { session, contacts, error } = useSession(id, state)
  const ids = session?.planned ? [session.planned] : session?.contacts ?? []
  const names = ids.map(cid => contacts.find(c => c.id === cid)?.displayName || 'Contacto no disponible').join(', ')
  const live = !!session?.live && !sync?.error && !syncOff(sync) && !waitsForContact(session, sync)
  const label = error ? 'Revisar conexión' : linkLabel(session, names, state === 'recording', sync)
  const pending = session?.titlePending || sync?.disabled || sync?.error || sync?.pending
  let Icon = ids.length ? Users : Lock
  if (live) Icon = AudioLines
  return <><button className="note-chip medical-session-link" data-testid="session-sync" data-live={live} title={label} aria-haspopup="dialog"
    onClick={() => medical?.open({ kind: 'session', id })}>
    <Icon size={14} />
    <span>{label}</span>
    {ids.length > 0 && !!pending && <span className="medical-status" aria-label="Revisar sincronización" />}
  </button>
    {!!session && !session.live && !session.inactive && state !== 'recording' && (session.hasTranscript || !!session.voices.length) && <button className="note-chip medical-session-link" data-testid="session-voices"
      title="Corregir voces" aria-label="Corregir voces" aria-haspopup="dialog" onClick={() => medical?.open({ kind: 'session', id, voices: true })}>
      <AudioLines size={14} /><span>Voces</span>
    </button>}
  </>
}

export function SessionDialog({ id, voices, close }: { id: string; voices?: boolean; close: () => void }) {
  const { session, contacts, error } = useSession(id)
  const [meeting, setMeeting] = useState<Meeting>()
  const [selected, select] = useState<string | null>(null)
  const { busy, error: failure, setError: setFailure, notice, setNotice, run: act } = useAction()
  const [review, setReview] = useState(!!voices)
  const [wantsLive, setLive] = useState(true)
  const sync = useContext(MedicalContext)?.sync
  useEffect(() => {
    const load = () => void window.yogurt.meetings.get(id).then(setMeeting).catch(e => setFailure(cleanError(e)))
    load()
    return window.yogurt.meetings.onChange(load)
  }, [id])
  const recording = meeting?.state === 'recording'
  const disabled = syncOff(sync)
  const waiting = waitsForContact(session, sync)
  const live = recording && wantsLive && !disabled && !session?.deferred
  const linked = session?.contacts ?? []
  const current = contacts.filter(c => linked.includes(c.id) || session?.planned === c.id)
  const candidates = contacts.filter(c => !linked.includes(c.id))
  const target = candidates.find(c => c.id === selected)
  const share = sharing(id, live, recording)
  const run = (action: () => Promise<unknown>, message: string) => act(async () => {
    await action()
    setNotice(message)
    select(null)
    sessionChanged()
  })
  if (review && session) return <VoiceReview id={id} session={session} close={close} back={() => setReview(false)} />
  return <MedicalDialog title="Sincronización de la sesión" testId="medical-session" onClose={close}>
    <Messages error={failure || error} notice={notice} />
    {!session && !error && <p role="status">Cargando sesión…</p>}
    {session && meeting && <>
      {session.inactive && <p role="status">Hace al menos cinco minutos que no llega texto. Si la otra persona sigue grabando, las frases nuevas aparecerán acá.</p>}
      {session.partial && !recording && <p role="status">La grabación se interrumpió o faltó transcribir una parte. Guardamos las frases que llegaron.</p>}
      {!!(linked.length || session.planned) && <div className="medical-choice">
        <h3>{contactsTitle(session, recording)}</h3>
        {current.map(c => <div key={c.id} className="directory-line">
          <ContactSummary contact={c} />
        </div>)}
        {current.length < (session.planned ? 1 : linked.length) && <p>Hay un contacto que ya no está disponible.</p>}
        {session.live && !waiting && <div className="medical-scope">
          <p>{session.mine
            ? 'Mientras grabás, la otra persona puede leer cada frase. Al detener la grabación, termina la transmisión.'
            : 'La transcripción se actualiza sola. Tu micrófono está apagado.'}</p>
          <p>{scope}</p>
        </div>}
        {session.live && waiting && !disabled && <p role="status" className="escriba-alert">
          El servidor todavía no acepta el envío. La otra persona tiene que abrir Escriba y desbloquear su bóveda con la sincronización activa. Escriba volverá a intentarlo.
        </p>}
        {session.live && (disabled || sync?.error) && <p role="status" className="escriba-alert">
          {disabled ? 'Activá la sincronización en Contactos para continuar.' : 'Las frases pendientes se sincronizarán cuando vuelva la conexión.'}
        </p>}
        {session.mine && recording && !session.live && !session.deferred && !disabled && current.length > 0 && <>
          <p className="medical-scope">Si compartís en vivo, también se enviará lo que ya se transcribió.</p>
          <button className="escriba-btn escriba-btn-primary" data-testid="session-live-now" disabled={busy}
            onClick={() => void run(() => window.escriba.session.live(id, current.map(c => c.id)), 'Ahora compartís en vivo.')}>
            Compartir en vivo
          </button>
        </>}
        {session.planned && <>
          <p className="escriba-muted">{scope}</p>
          <button className="medical-link" disabled={busy} onClick={() => void run(() => window.escriba.session.plan(id, null), 'Se canceló el envío.')}>Cancelar envío</button>
        </>}
        {session.titlePending && <p className="escriba-muted">El título espera confirmación del equipo que grabó. Ambos necesitan la versión 0.2.5 o posterior.</p>}
        <div className="escriba-row between">
          <span className="escriba-muted">{connection(sync)}</span>
          <SmallButton kind="ghost" disabled={busy || sync?.disabled} onClick={() => void run(() => window.escriba.sync.now(), '')}>
            Sincronizar ahora
          </SmallButton>
        </div>
      </div>}
      {session.mine && !session.planned && !(recording && linked.length) && meeting.state !== 'prepared' &&
        <details open={!linked.length} className="medical-access">
          <summary>{linked.length ? 'Sincronizar con otro contacto' : 'Elegí quién recibirá esta sesión'}</summary>
          <div className="medical-choice">
            {candidates.length > 0 && <Recipients contacts={candidates} selected={selected} select={select} allowPrivate={false} />}
            <button className="medical-link" onClick={() => { close(); window.yogurt.nav.go('/contacts') }}>Vincular un contacto nuevo<ChevronRight size={14} /></button>
            {target && <>
              {recording ?
                <ShareTiming live={live} onChange={setLive} disabled={disabled} deferred={!!session.deferred} name={target.displayName} started />
                : <div className="medical-scope">
                  <p>{target.displayName} recibirá la transcripción completa.</p>
                  <p>{scope}</p>
                  {disabled && <p>El envío quedará pendiente hasta que actives la sincronización.</p>}
                </div>}
              <button className="escriba-btn escriba-btn-primary" data-testid="session-confirm" disabled={busy}
                onClick={() => void run(() => share.send(target.id), share.done)}>{share.label}</button>
            </>}
          </div>
        </details>}
      {!recording && !session.live && (session.hasTranscript || !!session.voices.length) && <button className="medical-review-link" onClick={() => setReview(true)}>
        <AudioLines size={17} /><span>Corregir voces</span><ChevronRight size={15} />
      </button>}
      <details className="medical-section medical-attendees">
        <summary>Nombres para el resumen</summary>
        <p className="escriba-muted">Estos nombres ayudan a redactar el resumen. No dan acceso a la sesión ni identifican voces.</p>
        <People m={meeting} />
      </details>
    </>}
  </MedicalDialog>
}

const groupable = (label: string) => !/^(Por revisar|Sin identificar|Voces superpuestas|Varias voces|Audio)$/i.test(label)

export function VoiceFields({ voices, rows, draft, update, suggestions, disabled }: {
  voices: SharedSession['voices']; rows: ReviewTurn[]; draft: Record<string, string>
  update: (draft: Record<string, string>) => void; suggestions?: string[]; disabled: boolean
}) {
  return <div className="escriba-stack">
    {voices.map(({ label, count }) => {
      const example = rows.find(r => r.label === label)?.text
      return <label key={label} className="escriba-field">
        <span>{label} · {count} {count === 1 ? 'turno' : 'turnos'}</span>
        {example && <span className="escriba-muted medical-voice-example">{example}</span>}
        <input aria-label={label} maxLength={60} autoComplete="off" spellCheck={false} disabled={disabled}
          list={suggestions ? 'medical-voice-suggestions' : undefined}
          placeholder={needsVoiceName(label) ? 'Nombre' : label}
          value={Object.hasOwn(draft, label) ? draft[label] : ''}
          onChange={e => update({ ...draft, [label]: e.target.value })} />
      </label>
    })}
    {suggestions && <datalist id="medical-voice-suggestions">
      {suggestions.map(name => <option key={name} value={name} />)}
    </datalist>}
  </div>
}

function VoiceReview({ id, session, back, close }: { id: string; session: SharedSession; back: () => void; close: () => void }) {
  // Sin revision todavía no se leyó, o falta volver a leer después de guardar.
  const [{ rows, voices, revision }, setReview] =
    useState<{ rows: ReviewTurn[]; voices: SharedSession['voices']; revision?: number }>({ rows: [], voices: session.voices })
  const [mode, setMode] = useState<'pending' | 'estimated' | 'all' | 'groups'>('groups')
  const [edits, setEdits] = useState<Record<number, string>>({})
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [page, setPage] = useState(0)
  const { busy, error, setError, run } = useAction()
  const [saved, setSaved] = useState(false)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let active = true
    void window.escriba.session.review(id).then(result => {
      if (!active) return
      if (!result) { setError('Esta sesión ya no está disponible.'); return }
      setReview(result)
      if (!reload && result.voices.every(v => !groupable(v.label))) setMode('pending')
    }).catch(e => { if (active) setError(cleanError(e)) })
    return () => { active = false }
  }, [id, reload])
  const pending = rows.filter(r => needsVoiceName(r.label))
  const estimated = rows.filter(r => r.estimated)
  const names = voices.filter(v => !needsVoiceName(v.label)).map(v => v.label)
  const turns = { pending, estimated, all: rows, groups: rows }[mode]
  const changedNames = Object.fromEntries(Object.entries(draft).filter(([k,v]) => v.trim() && v.trim() !== k))
  const different = Object.fromEntries(Object.entries(edits).filter(([,v]) => v.trim()))
  const count = Object.keys(mode === 'groups' ? changedNames : different).length
  const stale = revision !== undefined && revision !== session.revision
  const save = () => run(async () => {
    if (revision === undefined) return
    if (mode === 'groups') await window.escriba.session.voices(id, revision, changedNames)
    else await window.escriba.session.turns(id, revision, different)
    setDraft({}); setEdits({}); setPage(0); setSaved(true); setReview(last => ({ ...last, revision: undefined })); setReload(v => v + 1)
    sessionChanged()
  })
  return <MedicalDialog title="Corregir voces" testId="medical-voices" onClose={close}>
    <div className="escriba-row between">
      <button className="medical-link" onClick={back}>Volver a la sesión</button>
      <select aria-label="Qué revisar" className="medical-filter" value={mode} disabled={!!count} onChange={e => {
        setMode(e.target.value as typeof mode); setPage(0); setSaved(false)
      }}>
        <option value="pending">Por revisar ({pending.length})</option>
        <option value="estimated">Estimaciones ({estimated.length})</option>
        <option value="all">Todos los fragmentos</option>
        <option value="groups">Nombres de voces</option>
      </select>
    </div>
    <Messages error={error} />
    {stale && <p role="alert">Las voces cambiaron en otro equipo. Volvé a abrir la sesión para revisar los cambios.</p>}
    {saved && <p role="status">{session.contacts.length ? 'Voces guardadas. Revisá la sincronización.' : 'Voces guardadas.'}</p>}
    {mode === 'estimated' && <p className="escriba-muted">Estas voces se estimaron a partir de los grupos de voz y el diálogo. Elegí el nombre para confirmarlo o corregirlo.</p>}
    {mode === 'groups' ? <div className="escriba-stack">
      <p className="escriba-muted">El nombre se aplica a todos los turnos de esa voz. Para corregir un solo turno, elegí Todos los fragmentos.</p>
      <VoiceFields voices={voices.filter(v => groupable(v.label))} rows={rows} draft={draft}
        disabled={busy || stale} update={next => { setSaved(false); setDraft(next) }} />
    </div> : <>
      {!turns.length && revision !== undefined && <p>No quedan fragmentos en esta vista.</p>}
      {!!turns.length && <div className="medical-turns" key={page}>
        {turns.slice(page * 5, page * 5 + 5).map(r => {
          const pos = rows.indexOf(r)
          const before = rows[pos - 1], after = rows[pos + 1]
          const seconds = Math.floor(r.startMs / 1000)
          const time = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
          return <div className="medical-turn" key={r.seq}>
            <small>{time} · {r.label}{r.estimated && ' · Estimación'}</small>
            <p>{r.text}</p>
            {(before || after) && <details className="turn-context">
              <summary>Ver contexto</summary>
              {before && <p><strong>Antes · {before.label}</strong> {before.text}</p>}
              {after && <p><strong>Después · {after.label}</strong> {after.text}</p>}
            </details>}
            <div className="escriba-row">
              {names.slice(0, 4).map(name => <button key={name} aria-pressed={edits[r.seq] === name}
                onClick={() => { setSaved(false); setEdits({ ...edits, [r.seq]: edits[r.seq] === name ? '' : name }) }}>{name}</button>)}
              <input aria-label={'Nombre en ' + time} placeholder="Nombre" maxLength={60} value={edits[r.seq] ?? ''}
                onChange={e => { setSaved(false); setEdits({ ...edits, [r.seq]: e.target.value }) }} />
            </div>
          </div>
        })}
      </div>}
      {turns.length > 5 && <div className="escriba-row between">
        <button className="medical-link" disabled={!page} onClick={() => setPage(page - 1)}>Anterior</button>
        <span>{page + 1} de {Math.ceil(turns.length / 5)}</span>
        <button className="medical-link" disabled={page * 5 + 5 >= turns.length} onClick={() => setPage(page + 1)}>Siguiente</button>
      </div>}
    </>}
    <button className="escriba-btn escriba-btn-primary" disabled={busy || !count || stale || revision === undefined} onClick={() => void save()}>
      {session.contacts.length ? 'Guardar y sincronizar voces' : 'Guardar voces'}
    </button>
  </MedicalDialog>
}
