import { useCallback, useContext, useEffect, useState } from 'react'
import { ChevronRight, Mic, Plus, Users } from '../components/Icons'
import { MedicalContext } from './MedicalTools'
import { contactDetail, useSessionStart } from './SessionStart'
import type { EscribaContact, EscribaInvite } from '../../../escriba/preload'

type Flow =
  | { step: 'choice' }
  | { step: 'join' }
  | { step: 'code'; inviteId: string; code: string }
  | { step: 'requested'; contact: EscribaContact }

function cleanError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  return raw.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/i, '')
}

export function ContactsPage() {
  const syncStatus = useContext(MedicalContext)?.sync
  const start = useSessionStart()
  const [loaded, setLoaded] = useState(false)
  const [query, setQuery] = useState('')
  const [contacts, setContacts] = useState<EscribaContact[]>([])
  const [invites, setInvites] = useState<EscribaInvite[]>([])
  const [flow, setFlow] = useState<Flow | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [label, setLabel] = useState('')
  const [joinCode, setJoinCode] = useState('')
  const [editedUrl, setEditedUrl] = useState<string | null>(null)
  const [relayUrl, setRelayUrl] = useState('')
  const [syncEnabled, setSyncEnabled] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [copied, setCopied] = useState(false)

  const load = useCallback(async () => {
    try {
      const [c, i, st] = await Promise.all([
        window.escriba.contacts.list(),
        window.escriba.contacts.invitesList(),
        window.escriba.sync.settings(),
      ])
      setLoaded(true)
      setContacts(c)
      setInvites(i)
      setRelayUrl(st.relayUrl)
      setSyncEnabled(st.syncEnabled)
    } catch (err) {
      setError(cleanError(err))
    }
  }, [])

  useEffect(() => {
    void load()
    const off = window.escriba.sync.onChanged(() => void load())
    return () => off()
  }, [load])

  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await action()
      await load()
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setBusy(false)
    }
  }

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
      {contacts.length > 5 && !flow && <input className="directory-search" type="search" aria-label="Buscar contacto" placeholder="Buscar contacto" value={query} onChange={e => setQuery(e.target.value)} />}
      {flow && (
        <div className="escriba-list-item escriba-stack">
          {flow.step === 'choice' && (
            <>
              <h3>Vincular un contacto</h3>
              <p className="escriba-muted">Creá una invitación o usá el código que te pasaron.</p>
              <label className="escriba-field">
                <span>Etiqueta opcional</span>
                <input
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="Por ejemplo, Consultorio"
                />
              </label>
              <div className="escriba-row between">
                <button
                  type="button"
                  className="escriba-btn escriba-btn-ghost escriba-btn-sm"
                  disabled={busy}
                  onClick={() => setFlow({ step: 'join' })}
                >
                  Tengo un código
                </button>
                <div className="escriba-row">
                  <button
                    type="button"
                    className="escriba-btn escriba-btn-ghost escriba-btn-sm"
                    onClick={() => setFlow(null)}
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    className="escriba-btn escriba-btn-primary escriba-btn-sm"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        const res = await window.escriba.contacts.inviteCreate(label.trim() || null)
                        setCopied(false)
                        setFlow({ step: 'code', inviteId: res.inviteId, code: res.code })
                      })
                    }
                  >
                    {busy ? 'Creando…' : 'Crear invitación'}
                  </button>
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
                <button
                  type="button"
                  className="escriba-btn escriba-btn-ghost escriba-btn-sm"
                  onClick={() => setFlow(null)}
                >
                  Volver
                </button>
                <button
                  type="button"
                  className="escriba-btn escriba-btn-primary escriba-btn-sm"
                  onClick={() => void navigator.clipboard?.writeText(flow.code).then(() => setCopied(true))}
                >
                  {copied ? 'Código copiado' : 'Copiar código'}
                </button>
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
                  setFlow({ step: 'requested', contact })
                })
              }}
            >
              <h3>Usar un código de invitación</h3>
              <label className="escriba-field">
                <span>Código (20 símbolos)</span>
                <input
                  className="escriba-mono"
                  autoFocus
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value)}
                  placeholder="XXXXX-XXXXX-XXXXX-XXXXX"
                />
              </label>
              <div className="escriba-row between">
                <button
                  type="button"
                  className="escriba-btn escriba-btn-ghost escriba-btn-sm"
                  onClick={() => setFlow({ step: 'choice' })}
                >
                  Volver
                </button>
                <button
                  type="submit"
                  className="escriba-btn escriba-btn-primary escriba-btn-sm"
                  disabled={busy || joinCode.replace(/[^0-9a-z]/gi, '').length !== 20}
                >
                  {busy ? 'Enviando…' : 'Agregar contacto'}
                </button>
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
              <button
                type="button"
                className="escriba-btn escriba-btn-primary escriba-btn-sm"
                onClick={() => setFlow(null)}
              >
                Listo
              </button>
            </>
          )}
        </div>
      )}

      {error && (
        <div className="escriba-alert" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="escriba-notice" role="status">
          {notice}
        </div>
      )}

      {!flow && (
        <>
          {invites.length > 0 && (
            <div className="escriba-stack">
              <h3>Invitaciones pendientes</h3>
              {invites.map((inv) => (
                <div key={inv.inviteId} className="escriba-list-item escriba-row between">
                  <span>{inv.label || 'Invitación'}</span>
                  <div className="escriba-row">
                    <button
                      type="button"
                      className="escriba-btn escriba-btn-ghost escriba-btn-sm"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          const code = await window.escriba.contacts.inviteCode(inv.inviteId)
                          setCopied(false)
                          setFlow({ step: 'code', inviteId: inv.inviteId, code })
                        })
                      }
                    >
                      Ver código
                    </button>
                    <button
                      type="button"
                      className="escriba-btn escriba-btn-danger escriba-btn-sm"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await window.escriba.contacts.inviteCancel(inv.inviteId)
                        })
                      }
                    >
                      Anular
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="directory-list">
            {!loaded && !error && <p role="status">Cargando contactos…</p>}
            {loaded && contacts.length === 0 && <div className="directory-empty">
              <Users size={27} /><h3>Todavía no vinculaste contactos</h3>
              <p>En Agregar contacto podés crear una invitación o ingresar el código que recibiste.</p>
            </div>}
            {query && contacts.length > 5 && !contacts.some(c => c.displayName.toLowerCase().includes(query.toLowerCase())) && <p role="status">No hay coincidencias.</p>}
            {contacts.filter(c => contacts.length <= 5 || c.displayName.toLowerCase().includes(query.toLowerCase())).map((c) => (
              <div key={c.id} className="directory-person">
                <div className="directory-line">
                  <button className="directory-name" aria-expanded={openId === c.id} onClick={() => setOpenId(openId === c.id ? null : c.id)}>
                    <span className="directory-initial">{c.displayName.slice(0,1).toUpperCase()}</span>
                    <span><strong>{c.displayName}</strong><small>{contactDetail(c)}</small></span>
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
                      {c.verified ? (
                        <button
                          type="button"
                          className="escriba-btn escriba-btn-ghost escriba-btn-sm"
                          onClick={() =>
                            void run(async () => {
                              await window.escriba.contacts.verify(c.id, false)
                            })
                          }
                        >
                          Quitar verificación
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="escriba-btn escriba-btn-primary escriba-btn-sm"
                          disabled={c.status !== 'active'}
                          onClick={() =>
                            void run(async () => {
                              await window.escriba.contacts.verify(c.id, true)
                            })
                          }
                        >
                          Los números coinciden
                        </button>
                      )}
                      <button
                        type="button"
                        className="escriba-btn escriba-btn-danger escriba-btn-sm"
                        onClick={() => {
                          if (window.confirm(`¿Desvincular a ${c.displayName}?`)) {
                            void run(async () => {
                              await window.escriba.contacts.delete(c.id)
                            })
                          }
                        }}
                      >
                        Desvincular
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        </>
      )}
      {!flow && (
        <details className="medical-section">
          <summary>
            Sincronización cifrada
            <span>
              {syncStatus?.disabled
                ? 'Desactivada'
                : syncStatus?.error
                  ? 'Revisar sincronización'
                  : syncStatus?.online
                    ? 'Conectada'
                    : 'En espera'}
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
                  checked={syncEnabled}
                  onChange={(e) => {
                    const next = e.target.checked
                    void run(async () => {
                      await window.escriba.sync.setSettings({ syncEnabled: next })
                      setSyncEnabled(next)
                    })
                  }}
                />
                <span>Sincronización de extremo a extremo</span>
              </label>
              <button
                type="button"
                className="escriba-btn escriba-btn-ghost escriba-btn-sm"
                disabled={busy || !syncEnabled}
                onClick={() => void run(async () => { await window.escriba.sync.now() })}
              >
                Sincronizar ahora
              </button>
            </div>
            <div className="escriba-row medical-inputs">
              <input
                aria-label="Dirección del servidor"
                value={editedUrl ?? relayUrl}
                onChange={(e) => setEditedUrl(e.target.value)}
                placeholder="Dirección del servidor"
              />
              <button
                type="button"
                className="escriba-btn escriba-btn-ghost escriba-btn-sm"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await window.escriba.sync.setSettings({ relayUrl: editedUrl ?? relayUrl })
                    setEditedUrl(null)
                    setNotice('Servidor actualizado.')
                  })
                }
              >
                Guardar servidor
              </button>
            </div>
          </div>
        </details>
      )}
    </div></div>
  )
}
