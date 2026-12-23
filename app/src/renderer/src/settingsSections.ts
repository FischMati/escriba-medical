import { settingsSections, type SettingsSection } from '../../shared/routes'
import { t } from '../../shared/i18n'
import { BETA_FEATURES } from '../../shared/beta'
import { AudioLines, Bell, Download, FlaskConical, Link, Mic, Share2, SlidersHorizontal, Upload } from './components/Icons'

// synonyms: headings and labels already on each page, so search finds a section by what's in it ('Granola' is never translated)
export const sections = {
  general: { label: () => t('General'), icon: SlidersHorizontal, synonyms: () => [t('App language'), t('Updates')] },
  notifications: { label: () => t('Notifications'), icon: Bell, synonyms: () => [t('Meeting reminders')] },
  recording: { label: () => t('Recording & notes'), icon: AudioLines, synonyms: () => [t('Microphone'), t('Language'), t('Custom words'), t('Tell speakers apart')] },
  dictation: { label: () => t('Dictation'), icon: Mic, synonyms: () => [t('Shortcut'), t('Type with your voice'), t('Custom words')] },
  connections: { label: () => t('Connections'), icon: Link, synonyms: () => [t('Calendars'), t('AI apps')] },
  'shared-links': { label: () => t('Shared links'), icon: Share2, synonyms: () => [t('Stop sharing'), t('No longer shared')] },
  import: { label: () => t('Import'), icon: Upload, synonyms: () => ['Granola', 'CSV', t('API key')] },
  storage: { label: () => t('Storage & backup'), icon: Download, synonyms: () => [t('Backup'), t('Models')] },
  // things still being worked on, each a switch (shared/beta.ts)
  beta: { label: () => t('Beta'), icon: FlaskConical, synonyms: () => BETA_FEATURES.map(f => t(f.title)) },
}

export const settingsGroups: { label(): string; sections: SettingsSection[] }[] = [
  { label: () => 'Escriba Medical', sections: ['general', 'notifications', 'beta'] },
  { label: () => t('Recording'), sections: ['recording', 'dictation'] },
  { label: () => t('Workspace'), sections: ['connections', 'shared-links', 'import', 'storage'] },
]

export function sectionFor(focus?: string) {
  if (focus === 'calendar') return 'connections'
  if (focus === 'recordings') return 'storage'
  if (focus === 'notes-model') return 'recording'
  return settingsSections.find(id => id === focus) ?? 'general'
}
