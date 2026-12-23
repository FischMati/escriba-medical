import type { EscribaApi } from './preload'

/** Dictation and shared links are off in Medical, and Beta holds experiments that read a session outside the vault. */
const off = new Set(['dictation', 'shared-links', 'beta'])

/** Whether this computer turned on a part of Yogurt that could take a session out of the vault. Without Medical, all are on. */
export const medicalFeature = (name: keyof EscribaApi['features']): boolean => globalThis.window?.escriba?.features[name] ?? true

/**
 * Whether Settings shows a page. The window decides, since only there is it known what this computer turned on
 * (Import only brings meetings from Granola); anywhere else Yogurt's own list stays whole.
 */
export const shownSection = (id: string): boolean =>
  !globalThis.window?.escriba || (!off.has(id) && (id !== 'import' || medicalFeature('granola')))
