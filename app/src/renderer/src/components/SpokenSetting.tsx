import { LoadingContent } from './LoadingContent'
import { Languages } from './Icons'
import { SpokenPicker, useSpoken } from './SpokenMenu'
import { t } from '../../../shared/i18n'

/** Settings → Language: the language people speak in meetings, the same menu as under a note. Dictation shows it
 * too, without the icon and with its own description, since it reads dictation in the same language. */
export function SpokenSetting({ description, icon = true, disabled = false }: { description?: string; icon?: boolean; disabled?: boolean } = {}) {
  const state = useSpoken()
  return (
    <LoadingContent pending={!state[0]}><div className="settings-row">
      {icon && <span className="settings-permission-icon"><Languages size={17} aria-hidden="true" /></span>}
      <div className="settings-row-copy">
        <label htmlFor="settings-spoken" className="settings-label">{t('Spoken language')}</label>
        <p id="settings-spoken-description" className="settings-description">{description ?? t('Pick the language of your meetings for the most accurate transcript. Auto is for meetings that mix languages.')}</p>
      </div>
      <SpokenPicker state={state} settings disabled={disabled} />
    </div></LoadingContent>
  )
}
