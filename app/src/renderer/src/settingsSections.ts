import { settingsSections } from '../../shared/routes'
import { t } from '../../shared/i18n'
import { AudioLines, Bell, Download, FlaskConical, Link, SlidersHorizontal } from './components/Icons'

export const sections = {
  general: { label: () => t('General'), icon: SlidersHorizontal },
  notifications: { label: () => t('Notifications'), icon: Bell },
  recording: { label: () => t('Recording & notes'), icon: AudioLines },
  connections: { label: () => t('Connections'), icon: Link },
  storage: { label: () => t('Storage & backup'), icon: Download },
  // things still being worked on, each a switch (shared/beta.ts)
  beta: { label: () => t('Beta'), icon: FlaskConical },
}

// Esta edición no usa el motor de voces de Yogurt. Ignorá enlaces anteriores a esa pantalla.
export const visibleSections: ReadonlyArray<(typeof settingsSections)[number]> = settingsSections.filter(id => id !== 'beta')

export function sectionFor(focus?: string) {
  if (focus === 'calendar') return 'connections'
  if (focus === 'recordings' || focus === 'import') return 'storage'
  if (focus === 'notes-model') return 'recording'
  return visibleSections.find(id => id === focus) ?? 'general'
}
