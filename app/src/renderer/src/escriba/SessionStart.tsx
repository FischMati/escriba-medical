import { useContext, useEffect, useEffectEvent, useRef, useState } from 'react'
import type { EscribaContact } from '../../../escriba/preload'
import type { StartResult } from '../../../shared/types'
import { t } from '../../../shared/i18n'
import { Check, Lock, Mic, Plus } from '../components/Icons'
import { toasts } from '../components/TrashToast'
import { MedicalDialog } from './MedicalDialog'
import { MedicalContext, sessionChanged, syncOff, type ShareChoice } from './MedicalTools'

export function ContactSummary({ contact: c }: { contact: EscribaContact }) {
  const trust = c.verified ? 'Verificado' : 'Sin verificar'
  const detail = (c.status === 'pending' ? 'Pendiente' : trust) + ' · Seguridad ' + c.safetyNumber.split(' ').slice(0, 2).join(' ')
  return <>
    <span className="directory-initial">{c.displayName.slice(0, 1).toUpperCase()}</span>
    <span><strong>{c.displayName}</strong><small>{detail}</small></span>
  </>
}

function useStartWithPrivacy() {
  const medical = useContext(MedicalContext)
  return async (start: () => Promise<StartResult | undefined>, { about, initial, prepared, existing }: {
    about?: string | null; initial?: string; prepared?: string; existing?: boolean
  }) => {
    const choice = medical && !existing ? await medical.choose(about ?? '', initial) : null
    if (choice === undefined) return
    const result = await start()
    if (choice && result && !('error' in result)) {
      if (result.alreadyRecording || result.resumeRequested || (prepared && prepared !== result.id)) {
        toasts.add({ title: 'La sesión ya existía. Revisá con quién se sincroniza en la sesión.' })
      } else {
        try {
          if (choice.when === 'live') await window.escriba.session.live(result.id, choice.recipients)
          else await window.escriba.session.plan(result.id, choice.recipients[0])
          sessionChanged()
        } catch {
          toasts.add({ title: 'No se pudo confirmar el envío. Revisá con quién compartís la grabación.' })
        }
      }
    }
    return result
  }
}

export function useSessionStart() {
  const start = useStartWithPrivacy()
  return (eventId: string | null, folder?: string, initial?: string, prepared?: string, existing?: string) =>
    start(() => {
      const { meetings } = window.yogurt
      if (prepared) return meetings.startPrepared(prepared)
      return existing ? window.escriba.session.startExisting(eventId, folder, existing) : meetings.start(eventId, folder)
    }, { about: prepared ?? eventId, initial, prepared, existing: !!existing })
}

/** Listen only after the Medical vault has opened. A new main window can miss the original notification. */
export function useRecordingFromMenu() {
  const start = useStartWithPrivacy()
  const seen = useRef(0)
  const fromMenu = useEffectEvent(async () => {
    const menu = window.escriba.recordingMenu
    let cancel: (() => Promise<unknown>) | undefined
    try {
      const request = await menu.request()
      if (!request || request.token <= seen.current) return
      seen.current = request.token
      cancel = () => menu.confirm(request.token, false)
      const result = await start(() => {
        cancel = undefined
        return menu.confirm(request.token, true)
      }, { about: request.eventId, existing: request.existing })
      if (result && 'error' in result) {
        if (result.error === 'gone') toasts.add({ type: 'warning', title: t('That meeting is no longer on your calendar.') })
        else toasts.add({ type: 'error', title: t("Yogurt couldn't start the notes. Try again in a moment.") })
      }
    } catch {
      toasts.add({ type: 'error', title: t("Yogurt couldn't start the notes. Try again in a moment.") })
    } finally { await cancel?.().catch(() => {}) }
  })
  useEffect(() => {
    const off = window.escriba.recordingMenu.onRequest(fromMenu)
    void fromMenu()
    return off
  }, [])
}

export function Recipients({ contacts, selected, select, allowPrivate = true }: {
  contacts: EscribaContact[]
  selected: string | null
  select: (id: string | null) => void
  allowPrivate?: boolean
}) {
  return <fieldset className="medical-recipients" aria-label="Con quién sincronizar">
    {allowPrivate && <label>
      <input type="radio" name="recipient" checked={!selected} onChange={() => select(null)} />
      <span className="directory-initial"><Lock size={16} /></span>
      <span><strong>Solo para mí</strong><small>Se guarda en mi bóveda.</small></span>
      <Check size={16} />
    </label>}
    {contacts.map(c => <label key={c.id}>
      <input type="radio" name="recipient" checked={selected === c.id} onChange={() => select(c.id)} />
      <ContactSummary contact={c} />
      <Check size={16} />
    </label>)}
  </fieldset>
}

export const scope = 'También se comparten el título, las voces y el resumen. El audio y Mis notas quedan en tu equipo.'

export type Choice = { about: string; initial?: string; resume?: string[]; resolve: (answer: ShareChoice) => void }

export function ShareTiming({ live, onChange, deferred, disabled, name, started = false }: {
  live: boolean; onChange: (live: boolean) => void; deferred: boolean; disabled: boolean; name: string; started?: boolean
}) {
  let what = ' recibirá la sesión cuando esté lista la transcripción.'
  if (live) what = started ? ' podrá leer lo que ya se transcribió y seguir la charla en vivo.' : ' podrá leer la transcripción mientras hablás.'
  return <div className="medical-timing">
    <fieldset aria-label="Cuándo compartir la transcripción">
      <label><input type="radio" name="share-time" data-testid="share-live" disabled={deferred || disabled}
        checked={live} onChange={() => onChange(true)} />En vivo</label>
      <label><input type="radio" name="share-time" data-testid="share-end"
        checked={!live} onChange={() => onChange(false)} />Al terminar</label>
    </fieldset>
    <div className="medical-scope" aria-live="polite">
      <p>{name + what}</p>
      {deferred && <p>Para compartir en vivo, elegí transcribir durante la grabación en Ajustes antes de empezar.</p>}
      {disabled && <p>El envío quedará pendiente hasta que actives la sincronización en Contactos.</p>}
      <p>{scope}</p>
    </div>
  </div>
}

export function StartDialog({ choice, finish }: { choice: Choice; finish: Choice['resolve'] }) {
  const [contacts, setContacts] = useState<EscribaContact[]>()
  const [error, setError] = useState(false)
  const [selected, select] = useState<string | null>(choice.initial ?? null)
  const [wantsLive, setLive] = useState(!choice.resume)
  const [deferred, setDeferred] = useState<boolean>()
  const sync = useContext(MedicalContext)?.sync
  useEffect(() => {
    let alive = true
    const load = () => void window.escriba.contacts.list().then(rows => {
      if (alive) setContacts(rows.filter(c => c.status === 'active'))
    }).catch(() => { if (alive) setError(true) })
    void window.yogurt.settings.get().then(s => { if (alive) setDeferred(s.transcriptionTiming !== 'live') })
      .catch(() => { if (alive) setDeferred(true) })
    load()
    const off = window.escriba.sync.onChanged(load)
    return () => { alive = false; off() }
  }, [])
  const recipients = choice.resume ?? (selected ? [selected] : [])
  const people = contacts?.filter(c => recipients.includes(c.id)) ?? []
  const name = people.map(c => c.displayName).join(', ')
  const disabled = syncOff(sync)
  const live = wantsLive && !deferred && !disabled
  const action = choice.resume ? 'Reanudar' : 'Grabar'
  return <MedicalDialog title={choice.resume ? 'Reanudar sesión compartida' : 'Nueva grabación'} testId="medical-start" onClose={() => finish(undefined)}>
    <div className="medical-choice">
      <h3>{choice.resume ? 'Esta sesión ya se comparte con' : '¿Con quién querés compartir la transcripción?'}</h3>
      {error ? <p role="alert">No se pudieron cargar los contactos.</p> : !contacts && <p role="status">Cargando contactos…</p>}
      {choice.resume ? <strong>{name}</strong> : <Recipients contacts={contacts ?? []} selected={selected} select={select} />}
      {!recipients.length && <button className="medical-link" onClick={() => {
        finish(undefined)
        window.yogurt.nav.go('/contacts')
      }}><Plus size={14} />Vincular un contacto</button>}
    </div>
    {recipients.length ? <>
      {name && <ShareTiming live={live} onChange={setLive} disabled={disabled} deferred={!!deferred} name={name} />}
      {contacts && people.length !== recipients.length && <p role="alert">Revisá tus contactos antes de compartir.</p>}
      {!!sync?.error && !disabled && <p className="escriba-alert">Sin conexión. El texto se enviará cuando vuelva la conexión.</p>}
    </> : <p className="medical-scope">Podés compartir la transcripción durante la grabación o después.</p>}
    <div className="medical-actions">
      <button className="escriba-btn escriba-btn-ghost" onClick={() => finish(undefined)}>Cancelar</button>
      <button className="escriba-btn escriba-btn-primary" data-testid="medical-confirm-start"
        disabled={!!recipients.length && (people.length !== recipients.length || deferred == null)}
        onClick={() => finish(recipients.length ? { recipients, when: live ? 'live' : 'end' } : null)}>
        <Mic size={15} />{recipients.length ? action + (live ? ' y compartir en vivo' : ' y enviar al terminar') : 'Grabar en privado'}
      </button>
    </div>
  </MedicalDialog>
}
