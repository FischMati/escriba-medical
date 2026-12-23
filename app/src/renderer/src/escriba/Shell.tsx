import type { ShareChoice } from './MedicalTools'
import { useEffect, useState, type ReactNode } from 'react'
import type { EscribaLicenseStatus, EscribaSyncStatus, EscribaVaultStatus } from '../../../escriba/preload'
import { AgentDialog, ProposalDialog } from './AgentAccess'
import { SessionDialog } from './SessionDialog'
import { StartDialog, type Choice } from './SessionStart'
import { LicenseAndVaultModal } from './LicenseModal'
import { SessionDivisionModal } from './SessionDivisionModal'
import { VaultGate } from './VaultGate'
import { MedicalContext, type Panel } from './MedicalTools'
import './theme.css'
import './workspace.css'

export function EscribaShell({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<EscribaVaultStatus | null>(null)
  const [holdRecovery, setHoldRecovery] = useState(false)
  const [choice, setChoice] = useState<Choice | null>(null)
  const [panel, setPanel] = useState<Panel | null>(null)
  const [syncStatus, setSyncStatus] = useState<EscribaSyncStatus | null>(null)
  const [license, setLicense] = useState<EscribaLicenseStatus | null>(null)
  // Sincroniza data-theme con la preferencia de Escriba (oscuro por defecto) y cambios de nativeTheme.
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = (mode: 'dark' | 'light' | 'system') => {
      document.documentElement.dataset.theme = mode === 'system' ? (mq.matches ? 'dark' : 'light') : mode
    }
    void window.yogurt?.settings
      ?.get?.()
      .then((s) => apply(s.theme ?? 'dark'))
      .catch(() => apply('dark'))
    const onChange = () => {
      document.documentElement.dataset.theme = mq.matches ? 'dark' : 'light'
    }
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    let alive = true
    const api = window.escriba?.vault
    if (!api) {
      setStatus({
        exists: true,
        unlocked: true,
        hasLegacy: false,
        gateBypassed: true,
        ready: true,
      })
      return
    }
    void api.status().then((st) => {
      if (!alive) return
      if (!st.exists && !st.gateBypassed) setHoldRecovery(true)
      setStatus(st)
    })
    const offReady = api.onReady((st) => {
      if (alive) setStatus(st)
    })
    const offLocked = api.onLocked((st) => {
      if (alive) {
        setHoldRecovery(false)
        setPanel(null)
        setSyncStatus(null)
        setLicense(null)
        setStatus(st)
      }
    })
    return () => {
      alive = false
      offReady()
      offLocked()
    }
  }, [])

  // Sincronización y licencia una vez desbloqueada la bóveda.
  useEffect(() => {
    if (!status?.ready || status.gateBypassed || !window.escriba) return
    let alive = true
    void window.escriba.sync
      .status()
      .then((st) => {
        if (alive) setSyncStatus(st)
      })
      .catch(() => {})
    void window.escriba.license
      .status()
      .then((st) => {
        if (alive) setLicense(st)
      })
      .catch(() => {})
    const offSync = window.escriba.sync.onStatus((st) => {
      if (alive) setSyncStatus(st)
    })
    const refresh = () => { if (alive) void window.escriba.sync.now().catch(() => {}) }
    window.addEventListener('online', refresh)
    window.addEventListener('focus', refresh)
    // Cerrá el diálogo si la navegación reemplaza la sesión que lo abrió.
    const offNav = window.yogurt.nav.onGo((route) => {
      if (alive)
        setPanel((panel) => (panel && 'id' in panel && panel.id && route !== '/note/' + panel.id ? null : panel))
    })
    return () => {
      alive = false
      window.removeEventListener('online', refresh)
      window.removeEventListener('focus', refresh)
      offSync()
      offNav?.()
    }
  }, [status?.ready, status?.gateBypassed])

  // Actividad del usuario -> reinicia contador de auto-bloqueo (throttled a 30s).
  useEffect(() => {
    const api = window.escriba?.vault
    if (!api || !status?.ready || status.gateBypassed) return
    let last = 0
    const ping = () => {
      const now = Date.now()
      if (now - last < 30_000) return
      last = now
      void api.touch().catch(() => {})
    }
    window.addEventListener('pointerdown', ping, { passive: true })
    window.addEventListener('keydown', ping, { passive: true })
    return () => {
      window.removeEventListener('pointerdown', ping)
      window.removeEventListener('keydown', ping)
    }
  }, [status?.ready, status?.gateBypassed])

  if (!status) {
    return <div className="escriba-gate" />
  }

  if (!status.gateBypassed && (!status.ready || !status.unlocked || holdRecovery)) {
    return (
      <VaultGate
        status={status}
        onUnlocked={() => {
          setHoldRecovery(false)
          void window.escriba?.vault.status().then((st) => setStatus(st))
        }}
      />
    )
  }

  if (status.gateBypassed) return children
  const close = () => setPanel(null)
  const finish = (answer: ShareChoice) => {
    choice?.resolve(answer)
    setChoice(null)
  }
  const choose = (initial?: string, resume?: string[]) => new Promise<ShareChoice>(resolve => {
    choice?.resolve(undefined)
    setChoice({ initial, resume, resolve })
  })
  return (
    <MedicalContext.Provider value={{ open: setPanel, choose, sync: syncStatus, license }}>
      {children}
      <ProposalDialog />
      {choice && <StartDialog choice={choice} finish={finish} />}
      {panel?.kind === 'session' && <SessionDialog id={panel.id} voices={panel.voices} close={close} />}
      {panel?.kind === 'antigravity' && <AgentDialog id={panel.id} onClose={close} />}
      {panel?.kind === 'division' && (
        <SessionDivisionModal
          meetingId={panel.id}
          initialSeq={panel.seq}
          onClose={close}
          onSplitDone={(childId) => {
            close()
            window.yogurt.nav.go(`/note/${childId}`)
          }}
        />
      )}
      {panel?.kind === 'license' && <LicenseAndVaultModal license={license} onClose={close} onLicenseChange={setLicense} />}
    </MedicalContext.Provider>
  )
}
