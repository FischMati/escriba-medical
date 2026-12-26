import { useEffect, useState, type ReactNode } from 'react'
import type { EscribaLicenseStatus, EscribaSyncStatus, EscribaVaultStatus } from '../../../escriba/preload'
import { AgentDialog, ProposalDialog } from './AgentAccess'
import { SessionDialog } from './SessionDialog'
import { StartDialog, type Choice } from './SessionStart'
import { LicenseAndVaultModal } from './LicenseModal'
import { SessionDivisionModal } from './SessionDivisionModal'
import { VaultGate } from './VaultGate'
import { MedicalContext, type Panel, type ShareChoice } from './MedicalTools'
import './theme.css'
import './workspace.css'

export function EscribaShell({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<EscribaVaultStatus | null>(null)
  const [holdRecovery, setHoldRecovery] = useState(false)
  const [choice, setChoice] = useState<Choice | null>(null)
  const [panel, setPanel] = useState<Panel | null>(null)
  const [syncStatus, setSyncStatus] = useState<EscribaSyncStatus | null>(null)
  const [license, setLicense] = useState<EscribaLicenseStatus | null>(null)
  // El tema elegido en Ajustes llega por nativeTheme; theme.css lo lee de data-theme.
  useEffect(() => {
    const dark = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => { document.documentElement.dataset.theme = dark.matches ? 'dark' : 'light' }
    apply()
    dark.addEventListener('change', apply)
    return () => dark.removeEventListener('change', apply)
  }, [])

  useEffect(() => {
    const { vault } = window.escriba
    void vault.status().then((st) => {
      setHoldRecovery(!st.exists || !!st.recoveryCode)
      setStatus(st)
    })
    const offReady = vault.onReady(setStatus)
    const offLocked = vault.onLocked((st) => {
      setHoldRecovery(false)
      setPanel(null)
      setSyncStatus(null)
      setLicense(null)
      setStatus(st)
    })
    return () => {
      offReady()
      offLocked()
    }
  }, [])

  const open = !!status?.ready && !status.gateBypassed
  // Sincronización y licencia una vez desbloqueada la bóveda.
  useEffect(() => {
    if (!open) return
    let alive = true
    void window.escriba.sync.status().then((st) => { if (alive) setSyncStatus(st) }).catch(() => {})
    void window.escriba.license.status().then((st) => { if (alive) setLicense(st) }).catch(() => {})
    const offSync = window.escriba.sync.onStatus(setSyncStatus)
    const refresh = () => void window.escriba.sync.now().catch(() => {})
    window.addEventListener('online', refresh)
    window.addEventListener('focus', refresh)
    // Cerrá el diálogo si la navegación reemplaza la sesión que lo abrió.
    const offNav = window.yogurt.nav.onGo((route) =>
      setPanel((panel) => (panel && 'id' in panel && route !== '/note/' + panel.id ? null : panel)))
    return () => {
      alive = false
      window.removeEventListener('online', refresh)
      window.removeEventListener('focus', refresh)
      offSync()
      offNav()
    }
  }, [open])

  // Actividad del usuario -> reinicia contador de auto-bloqueo (throttled a 30s).
  useEffect(() => {
    if (!open) return
    let last = 0
    const ping = () => {
      const now = Date.now()
      if (now - last < 30_000) return
      last = now
      void window.escriba.vault.touch().catch(() => {})
    }
    window.addEventListener('pointerdown', ping, { passive: true })
    window.addEventListener('keydown', ping, { passive: true })
    return () => {
      window.removeEventListener('pointerdown', ping)
      window.removeEventListener('keydown', ping)
    }
  }, [open])

  if (!status) return <div className="escriba-gate" />
  if (status.gateBypassed) return children
  if (!status.ready || !status.unlocked || holdRecovery) {
    return (
      <VaultGate
        status={status}
        onUnlocked={() => {
          setHoldRecovery(false)
          void window.escriba.vault.status().then(setStatus)
        }}
      />
    )
  }

  const close = () => setPanel(null)
  const finish = (answer: ShareChoice) => {
    choice?.resolve(answer)
    setChoice(null)
  }
  const choose = (about: string, initial?: string, resume?: string[]) => new Promise<ShareChoice>(resolve => {
    choice?.resolve(undefined)
    setChoice({ about, initial, resume, resolve })
  })
  return (
    <MedicalContext.Provider value={{ open: setPanel, choose, sync: syncStatus, license }}>
      {children}
      <ProposalDialog />
      {/* El contacto elegido para otra reunión no puede quedar marcado. Si se repite el mismo pedido, por ejemplo con el atajo, sigue como estaba. */}
      {choice && <StartDialog key={JSON.stringify([choice.about, choice.initial])} choice={choice} finish={finish} />}
      {panel?.kind === 'session' && <SessionDialog id={panel.id} voices={panel.voices} close={close} />}
      {panel?.kind === 'antigravity' && <AgentDialog id={panel.id} onClose={close} />}
      {panel?.kind === 'division' && <SessionDivisionModal meetingId={panel.id} initialSeq={panel.seq} onClose={close} />}
      {panel?.kind === 'license' && <LicenseAndVaultModal license={license} onClose={close} onLicenseChange={setLicense} />}
    </MedicalContext.Provider>
  )
}
