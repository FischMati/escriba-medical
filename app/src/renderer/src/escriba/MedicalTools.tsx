import { createContext, useContext, useState, type ComponentProps } from 'react'
import { Lock, UserRound, Users } from '../components/Icons'
import type { EscribaLicenseStatus, EscribaSyncStatus } from '../../../escriba/preload'

export type ShareChoice = { recipients: string[]; when: 'live' | 'end' } | null | undefined
export type Panel =
  { kind: 'license' } | { kind: 'antigravity'; id: string } | { kind: 'session'; id: string; voices?: boolean } | { kind: 'division'; id: string; seq?: number }
export const MedicalContext = createContext<{
  open: (panel: Panel) => void
  choose: (initial?: string, resume?: string[]) => Promise<ShareChoice>
  sync: EscribaSyncStatus | null
  license: EscribaLicenseStatus | null
} | null>(null)

/** Null outside the unlocked vault, where every screen stays as Yogurt's. */
export const useMedical = () => useContext(MedicalContext)

/** Apagada en Contactos. Hasta la primera vuelta también figura así, pero sin hora: todavía no se sabe. */
export const syncOff = (sync?: EscribaSyncStatus | null) => !!sync?.disabled && !!sync.at

/** Avisa a la nota abierta que cambió con quién se comparte o quién habla. */
export const sessionChanged = () => window.dispatchEvent(new Event('medical:session'))

/** Electron antepone el nombre del canal al error que viene de la bóveda. */
export function cleanError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  return raw.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/i, '')
}

/** Una acción por vez: al empezar limpia los avisos anteriores y, si falla, deja el motivo a la vista. */
export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  async function run(action: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await action()
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, setError, notice, setNotice, run }
}

export function Messages({ error, notice }: { error: string; notice?: string }) {
  return <>
    {error && <div className="escriba-alert" role="alert">{error}</div>}
    {notice && <div className="escriba-notice" role="status">{notice}</div>}
  </>
}

export function SmallButton({ kind, ...props }: { kind: 'primary' | 'ghost' | 'danger' } & ComponentProps<'button'>) {
  return <button type="button" className={`escriba-btn escriba-btn-${kind} escriba-btn-sm`} {...props} />
}

/** Un campo con su nombre arriba. Los hijos van debajo: los requisitos o el error. */
export function Field({ label, onValue, children, ...input }: { label: string; onValue: (value: string) => void } & ComponentProps<'input'>) {
  return (
    <label className="escriba-field">
      <span>{label}</span>
      <input onChange={(e) => onValue(e.target.value)} {...input} />
      {children}
    </label>
  )
}

function pendingLabel(sync: EscribaSyncStatus | null) {
  if (!sync || sync.disabled) return ''
  if (sync.error) return 'Sin conexión'
  return sync.pending ? sync.pending + ' pendientes' : ''
}

export function ContactsLink({ active, navigate }: { active: boolean; navigate: (route: string) => void }) {
  const tools = useContext(MedicalContext)
  if (!tools) return null
  const label = pendingLabel(tools.sync)
  return (
    <button
      className="workspace-nav"
      data-sidebar="menu-button"
      data-testid="medical-contacts"
      aria-current={active ? 'page' : undefined}
      onClick={() => navigate('/contacts')}
    >
      <Users size={16} aria-hidden="true" />
      <span>Contactos</span>
      {label && <span className="medical-status" title={label} aria-label={label} role="img" />}
    </button>
  )
}

export function VaultTools() {
  const tools = useContext(MedicalContext)
  if (!tools) return null
  const { license, open } = tools
  const warning = license && (!license.allowsUse || (license.state === 'trial' && license.daysLeft! <= 5))
  return (
    <div data-testid="escriba-toolbar" className="medical-tools">
      {warning && (
        <p role="status">
          {license.allowsUse
            ? `Prueba gratuita · ${license.daysLeft} días`
            : 'Solo lectura. Activá tu licencia en Cuenta.'}
        </p>
      )}
      <button
        type="button"
        className="workspace-nav"
        aria-haspopup="dialog"
        onClick={() => open({ kind: 'license' })}
      >
        <UserRound size={16} aria-hidden="true" />
        <span>Cuenta</span>
      </button>
      <button
        type="button"
        data-testid="escriba-lock-btn"
        className="workspace-nav"
        onClick={() => void window.escriba.vault.lock()}
      >
        <Lock size={16} aria-hidden="true" />
        <span>Bloquear</span>
      </button>
    </div>
  )
}
