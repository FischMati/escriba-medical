import { useContext, useEffect, useState } from 'react'
import type { EscribaContact } from '../../../escriba/preload'
import type { StartResult } from '../../../shared/types'
import { Check, Lock, Mic, Plus } from '../components/Icons'
import { toasts } from '../components/TrashToast'
import { MedicalDialog } from './MedicalDialog'
import { MedicalContext } from './MedicalTools'

export function contactDetail(c: EscribaContact) {
  const status = c.status === 'pending' ? 'Pendiente' : c.verified ? 'Verificado' : 'Sin verificar'
  return status + ' · Seguridad ' + c.safetyNumber.split(' ').slice(0, 2).join(' ')
}

export function useSessionStart() {
  const medical = useContext(MedicalContext)
  return async (eventId: string | null, folder?: string, initial?: string, prepared?: string, existing = false) => {
    const contact = medical && !existing ? await medical.choose(initial) : null
    if (contact === undefined) return
    const result: StartResult = prepared
      ? await window.yogurt.meetings.startPrepared(prepared)
      : await window.yogurt.meetings.start(eventId, folder)
    if (contact && !('error' in result)) {
      if (result.alreadyRecording || result.resumeRequested) {
        toasts.add({ title: 'La sesión ya existía. Revisá con quién se sincroniza en la sesión.' })
      } else {
        try {
          await window.escriba.session.plan(result.id, contact)
          window.dispatchEvent(new Event('medical:session'))
        } catch {
          toasts.add({ title: 'La grabación empezó sin vincular el contacto. Revisá Sincronización en la sesión.' })
        }
      }
    }
    return result
  }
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
      <span className="directory-initial">{c.displayName.slice(0,1).toUpperCase()}</span>
      <span><strong>{c.displayName}</strong><small>{contactDetail(c)}</small></span>
      <Check size={16} />
    </label>)}
  </fieldset>
}

export const scope = 'Se sincronizan el título, la transcripción, las voces y el resumen. El audio y tus notas personales quedan en tu equipo.'

export type Choice = { initial?: string; resolve: (contact: string | null | undefined) => void }

export function StartDialog({ choice, finish }: { choice: Choice; finish: Choice['resolve'] }) {
  const [contacts, setContacts] = useState<EscribaContact[]>()
  const [error, setError] = useState(false)
  const [selected, select] = useState<string | null>(choice.initial ?? null)
  const sync = useContext(MedicalContext)?.sync
  useEffect(() => {
    let alive = true
    const load = () => void window.escriba.contacts.list().then(rows => {
      if (alive) setContacts(rows.filter(c => c.status === 'active'))
    }).catch(() => { if (alive) setError(true) })
    load()
    const off = window.escriba.sync.onChanged(load)
    return () => { alive = false; off() }
  }, [])
  const contact = contacts?.find(c => c.id === selected)
  return <MedicalDialog title="Nueva grabación" testId="medical-start" onClose={() => finish(undefined)}>
    <div className="medical-choice">
      <h3>¿Con quién querés sincronizar esta sesión?</h3>
      {error ? <p role="alert">No se pudieron cargar los contactos.</p> : !contacts && <p role="status">Cargando contactos…</p>}
      <Recipients contacts={contacts ?? []} selected={selected} select={select} />
      {!contact && <button className="medical-link" onClick={() => {
        finish(undefined)
        window.yogurt.nav.go('/contacts')
      }}><Plus size={14} />Vincular un contacto</button>}
    </div>
    <div aria-live="polite" className="medical-scope">
      {contact ? <><p>Al terminar la transcripción, {contact.displayName} recibirá esta sesión.</p><p>{scope}</p>
        {sync?.disabled && <p>La sincronización está desactivada. El envío quedará pendiente hasta que la actives.</p>}
        {sync?.error && <p>Sin conexión. Se enviará al reconectar.</p>}
      </> : <p>Podés elegir un contacto durante la grabación o después.</p>}
    </div>
    <div className="medical-actions">
      <button className="escriba-btn escriba-btn-ghost" onClick={() => finish(undefined)}>Cancelar</button>
      <button className="escriba-btn escriba-btn-primary" data-testid="medical-confirm-start" disabled={!!selected && !contact} onClick={() => finish(selected)}>
        <Mic size={15} />{contact ? 'Grabar y sincronizar' : 'Grabar en privado'}
      </button>
    </div>
  </MedicalDialog>
}
