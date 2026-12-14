import { createContext, useContext } from 'react'
import { Lock, UserRound, Users } from '../components/Icons'
import type { EscribaLicenseStatus, EscribaSyncStatus } from '../../../escriba/preload'

export type Panel =
  { kind: 'license' } | { kind: 'antigravity'; id: string } | { kind: 'contacts'; id: string | null } | { kind: 'division'; id: string }
export const MedicalContext = createContext<{
  open: (panel: Panel) => void
  sync: EscribaSyncStatus | null
  license: EscribaLicenseStatus | null
} | null>(null)

export function ContactsLink({ noteId }: { noteId: string | null }) {
  const tools = useContext(MedicalContext)
  if (!tools) return null
  const { open, sync } = tools
  const label =
    !sync || sync.disabled ? '' : sync.error ? 'Sin conexión' : sync.pending ? sync.pending + ' pendientes' : ''
  return (
    <button
      className="workspace-nav"
      data-sidebar="menu-button"
      data-testid="medical-contacts"
      aria-haspopup="dialog"
      onClick={() => open({ kind: 'contacts', id: noteId })}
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
  const warning = license && (!license.allowsUse || (license.state === 'trial' && (license.daysLeft ?? 99) <= 5))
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
