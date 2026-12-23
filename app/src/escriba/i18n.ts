import type { Entry, Table, Vars } from '../shared/i18n'
import { brandText } from './brand'
import es from './locales/es.json'

/** Medical's own wording, by language. Yogurt's tables stay as they come. */
const own: Record<string, Table> = { es }

const branded = (entry: Entry): Entry => typeof entry === 'string' ? brandText(entry)
  : Object.fromEntries(Object.entries(entry).map(([form, text]) => [form, brandText(text)]))

/**
 * What Yogurt's translate() needs to show a text in Medical: its own wording first, then Yogurt's, with Medical's name.
 * Only the interface's text is renamed: a title someone wrote ("Yogurt griego") goes through as it is. {app} is the
 * exception, since it holds the application's name.
 */
export function medicalText(tables: Record<string, Table>, lang: string, text: string, vars?: Vars): [Record<string, Table>, string, string, Vars?] {
  const entry = own[lang]?.[text] ?? tables[lang]?.[text] ?? tables.en?.[text] ?? text
  return [{ [lang]: { [text]: branded(entry) } }, lang, text, vars && 'app' in vars ? { ...vars, app: brandText(String(vars.app)) } : vars]
}
