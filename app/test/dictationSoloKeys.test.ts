import { expect, it } from 'vitest'
import { shortcutLabel, soloKeyOf, soloShortcutFrom } from '../src/shared/dictation'

// A right-side modifier alone (Right Shift, the way other dictation apps do it) is a shortcut on a Mac, like Fn
it('records a right-side modifier pressed and let go alone, on a Mac only', () => {
  const up = (code: string, extra: Partial<{ ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }> = {}) =>
    ({ code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...extra })
  expect(soloShortcutFrom(up('ShiftRight'), true)).toBe('RightShift')
  expect(soloShortcutFrom(up('AltRight'), true)).toBe('RightOption')
  expect(soloShortcutFrom(up('MetaRight'), true)).toBe('RightCommand')
  expect(soloShortcutFrom(up('ControlRight'), true)).toBe('RightControl')
  // left keys, another modifier still down, or Windows: not a solo shortcut
  expect(soloShortcutFrom(up('ShiftLeft'), true)).toBeNull()
  expect(soloShortcutFrom(up('ShiftRight', { metaKey: true }), true)).toBeNull()
  expect(soloShortcutFrom(up('ShiftRight'), false)).toBeNull()
})

it('names the key for the Mac helper, and labels it', () => {
  expect(shortcutLabel('Fn', true)).toBe('Fn')
  expect(soloKeyOf('Fn')).toBe('fn')
  expect(soloKeyOf('RightShift')).toBe('right-shift')
  expect(soloKeyOf('CommandOrControl+Shift+Space')).toBeUndefined()
  expect(shortcutLabel('RightShift', true)).toBe('Right ⇧')
  expect(shortcutLabel('RightCommand', true)).toBe('Right ⌘')
})
