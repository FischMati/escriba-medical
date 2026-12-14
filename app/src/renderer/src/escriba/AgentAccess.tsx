import { useCallback, useEffect, useState } from 'react'
import type { McpAction, McpStatus } from '../../../escriba/preload'
import { MedicalDialog } from './MedicalDialog'

function useAccess(id?: string) {
  const [status, setStatus] = useState<McpStatus>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const run = useCallback(async (action: McpAction, reviewed?: string) => {
    setBusy(true)
    setError('')
    try { setStatus(await window.escriba.medicalMcp(action, id, reviewed)) }
    catch { setError(action === 'allow' ? 'La sesión cambió. Volvé a abrir la vista previa.' : 'No se pudo conectar. Revisá mcp_config.json en Antigravity.') }
    finally { setBusy(false) }
  }, [id])
  useEffect(() => { void run('status') }, [run])
  return { status, error, busy, run }
}

export function AgentSetting() {
  const { status, error, busy, run } = useAccess()
  return (
    <div className="settings-group">
      <div className="settings-row">
        <div className="settings-row-copy">
          <p className="settings-label">Antigravity · MCP de solo lectura</p>
          <p className="settings-description">
            {status?.installed
              ? 'Conector instalado. Si no aparece, reiniciá Antigravity. Desde Compartir elegí qué sesión revisar.'
              : 'Instalá el conector para compartir temas y frases por voz. Tus sesiones siguen privadas hasta que autorices una vista previa.'}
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

export function AgentDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { status, error, busy, run } = useAccess(id)
  return (
    <MedicalDialog title="Compartir con Antigravity" testId="medical-agent-dialog" onClose={onClose}>
      {!status?.installed ? <>
        <p>El conector MCP permite leer solo la vista que apruebes. Instalarlo no comparte la sesión.</p>
        <button disabled={busy} className="escriba-btn escriba-btn-primary" onClick={() => void run('install')}>Instalar en Antigravity</button>
      </> : !status.text ? <p>No hay temas para mostrar. Solo se pueden compartir sesiones terminadas con temas reconocidos.</p> : <>
        <p className="escriba-muted">El agente recibe solo esta vista, sin nombres, fechas, audio ni transcripción completa. Si el contexto permite reconocer a alguien, no la compartas.</p>
        <div data-testid="medical-agent-preview" className="escriba-list-item" style={{ whiteSpace: 'pre-line', lineHeight: 1.55 }}>{status.text}</div>
        <p role="status">{status.allowed ? 'Acceso activo hasta que bloquees la bóveda.' : status.sharing
          ? 'Esta vista reemplazará la que ya compartís.' : 'Acceso temporal hasta que bloquees la bóveda.'}</p>
        <p className="escriba-muted">Antigravity puede enviar esta vista a su proveedor y conservar las respuestas. Quitar el acceso impide nuevas lecturas.</p>
        <div className="escriba-row between">
          <button className="escriba-btn escriba-btn-ghost" onClick={onClose}>Cerrar</button>
          <button disabled={busy} className="escriba-btn escriba-btn-primary" data-testid="medical-grant"
            onClick={() => void run(status.allowed ? 'revoke' : 'allow', status.text ?? undefined)}>
            {status.allowed ? 'Quitar acceso' : 'Permitir lectura'}
          </button>
        </div>
      </>}
      {error && <p role="alert" className="escriba-error-inline">{error}</p>}
    </MedicalDialog>
  )
}
