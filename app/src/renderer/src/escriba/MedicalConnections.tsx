import { useContext } from 'react'
import { SettingsDisclosure } from '../components/SettingsKit'
import { AgentSetting } from './AgentAccess'
import { MedicalContext } from './MedicalTools'

/** Lo propio de Medical en Ajustes → Conexiones: contactos, envíos cifrados y el acceso por sesión. */
export function MedicalConnections() {
  if (!useContext(MedicalContext)) return null
  return <>
    <div className="settings-group">
      <SettingsDisclosure data-testid="medical-sync-settings" onClick={() => window.yogurt.nav.go('/contacts')}>
        <span className="settings-row-copy">
          <span className="settings-label">Contactos y sincronización</span>
          <span className="settings-description">Administrá invitaciones, contactos y envíos cifrados.</span>
        </span>
      </SettingsDisclosure>
    </div>
    <AgentSetting />
  </>
}
