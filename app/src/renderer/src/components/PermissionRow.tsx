import type { Access, PermissionKind } from '../../../shared/types'
import { settingsPage } from '../../../shared/platform'
import { t } from '../../../shared/i18n'
import { osWords } from '../keys'
import { permissionCopy } from '../permissionCopy'
import { ExternalLink } from './Icons'
import { SettingsActions, SettingsStatus } from './SettingsKit'

export function PermissionRow({ kind, status, onAsk }: { kind: PermissionKind; status?: Access; onAsk(): void }) {
  const c = permissionCopy(kind)
  const ask = status === 'unknown' && kind !== 'accessibility'
  const turnOn = ask || status === 'denied' && kind !== 'accessibility' && kind !== 'notifications'
  const granted = status === 'granted'
  return (
    <li data-testid="permission-row" data-kind={kind} data-status={status ?? ''} className="settings-row">
      <div className="settings-row-copy">
        <p className="settings-label">{kind === 'calendar' ? t('Calendar access') : kind === 'mic' ? t('Microphone access') : kind === 'notifications' ? t('Allow notifications') : c.name}</p>
        <p className="settings-description">{c.reason}</p>
      </div>
      <SettingsActions className="settings-row-actions">
        {status && !(status === 'unknown' && turnOn) && <SettingsStatus data-testid="permission-status">
            {status === 'granted' ? t('On') : status === 'denied' ? t('Off') : status === 'unknown' ? t('Not set up')
              : status === 'asked' ? t('Check in Settings') : t('Managed by your organization')}
        </SettingsStatus>}
      {status !== 'restricted' && (ask || settingsPage(globalThis.window?.yogurt?.os ?? 'darwin', kind)) ? (
        <button data-testid={ask ? 'permission-ask' : 'permission-open'} onClick={ask ? onAsk : () => void window.yogurt.permissions.open(kind)}
          className={`workspace-button settings-action${granted ? '' : ' primary'}`}>
          <span>{!status || granted ? t('Manage') : turnOn ? t('Turn on') : osWords({ mac: t('Open System Settings'), other: t('Open Settings') })}</span>
          {!ask && <ExternalLink size={13} aria-hidden="true" className="shrink-0 rtl:-scale-x-100" />}
        </button>
      ) : null}
      </SettingsActions>
    </li>
  )
}
