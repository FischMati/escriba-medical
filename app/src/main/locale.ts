import { app } from 'electron'
import { matchLocale } from '../shared/i18n'

/** Medical arranca en español; solo las pruebas miran el idioma de la computadora (YOGURT_SYSTEM_LANGUAGES lo reemplaza). */
export function systemLocale() {
  const languages = process.env.YOGURT_SYSTEM_LANGUAGES
  if (languages) return matchLocale(languages.split(','))
  return process.env.YOGURT_FAKE === '1' ? matchLocale(app.getPreferredSystemLanguages()) : 'es'
}
