import { BETA_FEATURES } from './beta'
import { shownSection } from '../escriba/sections'
const allSections = ['general', 'notifications', 'recording', 'dictation', 'connections', 'shared-links', 'import', 'storage', 'beta'] as const
export type SettingsSection = typeof allSections[number]
/** Beta shows only while it has something to try (shared/beta.ts) */
export const settingsSections: readonly SettingsSection[] = allSections.filter((id) => shownSection(id) && (id !== 'beta' || BETA_FEATURES.length > 0))
/** Settings addresses open a dialog; the renderer keeps its current page and history. */
export const settingsRoute = (section: SettingsSection) => section === 'general' ? '/settings' : '/settings/' + section
export const isSettingsRoute = (route: string) => route === '/settings' || route.startsWith('/settings/')

/** The renderer can navigate only within this workspace. */
export const isAppRoute = (route: unknown): route is string => typeof route === 'string' &&
  (['', '/meetings', '/contacts', '/search', '/chat', '/trash', '/shared-links', '/settings', '/settings/import', '/settings/calendar', '/settings/recordings', '/settings/notes-model'].includes(route) || settingsSections.some(section => settingsRoute(section) === route) ||
    /^\/(?:note|chat|folder)\/[\w-]+$/.test(route))
