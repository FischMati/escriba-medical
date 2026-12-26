import { useContext, useEffect, useState } from 'react'
import { ChevronRight, Mic, Plus, Users } from '../components/Icons'
import { errorText } from '../errorText'
import { Field, MedicalContext, Messages, SmallButton, useAction } from './MedicalTools'
import { ContactSummary, useSessionStart } from './SessionStart'
import type { EscribaContact, EscribaInvite, EscribaSyncStatus } from '../../../escriba/preload'

type Flow =
  | { step: 'choice' }
  | { step: 'join' }
  | { step: 'code'; code: string }
  | { step: 'requested'; contact: EscribaContact }

function syncLabel(sync?: EscribaSyncStatus | null) {
  if (sync?.disabled) return 'Desactivada'
  if (sync?.error) return 'Revisar sincronización'
  return sync?.online ? 'Conectada' : 'En espera'
}

export function ContactsPage() {
  const syncStatus = useContext(MedicalContext)?.sync
  const start = useSessionStart()
  const [query, setQuery] = useState('')
  const [contacts, setContacts] = useState<EscribaContact[]>()
  const [invites, setInvites] = useState<EscribaInvite[]>([])
  const [flow, setFlow] = useState<Flow | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [label, setLabel] = useState('')
  const [joinCode, setJoinCode] = useState('')
  const [editedUrl, setEditedUrl] = useState<string | null>(null)
  const [settings, setSettings] = useState({ syncEnabled: true, relayUrl: '' })
  const { busy, error, setError, notice, setNotice, run: act } = useAction()
  const [copied, setCopied] = useState(false)

  async function load() {
    // Primero los ajustes: si un contacto no se puede leer, igual se ve lo que quedó guardado.
    setSettings(await window.escriba.sync.settings())
    const [c, i] = await Promise.all([window.escriba.contacts.list(), window.escriba.contacts.invitesList()])
    setContacts(c)
    setInvites(i)
  }

  useEffect(() => {
    const refresh = () => void load().catch(err => setError(errorText(err)))
    refresh()
    return window.escriba.sync.onChanged(refresh)
  }, [])

  const run = (action: () => Promise<unknown>) => act(async () => {
    await action()
    await load()
  })
  const searchable = !!contacts && contacts.length > 5
  const shown = searchable ? contacts.filter(c => c.displayName.toLowerCase().includes(query.toLowerCase())) : contacts ?? []

  return (
    <div className="native-home no-agenda"><div className="native-library medical-directory" data-testid="escriba-contacts-page">
      <div className="library-page-heading justify-between">
        <h1>Contactos</h1>
        {!flow && <button className="workspace-button primary" disabled={busy} onClick={() => {
          setError('')
          setNotice('')
          setFlow({ step: 'choice' })
        }}><Plus size={15} />Agregar contacto</button>}
      </div>
      {!flow && <p className="directory-intro">Al grabar, elegí si querés compartir la transcripción en vivo o al terminar. Vincular un contacto deja tus otras sesiones privadas.</p>}
      {searchable && !flow && <input className="directory-search" type="search" aria-label="Buscar contacto" placeholder="Buscar contacto" value={query} onChange={e => setQuery(e.target.value)} />}
      {flow && (
        <div className="escriba-list-item escriba-stack">
          {flow.step === 'choice' && (
            <>
              <h3>Vincular un contacto</h3>
              <p className="escriba-muted">Creá una invitación o usá el código que te pasaron.</p>
              <Field label="Etiqueta opcional" value={label} onValue={setLabel} placeholder="Por ejemplo, Consultorio" />
              <div className="escriba-row between">
                <SmallButton kind="ghost" disabled={busy} onClick={() => setFlow({ step: 'join' })}>Tengo un código</SmallButton>
                <div className="escriba-row">
                  <SmallButton kind="ghost" onClick={() => setFlow(null)}>Cancelar</SmallButton>
                  <SmallButton kind="primary" disabled={busy} onClick={() => void run(async () => {
                    const res = await window.escriba.contacts.inviteCreate(label.trim() || null)
                    setCopied(false)
                    // Quien canceló mientras esperaba la encuentra en Invitaciones pendientes.
                    setFlow(now => now?.step === 'choice' ? { step: 'code', code: res.code } : now)
                  })}>
                    {busy ? 'Creando…' : 'Crear invitación'}
                  </SmallButton>
                </div>
              </div>
            </>
          )}

          {flow.step === 'code' && (
            <>
              <h3>Compartí tu código de un solo uso</h3>
              <p className="escriba-muted">
                Pasalo por privado. La otra persona lo ingresa en Contactos → Agregar contacto → Tengo un código.
              </p>
              <div className="escriba-recovery-code">{flow.code}</div>
              <div className="escriba-row between">
                <SmallButton kind="ghost" onClick={() => setFlow(null)}>Volver</SmallButton>
                <SmallButton kind="primary" onClick={() => void navigator.clipboard?.writeText(flow.code).then(() => setCopied(true))}>
                  {copied ? 'Código copiado' : 'Copiar código'}
                </SmallButton>
              </div>
            </>
          )}

          {flow.step === 'join' && (
            <form
              className="escriba-stack"
              onSubmit={(e) => {
                e.preventDefault()
                void run(async () => {
                  const contact = await window.escriba.contacts.inviteJoin(joinCode.trim())
                  setFlow(now => now?.step === 'join' ? { step: 'requested', contact } : now)
                })
              }}
            >
              <h3>Usar un código de invitación</h3>
              <Field label="Código (20 símbolos)" className="escriba-mono" autoFocus value={joinCode} onValue={setJoinCode}
                placeholder="XXXXX-XXXXX-XXXXX-XXXXX" />
              <div className="escriba-row between">
                <SmallButton kind="ghost" onClick={() => setFlow({ step: 'choice' })}>Volver</SmallButton>
                <SmallButton kind="primary" type="submit" disabled={busy || joinCode.replace(/[^0-9a-z]/gi, '').length !== 20}>
                  {busy ? 'Enviando…' : 'Agregar contacto'}
                </SmallButton>
              </div>
            </form>
          )}

          {flow.step === 'requested' && (
            <>
              <h3>{flow.contact.status === 'active' ? 'Contacto agregado' : 'Solicitud enviada'}</h3>
              <p className="escriba-muted">
                {flow.contact.status === 'active'
                  ? `${flow.contact.displayName} ya está en tus contactos.`
                  : `Esperando confirmación del equipo de ${flow.contact.displayName}.`}
              </p>
              <SmallButton kind="primary" onClick={() => setFlow(null)}>Listo</SmallButton>
            </>
          )}
        </div>
      )}

      <Messages error={error} notice={notice} />

      {!flow && (
        <>
          {invites.length > 0 && (
            <div className="escriba-stack">
              <h3>Invitaciones pendientes</h3>
              {invites.map((inv) => (
                <div key={inv.inviteId} className="escriba-list-item escriba-row between">
                  <span>{inv.label || 'Invitación'}</span>
                  <div className="escriba-row">
                    <SmallButton kind="ghost" disabled={busy} onClick={() => void run(async () => {
                      const code = await window.escriba.contacts.inviteCode(inv.inviteId)
                      setCopied(false)
                      setFlow({ step: 'code', code })
                    })}>
                      Ver código
                    </SmallButton>
                    <SmallButton kind="danger" disabled={busy} onClick={() => void run(() => window.escriba.contacts.inviteCancel(inv.inviteId))}>
                      Anular
                    </SmallButton>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="directory-list">
            {!contacts && !error && <p role="status">Cargando contactos…</p>}
            {contacts?.length === 0 && <div className="directory-empty">
              <Users size={27} /><h3>Todavía no vinculaste contactos</h3>
              <p>En Agregar contacto podés crear una invitación o ingresar el código que recibiste.</p>
            </div>}
            {searchable && !shown.length && <p role="status">No hay coincidencias.</p>}
            {shown.map((c) => (
              <div key={c.id} className="directory-person">
                <div className="directory-line">
                  <button className="directory-name" aria-expanded={openId === c.id} onClick={() => setOpenId(openId === c.id ? null : c.id)}>
                    <ContactSummary contact={c} />
                    <ChevronRight size={15} />
                  </button>
                  {c.status === 'active' && <button className="workspace-button" disabled={busy} onClick={() => void run(async () => {
                    const result = await start(null, undefined, c.id)
                    if (result && 'error' in result) throw new Error('No se pudo iniciar la grabación. Volvé a intentarlo.')
                  })}>
                    <Mic size={14} />Grabar
                  </button>}
                </div>
                {openId === c.id && (
                  <div className="escriba-stack">
                    <p className="escriba-muted">Comparen el número de seguridad en persona o por llamada.</p>
                    <div className="escriba-safety">
                      {c.safetyNumber.split(' ').map((grp, i) => (
                        <span key={i}>{grp}</span>
                      ))}
                    </div>
                    <div className="escriba-row between">
                      <SmallButton kind={c.verified ? 'ghost' : 'primary'} disabled={!c.verified && c.status !== 'active'}
                        onClick={() => void run(() => window.escriba.contacts.verify(c.id, !c.verified))}>
                        {c.verified ? 'Quitar verificación' : 'Los números coinciden'}
                      </SmallButton>
                      <SmallButton kind="danger" onClick={() => {
                        if (window.confirm(`¿Desvincular a ${c.displayName}?`)) void run(() => window.escriba.contacts.delete(c.id))
                      }}>
                        Desvincular
                      </SmallButton>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
          <details className="medical-section">
            <summary>
              Sincronización cifrada
              <span>
                {syncLabel(syncStatus)}
                {syncStatus?.pending ? ` · ${syncStatus.pending} pendientes` : ''}
              </span>
            </summary>
            {syncStatus?.error && <p className="escriba-error-inline">{syncStatus.error}</p>}
            <div className="escriba-stack medical-sync">
              <div className="escriba-row between">
                <label className="escriba-check">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={settings.syncEnabled}
                    onChange={(e) => {
                      const next = e.target.checked
                      void run(() => window.escriba.sync.setSettings({ syncEnabled: next }))
                    }}
                  />
                  <span>Sincronización de extremo a extremo</span>
                </label>
                <SmallButton kind="ghost" disabled={busy || !settings.syncEnabled} onClick={() => void run(() => window.escriba.sync.now())}>
                  Sincronizar ahora
                </SmallButton>
              </div>
              <div className="escriba-row medical-inputs">
                <input
                  aria-label="Dirección del servidor"
                  value={editedUrl ?? settings.relayUrl}
                  onChange={(e) => setEditedUrl(e.target.value)}
                  placeholder="Dirección del servidor"
                />
                <SmallButton kind="ghost" disabled={busy} onClick={() => void run(async () => {
                  await window.escriba.sync.setSettings({ relayUrl: editedUrl ?? settings.relayUrl })
                  setEditedUrl(null)
                  setNotice('Servidor actualizado.')
                })}>
                  Guardar servidor
                </SmallButton>
              </div>
            </div>
          </details>
        </>
      )}
    </div></div>
  )
}
