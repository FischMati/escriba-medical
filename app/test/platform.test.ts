import { describe, expect, it } from 'vitest'
import { capabilities, commandKey, shortcutKey, helperFile, micListHelper, platformOf, shortcutLabel, supportedKinds, settingsPage } from '../src/shared/platform'
import { PERMISSION_KINDS } from '../src/main/permissions'

describe('what each computer can do', () => {
  it('a Mac has every feature, exactly as before', () => {
    expect(capabilities('darwin')).toEqual({ calendar: true, calendarLink: false, callNames: true, permissionPrompts: true, mediaPause: true })
  })
  it('Windows and Linux have a calendar through a calendar link (no system calendar to ask), and names from calls', () => {
    expect(capabilities('win32')).toEqual({ calendar: true, calendarLink: true, callNames: true, permissionPrompts: false, mediaPause: false })
    expect(capabilities('linux')).toEqual({ calendar: true, calendarLink: true, callNames: true, permissionPrompts: false, mediaPause: false })
  })
  it('only fake mode can pretend to be another computer, so the Mac CI can try the Windows and Linux screens', () => {
    expect(platformOf('darwin', { YOGURT_FAKE: '1', YOGURT_FAKE_PLATFORM: 'win32' })).toBe('win32')
    expect(platformOf('darwin', { YOGURT_FAKE: '1', YOGURT_FAKE_PLATFORM: 'linux' })).toBe('linux')
    expect(platformOf('darwin', { YOGURT_FAKE_PLATFORM: 'win32' })).toBe('darwin')
    expect(platformOf('darwin', { YOGURT_FAKE: '1', YOGURT_FAKE_PLATFORM: 'beos' })).toBe('darwin')
    expect(platformOf('linux', {})).toBe('linux')
  })
})

describe('helper programs', () => {
  it('a Mac keeps its helpers names', () => {
    expect(['system', 'audio', 'mcp', 'whisper'].map((h) => helperFile(h as never, 'darwin'))).toEqual(['yogurt-mac', 'yogurt-audio', 'yogurt-mcp', 'whisper-server'])
  })
  it('Windows and Linux get yogurt-system in place of yogurt-mac, and .exe on Windows', () => {
    expect(['system', 'audio', 'mcp', 'whisper'].map((h) => helperFile(h as never, 'linux'))).toEqual(['yogurt-system', 'yogurt-audio', 'yogurt-mcp', 'whisper-server'])
    expect(['system', 'audio', 'mcp', 'whisper'].map((h) => helperFile(h as never, 'win32'))).toEqual(['yogurt-system.exe', 'yogurt-audio.exe', 'yogurt-mcp.exe', 'whisper-server.exe'])
  })
})

describe('the mic list', () => {
  it("comes from yogurt-mac on a Mac and from the recorder itself on Windows and Linux", () => {
    expect(['darwin', 'win32', 'linux'].map(micListHelper)).toEqual(['system', 'audio', 'audio'])
  })
})

describe('permissions to ask for', () => {
  it('a Mac asks for every one, in the same order', () => {
    expect(supportedKinds(capabilities('darwin'))).toEqual(PERMISSION_KINDS)
  })
  it('without a calendar, it is never asked', () => {
    expect(supportedKinds(capabilities('win32'))).toEqual(['mic', 'systemAudio', 'notifications', 'accessibility'])
  })
  it('Windows and Linux keep accessibility in the list (they have no prompt for it)', () => {
    expect(supportedKinds(capabilities('linux'))).toEqual(['mic', 'systemAudio', 'notifications', 'accessibility'])
  })
})

describe('shortcuts', () => {
  it('a Mac keeps its own signs, exactly as written', () => {
    for (const k of ['⌘K', '⇧⌘C', '⌃⌘S', '⌥⇧⌘V', '⌃⌘F', '⌘−', '↑ ↓', 'esc']) expect(shortcutLabel(k, 'darwin')).toBe(k)
  })
  it('Windows and Linux write Ctrl, Shift and Alt, in that order', () => {
    for (const p of ['win32', 'linux']) {
      expect(['⌘K', '⌘,', '⇧⌘C', '⇧⌘Z', '⌥F10', '⌘−', '↑ ↓', '↵', 'esc'].map((k) => shortcutLabel(k, p)))
        .toEqual(['Ctrl+K', 'Ctrl+,', 'Ctrl+Shift+C', 'Ctrl+Shift+Z', 'Alt+F10', 'Ctrl+−', '↑ ↓', '↵', 'esc'])
    }
  })
  it("Windows and Linux use their own keys where a Mac's would mean something else", () => {
    expect(['⌃⌘S', '⌃⌘F', '⌥⇧⌘V'].map((k) => shortcutLabel(k, 'win32'))).toEqual(['Ctrl+Shift+S', 'F11', 'Ctrl+Shift+V'])
  })
  it('the command key is ⌘ on a Mac and Ctrl elsewhere', () => {
    const key = (metaKey: boolean, ctrlKey: boolean) => ({ metaKey, ctrlKey })
    expect([key(true, false), key(false, true)].map((e) => commandKey(e, 'darwin'))).toEqual([true, false])
    expect([key(true, false), key(false, true), key(true, true)].map((e) => commandKey(e, 'win32'))).toEqual([false, true, false])
  })
})

describe('settingsPage: a permission row offers Manage only where the computer has a page to open (#70)', () => {
  it('a Mac opens System Settings for every one', () => {
    for (const k of ['mic', 'systemAudio', 'calendar', 'notifications', 'accessibility'] as const) expect(settingsPage('darwin', k)).toBe(true)
  })
  it('Windows has pages for the mic, sound and notifications, none for names from calls', () => {
    expect(settingsPage('win32', 'mic')).toBe(true)
    expect(settingsPage('win32', 'systemAudio')).toBe(true)
    expect(settingsPage('win32', 'notifications')).toBe(true)
    expect(settingsPage('win32', 'accessibility')).toBe(false)
  })
  it('Linux has none to open', () => {
    for (const k of ['mic', 'systemAudio', 'notifications', 'accessibility'] as const) expect(settingsPage('linux', k)).toBe(false)
  })
})

describe('settingsPage agrees with the links main opens', () => {
  it('Windows rows offer Manage exactly where main has a link', async () => {
    const { WINDOWS_SETTINGS } = await import('../src/main/permissions')
    for (const k of PERMISSION_KINDS) expect(settingsPage('win32', k)).toBe(!!WINDOWS_SETTINGS[k])
  })
})

// #330: shortcuts were matched by where a key sits (e.code), which is QWERTY's place for it: on Dvorak ⌘K did nothing.
describe('which shortcut a key press means, whatever the keyboard layout', () => {
  const dvorak = new Set(["'", ',', '.', 'p', 'y', 'f', 'g', 'c', 'r', 'l', '/', '=', 'a', 'o', 'e', 'u', 'i', 'd', 'h', 't', 'n', 's', '-', ';', 'q', 'j', 'k', 'x', 'b', 'm', 'w', 'v', 'z', '[', ']'])
  const german = new Set(['q', 'w', 'e', 'r', 't', 'z', 'u', 'i', 'o', 'p', 'ü', '+', 'a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', 'ö', 'ä', '#', 'y', 'x', 'c', 'v', 'b', 'n', 'm', ',', '.', '-'])
  it('QWERTY is as before', () => {
    expect(shortcutKey({ key: 'k', code: 'KeyK' })).toBe('KeyK')
    expect(shortcutKey({ key: '/', code: 'Slash' })).toBe('Slash')
    expect(shortcutKey({ key: '1', code: 'Digit1' })).toBe('Digit1')
    expect(shortcutKey({ key: ',', code: 'Comma' })).toBe('Comma')
    expect(shortcutKey({ key: 'S', code: 'KeyS' })).toBe('KeyS')
  })
  it('Dvorak: the letter on the key counts, not where QWERTY has it', () => {
    // Dvorak's K is where QWERTY has V; QWERTY's K position types T
    expect(shortcutKey({ key: 'k', code: 'KeyV' }, dvorak)).toBe('KeyK')
    expect(shortcutKey({ key: 't', code: 'KeyK' }, dvorak)).toBe('KeyT')
    // Dvorak's / is on QWERTY's [ key, its , on W, and QWERTY's ] key types =
    expect(shortcutKey({ key: '/', code: 'BracketLeft' }, dvorak)).toBe('Slash')
    expect(shortcutKey({ key: ',', code: 'KeyW' }, dvorak)).toBe('Comma')
    expect(shortcutKey({ key: '=', code: 'BracketRight' }, dvorak)).toBe('')
    expect(shortcutKey({ key: ']', code: 'Equal' }, dvorak)).toBe('BracketRight')
    expect(shortcutKey({ key: "'", code: 'KeyQ' }, dvorak)).toBe('')
  })
  it('a layout with no Latin letters (Russian, Greek) keeps the key positions', () => {
    expect(shortcutKey({ key: 'л', code: 'KeyK' })).toBe('KeyK')
    expect(shortcutKey({ key: 'х', code: 'BracketLeft' })).toBe('BracketLeft')
  })
  it('a layout with no key of its own for / or ] (German) keeps their positions', () => {
    expect(shortcutKey({ key: '-', code: 'Slash' }, german)).toBe('Slash')
    expect(shortcutKey({ key: '+', code: 'BracketRight' }, german)).toBe('BracketRight')
    expect(shortcutKey({ key: 'ü', code: 'BracketLeft' }, german)).toBe('BracketLeft')
    expect(shortcutKey({ key: 'z', code: 'KeyY' }, german)).toBe('KeyZ')
  })
  it('AZERTY: the number keys type symbols without Shift, and still count as numbers', () => {
    const azerty = new Set(['&', 'é', '"', "'", '(', 'a', 'z', 'e', 'r', 't', 'y', 'q', 's', 'd', 'f', 'm', 'w', 'x', 'c', ',', ';', ':', '='])
    expect(shortcutKey({ key: '&', code: 'Digit1' }, azerty)).toBe('Digit1')
    expect(shortcutKey({ key: 'é', code: 'Digit2' }, azerty)).toBe('Digit2')
    expect(shortcutKey({ key: '"', code: 'Digit3' }, azerty)).toBe('Digit3')
    // and its letters go by what they type: A is where QWERTY has Q
    expect(shortcutKey({ key: 'a', code: 'KeyQ' }, azerty)).toBe('KeyA')
    expect(shortcutKey({ key: ',', code: 'KeyM' }, azerty)).toBe('Comma')
  })
  it('before the layout is known, a symbol key keeps its position unless it types a letter', () => {
    expect(shortcutKey({ key: '-', code: 'Slash' })).toBe('Slash')
    expect(shortcutKey({ key: 'z', code: 'Slash' })).toBe('KeyZ')
  })
  it('keys with a name (Enter, a dead key, Alt held on a Mac) go by position', () => {
    expect(shortcutKey({ key: 'Dead', code: 'KeyN' })).toBe('KeyN')
    expect(shortcutKey({ key: '˚', code: 'KeyK' })).toBe('KeyK')
  })
})
