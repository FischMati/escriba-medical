import { useCallback, useEffect, useRef, useState } from 'react'
import type { McpAction, McpProposal, McpReview, McpStatus, EscribaApi } from '../../../escriba/preload'
import { needsVoiceName } from '../../../escriba/voiceLabels'
import { VoiceFields } from './SessionDialog'
import { MedicalDialog } from './MedicalDialog'
import { sessionChanged } from './MedicalTools'

function useAccess(id?: string) {
  const [status, setStatus] = useState<McpStatus>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const latest = useRef(0)
  const run = useCallback(async (action: McpAction, reviewed?: string, review?: McpReview) => {
    const request = ++latest.current
    setBusy(true)
    setError('')
    try {
      const result = await window.escriba.medicalMcp(action, id, reviewed, review)
      if (request === latest.current) setStatus(result)
      return result
    }
    catch { if (request === latest.current) setError(action === 'allow' ? 'La sesión cambió. Volvé a abrir la vista previa.' : 'No se pudo conectar. Revisá mcp_config.json en Antigravity.') }
    finally { if (request === latest.current) setBusy(false) }
  }, [id])
  useEffect(() => {
    const refresh = () => { void run('status') }
    refresh()
    window.addEventListener('medical:proposal-decided', refresh)
    return () => window.removeEventListener('medical:proposal-decided', refresh)
  }, [run])
  return { status, error, busy, run }
}

export function AgentSetting() {
  const { status, error, busy, run } = useAccess()
  return (
    <div className="settings-group">
      <div className="settings-row">
        <div className="settings-row-copy">
          <p className="settings-label">Antigravity · Acceso por sesión</p>
          <p className="settings-description">
            {status?.installed
              ? 'Conector instalado. Si no aparece, reiniciá Antigravity. Desde Compartir elegí qué sesión revisar.'
              : 'Desde Compartir podés autorizar la lectura del título, el resumen y la transcripción completa. Podés dejar las voces sin nombre.'}
          </p>
          {error && <p role="alert" className="escriba-error-inline">{error}</p>}
        </div>
        <button data-testid="medical-install-mcp" disabled={busy} className="workspace-button settings-action"
          onClick={() => void run(status?.installed ? 'remove' : 'install')}>
          {status?.installed ? 'Desinstalar' : 'Instalar en Antigravity'}
        </button>
      </div>
      {status?.sharing && <div className="settings-row">
        <p className="settings-description">Una sesión está disponible hasta que bloquees la bóveda.</p>
        <button disabled={busy} className="ghost-btn settings-action" onClick={() => void run('revoke')}>Quitar acceso</button>
      </div>}
    </div>
  )
}

type Review = NonNullable<Awaited<ReturnType<EscribaApi['session']['review']>>>

function ConfirmVoices({ id, suggestions, preview, otherNames, setOtherNames }: {
  id: string; suggestions: string[]; preview: (revision: number) => Promise<McpStatus | undefined>
  otherNames: string[]; setOtherNames: (names: string[]) => void
}) {
  const [review, setReview] = useState<Review>()
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    void window.escriba.session.review(id).then(data => {
      if (!active) return
      if (!data?.voices.length) { setError('La sesión no tiene voces para revisar.'); return }
      setReview(data)
      setDraft(Object.fromEntries(data.voices.map(({ label }) => [label, needsVoiceName(label) ? '' : label])))
    }).catch(() => { if (active) setError('No se pudieron cargar las voces. Volvé a abrir la sesión.') })
    return () => { active = false }
  }, [id])
  const changes = Object.fromEntries(Object.entries(draft).filter(([label, name]) => name.trim() && label !== name.trim()))
  const changed = Object.keys(changes).length > 0
  const valid = (name: string) => /\p{L}/u.test(name) && !needsVoiceName(name)
  async function confirm() {
    if (!review || saving) return
    setSaving(true)
    setError('')
    try {
      const revision = changed ? await window.escriba.session.voices(id, review.revision, changes) : review.revision
      if (changed) sessionChanged()
      const result = await preview(revision)
      if (!result?.text) setError('No se pudo verificar la transcripción. Volvé a abrir la sesión para revisar los nombres.')
    } catch {
      setError('No se pudieron guardar los nombres. Revisalos y, si cambió la sesión, volvé a abrirla.')
    } finally { setSaving(false) }
  }
  if (!review) return <p role="status">{error || 'Buscando las voces…'}</p>
  return <>
    <p>Podés continuar sin asignar nombres. Si nombrás una voz, se actualizan todas sus intervenciones{review.shared && ' y se sincronizan con quienes comparten la sesión'}.</p>
    {review.voices.some(v => v.count > 1 && needsVoiceName(v.label)) &&
      <p className="escriba-muted">Para ocultar un nombre sin asignarlo a una voz, agregalo abajo. Los nombres sin indicar pueden quedar en el texto.</p>}
    <VoiceFields voices={review.voices} rows={review.rows} draft={draft} update={setDraft} suggestions={suggestions} disabled={saving} />
    {!!otherNames.length && <p className="escriba-muted">Estos nombres adicionales solo se reemplazan en la vista para Antigravity.</p>}
    {otherNames.map((name, i) => <div key={i} className="escriba-row">
      <label className="escriba-field">Otro nombre o apodo del participante
        <input value={name} disabled={saving} maxLength={60} autoComplete="off" spellCheck={false}
          onChange={e => setOtherNames(otherNames.map((n, j) => i === j ? e.target.value : n))} />
      </label>
      <button disabled={saving} className="medical-link" onClick={() => setOtherNames(otherNames.filter((_, j) => i !== j))}>Quitar</button>
    </div>)}
    <div><button disabled={saving || otherNames.length >= 100} className="medical-link"
      onClick={() => setOtherNames([...otherNames, ''])}>+ Agregar otro nombre o apodo para ocultar</button></div>
    {error && <p role="alert" className="escriba-error-inline">{error}</p>}
    <button className="escriba-btn escriba-btn-primary" data-testid="medical-confirm-voices"
      disabled={saving || !Object.values(draft).every(value => !value.trim() || valid(value)) || !otherNames.every(valid)} onClick={() => void confirm()}>
      {changed ? 'Guardar nombres y ver vista previa' : 'Ver vista previa'}
    </button>
  </>
}

export function AgentDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { status, error, busy, run } = useAccess(id)
  const [editing, setEditing] = useState(false)
  const [otherNames, setOtherNames] = useState<string[]>([])
  function content() {
    if (!status && !error) return <p>Preparando la sesión…</p>
    if (!status?.installed) return <>
      <p>Antigravity podrá leer el título, el resumen y la transcripción completa cuando autorices la sesión. Instalar el conector mantiene tus sesiones privadas.</p>
      <button disabled={busy} className="escriba-btn escriba-btn-primary" onClick={() => void run('install')}>Instalar en Antigravity</button>
    </>
    if (!status.available) return <p>Elegí una sesión terminada que tenga una transcripción.</p>
    if (!status.text) return <ConfirmVoices id={id} suggestions={status.suggestions} otherNames={otherNames} setOtherNames={setOtherNames}
      preview={revision => run('preview', undefined, { revision, otherNames })} />
    let access = 'El acceso termina cuando bloqueás la bóveda o lo quitás.'
    if (status.allowed) access = 'Acceso activo. Si bloqueás la bóveda o quitás el acceso, Antigravity ya no podrá volver a leer esta sesión.'
    else if (status.sharing) access = 'Si autorizás esta sesión, Antigravity pierde el acceso a la anterior.'
    const allowLabel = editing ? 'Permitir lectura y propuestas' : 'Permitir lectura'
    return <>
      <p>Solo se ocultan los nombres que identificaste. Revisá si quedó algún nombre o apodo en el título, el resumen o la transcripción.</p>
      <div>
        <h3>Lo que puede leer Antigravity</h3>
        <div tabIndex={0} data-testid="medical-agent-preview" className="medical-mcp-preview">{status.text}</div>
      </div>
      <p className="escriba-muted">El audio y «Mis notas» quedan fuera. Antigravity puede enviar el texto a su proveedor y conservarlo.</p>
      {!status.allowed ? <div>
        <label className="escriba-row">
          <input type="checkbox" checked={editing} disabled={busy} onChange={event => setEditing(event.target.checked)} />
          Permitir que Antigravity proponga cambios de voces y texto
        </label>
        <p className="escriba-muted">Vas a revisar cada propuesta acá antes de guardarla y sincronizarla. Solo quien grabó puede corregir el texto.</p>
      </div> : status.editable && <p>Podés revisar y aprobar propuestas de Antigravity en Escriba.</p>}
      <p role="status">{access}</p>
      <div className="escriba-row between">
        {status.allowed ? <button className="escriba-btn escriba-btn-ghost" onClick={onClose}>Cerrar</button> :
          <button className="escriba-btn escriba-btn-ghost" disabled={busy} onClick={() => void run('status')}>Revisar nombres</button>}
        <button disabled={busy} className="escriba-btn escriba-btn-primary" data-testid="medical-grant"
          onClick={() => status.allowed ? void run('revoke') : void run('allow', status.text!, { ...status.review!, edit: editing })}>
          {status.allowed ? 'Quitar acceso' : allowLabel}
        </button>
      </div>
    </>
  }

  return (
    <MedicalDialog title="Compartir con Antigravity" testId="medical-agent-dialog" onClose={onClose}>
      {content()}
      {error && <p role="alert" className="escriba-error-inline">{error}</p>}
    </MedicalDialog>
  )
}

export function ProposalDialog() {
  const [value, setValue] = useState<McpProposal | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => window.escriba.onProposal(v => { setFailed(false); setValue(v) }), [])
  if (!value) return null
  async function decide(accept: boolean) {
    if (!value || busy) return
    if (failed) { setValue(null); return }
    setBusy(true)
    try {
      const ok = await window.escriba.decideProposal(value.token, accept)
      if (ok || !accept) setValue(null)
      else setFailed(true)
      window.dispatchEvent(new Event('medical:proposal-decided'))
      if (ok && accept) sessionChanged()
    } catch { setFailed(true) }
    finally { setBusy(false) }
  }
  const n = value.changes.length
  return <MedicalDialog title="Revisá la propuesta de Antigravity" testId="medical-proposal" onClose={() => void decide(false)}>
    <p>{value.title} · {n === 1 ? '1 intervención' : n + ' intervenciones'}</p>
    {failed ? <p role="alert">La propuesta ya no está disponible. Revisá la sesión antes de volver a intentarlo.</p> : <>
      <div className="medical-mcp-preview" tabIndex={0}>
        {value.changes.map(change => <div className="medical-proposal-change" key={change.turn}>
          <strong>Intervención {change.turn}</strong>
          <p>{change.context}</p>
          <p><b>Antes</b>　{change.before}</p>
          <p><b>Después</b>　{change.after}</p>
        </div>)}
      </div>
      <p>{value.shared ? 'Si aceptás, el cambio se sincroniza con quienes comparten esta sesión.' : 'Si aceptás, el cambio se guarda en tu bóveda.'}</p>
    </>}
    <div className="escriba-row between">
      <button disabled={busy} className="escriba-btn escriba-btn-ghost" onClick={() => void decide(false)}>{failed ? 'Cerrar' : 'Rechazar'}</button>
      {!failed && <button disabled={busy} className="escriba-btn escriba-btn-primary" onClick={() => void decide(true)}>
        {value.shared ? 'Guardar y sincronizar' : 'Guardar cambios'}
      </button>}
    </div>
  </MedicalDialog>
}
