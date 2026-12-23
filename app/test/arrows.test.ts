import { describe, expect, it } from 'vitest'
import { getSchema } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { arrows } from '../src/renderer/src/arrows'

// StarterKit's defaults keep inline code and code blocks, which the notes editor leaves out, so the rule is checked there too
const schema = getSchema([StarterKit])
const note = (block: object) => {
  const doc = schema.nodeFromJSON({ type: 'doc', content: [block] })
  const state = EditorState.create({ schema, doc, plugins: arrows })
  const view = { state, composing: false, dispatch(tr: Parameters<EditorState['apply']>[0]) { view.state = view.state.apply(tr) } }
  view.state = state.apply(state.tr.setSelection(TextSelection.atEnd(doc)))
  return view as unknown as EditorView & { state: EditorState }
}
/** what a keystroke does in the editor: the plugins first, then the character itself */
const type = (view: EditorView, text: string) => {
  for (const ch of text) {
    const { from, to } = view.state.selection
    if (!view.state.plugins.some(p => p.props.handleTextInput?.call(p, view, from, to, ch, () => view.state.tr.insertText(ch, from, to)))) view.dispatch(view.state.tr.insertText(ch, from, to))
  }
}
const press = (view: EditorView, key: string, mods: Partial<KeyboardEvent> = {}) =>
  view.state.plugins.some(p => p.props.handleKeyDown?.call(p, view, { key, ...mods } as KeyboardEvent))
const undoKey = (view: EditorView) => press(view, 'z', { metaKey: true }) || press(view, 'z', { ctrlKey: true })
const text = (view: EditorView) => view.state.doc.textContent

describe('Arrows in notes', () => {
  it('-> becomes → and <- becomes ← as the second character is typed', () => {
    const view = note({ type: 'paragraph' })
    type(view, 'a ->')
    expect(text(view)).toBe('a →')
    type(view, ' b <- c')
    expect(text(view)).toBe('a → b ← c')
  })

  it('Backspace right after puts back what was typed, and the next Backspace deletes as usual', () => {
    const view = note({ type: 'paragraph' })
    type(view, 'a ->')
    expect(press(view, 'Backspace')).toBe(true)
    expect(text(view)).toBe('a ->')
    expect(press(view, 'Backspace')).toBe(false)
  })

  it('⌘Z right after puts back what was typed', () => {
    const view = note({ type: 'paragraph' })
    type(view, 'a <-')
    expect(undoKey(view)).toBe(true)
    expect(text(view)).toBe('a <-')
  })

  it('leaves code alone', () => {
    const block = note({ type: 'codeBlock', content: [{ type: 'text', text: 'x' }] })
    type(block, ' -> <-')
    expect(text(block)).toBe('x -> <-')
    const inline = note({ type: 'paragraph', content: [{ type: 'text', text: 'x', marks: [{ type: 'code' }] }] })
    type(inline, '->')
    expect(text(inline)).toBe('x->')
  })

  it('changes nothing else', () => {
    const view = note({ type: 'paragraph' })
    type(view, '=> -- >- -< ...')
    expect(text(view)).toBe('=> -- >- -< ...')
  })
})
