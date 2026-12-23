import { useState } from 'react'
import { t } from '../../../shared/i18n'
import { Settings } from '../screens/Settings'
import { Modal, ModalClose } from './Modal'
import { SettingsSidebar } from './SettingsSidebar'
import { X } from './Icons'

export function SettingsModal({ focus, revision, go, shortcuts, onClose }: {
  focus: string; revision: number; go(route: string): void; shortcuts(): void; onClose(): void
}) {
  const [indexing, setIndexing] = useState(false)
  return <Modal title={t('Settings')} testId="settings-dialog" className="settings-modal" onCancel={onClose}>
    <SettingsSidebar focus={focus} go={go} onFilter={setIndexing} />
    <Settings focus={focus} revision={revision} indexing={indexing} shortcuts={shortcuts} />
    <ModalClose className="ghost-btn settings-close" data-testid="settings-close" aria-label={t('Close')}><X size={18} aria-hidden="true" /></ModalClose>
  </Modal>
}
