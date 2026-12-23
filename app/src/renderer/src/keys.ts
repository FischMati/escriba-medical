import { commandKey, forOs, shortcutKey, shortcutLabel, type OsWords } from '../../shared/platform'

// Use the native platform when the bridge is available.
const os = (): string => globalThis.window?.yogurt?.os ?? 'darwin'
/** Shortcuts are written the Mac's way in the code (⌘K); this shows them as this computer writes them (Ctrl+K off a Mac) */
export const keys = (mac: string): string => shortcutLabel(mac, os())
/** ⌘ held on a Mac, Ctrl on Windows and Linux */
export const command = (e: { metaKey: boolean; ctrlKey: boolean }): boolean => commandKey(e, os())
export const onMac = (): boolean => os() === 'darwin'

// what this keyboard layout's keys type, read once and again when the layout changes (Chromium's Keyboard API)
type LayoutKeyboard = { getLayoutMap(): Promise<Iterable<[string, string]>>; addEventListener?(type: 'layoutchange', fn: () => void): void }
let layout: ReadonlySet<string> | undefined
const keyboard = (globalThis.navigator as { keyboard?: LayoutKeyboard } | undefined)?.keyboard
const readLayout = () => { void keyboard?.getLayoutMap().then((m) => { layout = new Set([...m].map(([, typed]) => typed)) }, () => {}) }
readLayout()
keyboard?.addEventListener?.('layoutchange', readLayout)
/** The key a shortcut press means ('KeyK', 'Slash'), by what the key types on this layout (shared/platform.ts shortcutKey) */
export const pressed = (e: { key: string; code: string }): string => shortcutKey(e, layout)
/** A sentence in this computer's words: the Mac's, or Windows' and Linux's (the keys stay plain t() literals) */
export const osWords = (w: OsWords): string => forOs(w, os())
