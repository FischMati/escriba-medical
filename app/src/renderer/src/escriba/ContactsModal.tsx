import { MedicalDialog } from './MedicalDialog'
import { useCallback, useEffect, useState } from 'react'
import type { SharedSession, EscribaContact, EscribaInvite, EscribaSyncStatus } from '../../../escriba/preload'

type Flow =
  | { step: 'choice' }
  | { step: 'join' }
  | { step: 'code'; inviteId: string; code: string }
  | { step: 'requested'; contact: EscribaContact }

function cleanError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  return raw.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/i, '')
}

export function ContactsModal({
  activeMeetingId,
  syncStatus,
  onClose,
  onSyncNow,
}: {
  activeMeetingId: string | null
  syncStatus: EscribaSyncStatus | null
  onClose: () => void
  onSyncNow: () => void
}) {
  const [session, setSession] = useState<SharedSession | null>(null)
  const [draft, setDraft] = useState<Record<string, string>>({})
  const changes = Object.fromEntries(Object.entries(draft).filter(([key, value]) => value.trim() && key !== value.trim()))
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
      const [c, i, st, selected] = await Promise.all([
        window.escriba.contacts.list(),
        window.escriba.contacts.invitesList(),
        window.escriba.sync.settings(),
        activeMeetingId ? window.escriba.session.details(activeMeetingId) : null,
      ])
      setSession(selected)
      setContacts(c)
      setInvites(i)
      setRelayUrl(st.relayUrl)
      setSyncEnabled(st.syncEnabled)
    } catch (err) {
      setError(cleanError(err))
    }
  }, [activeMeetingId])

  useEffect(() => { setDraft({}) }, [activeMeetingId, session?.revision])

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
    <MedicalDialog title="Contactos" testId="escriba-contacts-modal" onClose={onClose}>
      {!flow && (
        <div className="escriba-row between">
          <p className="escriba-muted">
            {activeMeetingId
              ? session?.contacts.length
                ? 'Ambos pueden corregir las voces de esta sesión. Quien grabó puede cambiar el título compartido.'
                : 'Elegí con quién compartir esta sesión.'
              : 'Vincular un contacto no comparte tus sesiones.'}
          </p>
          <button
            type="button"
            className="escriba-btn escriba-btn-primary escriba-btn-sm"
            disabled={busy}
            onClick={() => {
              setError('')
              setNotice('')
              setFlow({ step: 'choice' })
            }}
          >
            Agregar contacto
          </button>
        </div>
      )}

      {!flow && !!session?.contacts.length && (
        <div className="escriba-row between">
          <span role="status" className="escriba-muted">
            {syncStatus?.disabled ? 'Sincronización desactivada' : syncStatus?.error ? 'Sin conexión'
              : syncStatus?.pending ? 'Envíos pendientes' : syncStatus?.online ? 'Sin envíos pendientes' : 'Conectando…'}
          </span>
          <button className="escriba-btn escriba-btn-ghost escriba-btn-sm" disabled={busy || !syncEnabled}
            onClick={() => void run(async () => { await window.escriba.sync.now() })}>Sincronizar ahora</button>
        </div>
      )}
      {!flow && activeMeetingId && session && session.voices.length > 0 && (
        <details className="medical-section">
          <summary>Corregir voces<span>{session.voices.length} etiquetas</span></summary>
          <form className="escriba-stack medical-sync" onSubmit={e => {
            e.preventDefault()
            void run(async () => {
              await window.escriba.session.voices(activeMeetingId, session.revision, changes)
              setDraft({})
              setNotice(session.contacts.length ? 'Voces guardadas. Revisá la sincronización.' : 'Voces guardadas en esta sesión.')
            })
          }}>
            <p className="escriba-muted">Un cambio se aplica a todos los turnos con esa etiqueta. Usá el mismo nombre para unir dos voces.</p>
            {session.voices.map(({ label, count }) => (
              <label className="escriba-field" key={label}>
                <span>{label} · {count === 1 ? '1 turno' : count + ' turnos'}</span>
                <input maxLength={60} placeholder={label} disabled={busy} value={Object.hasOwn(draft, label) ? draft[label] : ''}
                  onChange={e => setDraft({ ...draft, [label]: e.target.value })} />
              </label>
            ))}
            <button className="escriba-btn escriba-btn-primary escriba-btn-sm" disabled={busy || !Object.keys(changes).length}>
              {session.contacts.length ? 'Guardar y sincronizar voces' : 'Guardar voces'}
            </button>
          </form>
        </details>
      )}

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

          <div className="escriba-stack">
            {contacts.length > 0 && <h3>Contactos vinculados</h3>}
            {contacts.length === 0 && (
              <p className="escriba-muted">Para empezar, creá una invitación o usá un código recibido.</p>
            )}
            {contacts.map((c) => (
              <div key={c.id} className="escriba-list-item escriba-stack">
                <div className="escriba-row between">
                  <button
                    type="button"
                    aria-expanded={openId === c.id}
                    style={{
                      background: 'none',
                      border: 'none',
                      textAlign: 'left',
                      flex: 1,
                      fontWeight: 600,
                      color: 'inherit',
                      cursor: 'pointer',
                    }}
                    onClick={() => setOpenId(openId === c.id ? null : c.id)}
                  >
                    {c.displayName}
                  </button>
                  <span className={`escriba-chip ${c.status === 'active' && c.verified ? 'ok' : 'warn'}`}>
                    {c.status === 'pending' ? 'Pendiente' : c.verified ? 'Verificado' : 'Sin verificar'}
                  </span>
                  {session?.contacts.includes(c.id) && <span className="escriba-chip ok">Sesión vinculada</span>}
                  {activeMeetingId && session?.mine && !session.contacts.includes(c.id) && c.status === 'active' && (
                    <button
                      type="button"
                      className="escriba-btn escriba-btn-primary escriba-btn-sm"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await window.escriba.contacts.shareMeeting(activeMeetingId, [c.id])
                          setNotice(`Sesión vinculada con ${c.displayName}. Revisá el estado de sincronización.`)
                        })
                      }
                    >
                      Compartir esta sesión
                    </button>
                  )}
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
                : syncStatus?.online
                  ? 'Conectada'
                  : syncStatus?.error
                    ? 'Sin conexión'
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
                    setSyncEnabled(next)
                    void run(async () => {
                      await window.escriba.sync.setSettings({ syncEnabled: next })
                    })
                  }}
                />
                <span>Sincronización de extremo a extremo</span>
              </label>
              {!session?.contacts.length && <button
                type="button"
                className="escriba-btn escriba-btn-ghost escriba-btn-sm"
                disabled={busy || !syncEnabled}
                onClick={onSyncNow}
              >
                Sincronizar ahora
              </button>}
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
    </MedicalDialog>
  )
}
