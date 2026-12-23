import { InputRule, inputRules, undoInputRule } from '@tiptap/pm/inputrules'
import { keymap } from '@tiptap/pm/keymap'

/**
 * Typing -> gives →, and <- gives ←, the moment the second character is typed. Backspace or ⌘Z right after puts the
 * two characters back. Only typed text: pasted and loaded text stay as they are, and nothing changes inside code.
 */
export const arrows = [
  inputRules({ rules: [new InputRule(/->$/, '→', { inCodeMark: false }), new InputRule(/<-$/, '←', { inCodeMark: false })] }),
  // without Mod-z here, ⌘Z would undo the whole run of typing before the arrow
  keymap({ Backspace: undoInputRule, 'Mod-z': undoInputRule }),
]
