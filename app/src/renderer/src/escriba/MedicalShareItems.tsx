import { Menu } from '@base-ui/react/menu'
import { Lock, Users } from '../components/Icons'
import type { Panel } from './MedicalTools'

/** Ocupa el lugar de los enlaces públicos de Yogurt: una sesión solo sale cifrada hacia un contacto o hacia Antigravity. */
export function MedicalShareItems({ id, open }: { id: string; open: (panel: Panel) => void }) {
  return <>
    <Menu.Item data-testid="medical-share" label="Sincronizar sesión" onClick={() => open({ kind: 'session', id })}>
      <Users size={15} aria-hidden="true" /><span>Sincronizar sesión</span>
    </Menu.Item>
    <Menu.Item data-testid="medical-antigravity" label="Antigravity" onClick={() => open({ kind: 'antigravity', id })}>
      <Lock size={15} aria-hidden="true" /><span>Antigravity</span>
    </Menu.Item>
  </>
}
