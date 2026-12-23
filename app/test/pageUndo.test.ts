import { afterEach, describe, expect, it, vi } from 'vitest'
import { getSchema } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { EditorState, TextSelection, type Transaction } from '@tiptap/pm/state'
import { closeHistory, history, isHistoryTransaction, redo, undo, undoDepth } from '@tiptap/pm/history'
import { PageUndo, connectPageUndo } from '../src/renderer/src/pageUndo'
import { docToMd, mdToDoc } from '../src/shared/markdown'

const schema = getSchema([StarterKit])
function notes(page: PageUndo, field: 'mine' | 'enhanced', initial: string) {
  let state = EditorState.create({ schema, doc: schema.nodeFromJSON(mdToDoc(initial)), plugins: [history()] })
  state = state.apply(state.tr.setSelection(TextSelection.atEnd(state.doc)))
  const read = () => docToMd(state.doc.toJSON())
  const saved = vi.fn(), focus = vi.fn()
  const dispatch = (tr: Transaction) => {
    const before = read(), depth = undoDepth(state)
    state = state.apply(tr)
    const nextDepth = undoDepth(state)
    page.change(field, before, read(), nextDepth, isHistoryTransaction(tr) ? nextDepth < depth ? 'undo' : 'redo' : undefined)
    saved(read())
  }
  const run = (direction: 'undo' | 'redo') => (direction === 'undo' ? undo : redo)(state, dispatch)
  const off = page.register(field, { read, focus, run })
  return {
    read, saved, focus, run, off,
    type: (text: string) => dispatch(state.tr.insertText(text)),
    blur: () => { state = state.apply(closeHistory(state.tr)) },
    external: (text: string) => { state = state.apply(closeHistory(state.tr).replaceWith(0, state.doc.content.size, schema.nodeFromJSON(mdToDoc(text)).content).setMeta('addToHistory', false)) },
    caret: () => state.selection.from,
  }
}

afterEach(() => vi.unstubAllGlobals())

describe('meeting page ordering over the native editor histories', () => {
  it.each(['mine', 'enhanced'] as const)('undoes %s after blur, focuses the editor at the restored selection, saves, and redoes', field => {
    const page = new PageUndo(), editor = notes(page, field, 'Original')
    const caret = editor.caret()
    editor.type(' changed'); editor.blur()
    expect(page.run('undo')).toBe(true)
    expect(editor.read()).toBe('Original')
    expect(editor.focus).toHaveBeenCalledOnce()
    expect(editor.caret()).toBe(caret)
    expect(editor.saved).toHaveBeenLastCalledWith('Original')
    expect(page.run('redo')).toBe(true)
    expect(editor.read()).toBe('Original changed')
    expect(editor.saved).toHaveBeenLastCalledWith('Original changed')
  })

  it('orders edits across fields, keeping the editor’s typing groups', () => {
    const page = new PageUndo(), mine = notes(page, 'mine', 'Mine'), summary = notes(page, 'enhanced', 'Summary')
    mine.type(' first'); mine.type(' group'); mine.blur()
    summary.type(' edit'); summary.blur()
    mine.type(' second'); mine.blur()
    page.run('undo'); expect(mine.read()).toBe('Mine first group')
    page.run('undo'); expect(summary.read()).toBe('Summary')
    page.run('undo'); expect(mine.read()).toBe('Mine')
    expect(page.run('undo')).toBe(false)
    page.run('redo'); page.run('redo'); page.run('redo')
    expect(mine.read()).toBe('Mine first group second')
    expect(summary.read()).toBe('Summary edit')
  })

  it('tracks focused native undo and redo without replacing their commands', () => {
    const page = new PageUndo(), mine = notes(page, 'mine', 'Mine'), summary = notes(page, 'enhanced', 'Summary')
    mine.type(' one'); mine.blur(); summary.type(' two'); summary.blur()
    mine.run('undo')
    expect(mine.read()).toBe('Mine')
    expect(mine.focus).not.toHaveBeenCalled()
    page.run('undo'); expect(summary.read()).toBe('Summary')
    mine.run('redo'); expect(mine.read()).toBe('Mine one')
    page.run('undo'); expect(mine.read()).toBe('Mine')
  })

  it('skips an entry whose field changed underneath and undoes the next eligible field', () => {
    const page = new PageUndo(), mine = notes(page, 'mine', 'Mine'), summary = notes(page, 'enhanced', 'Summary')
    mine.type(' edit'); mine.blur(); summary.type(' edit'); summary.blur()
    summary.external('Rewritten by an agent')
    expect(page.run('undo')).toBe(true)
    expect(mine.read()).toBe('Mine')
    expect(summary.read()).toBe('Rewritten by an agent')
    expect(summary.focus).not.toHaveBeenCalled()
    expect(summary.saved).toHaveBeenCalledTimes(1)
  })

  it('drops both undo and redo entries on external replacement, including a replacement back to the same text', () => {
    const page = new PageUndo(), mine = notes(page, 'mine', 'Mine')
    mine.type(' edit'); mine.blur(); page.run('undo')
    page.invalidate('mine'); mine.external('External'); mine.external('Mine')
    expect(page.run('redo')).toBe(false)
    expect(page.run('undo')).toBe(false)
    mine.type(' new'); mine.blur(); page.run('undo')
    expect(mine.read()).toBe('Mine')
    expect(page.run('undo')).toBe(false)
  })

  it('cannot reach a meeting after navigation or an editor after it is destroyed', () => {
    const page = new PageUndo(), mine = notes(page, 'mine', 'Mine')
    mine.type(' edit'); mine.blur(); page.clear()
    expect(page.run('undo')).toBe(false)
    expect(new PageUndo().run('undo')).toBe(false)
    mine.type(' again'); mine.off()
    expect(page.run('undo')).toBe(false)
    expect(mine.saved).toHaveBeenCalledTimes(2)
  })

  it('clears page redo when a new edit is made in another field', () => {
    const page = new PageUndo(), mine = notes(page, 'mine', 'Mine'), summary = notes(page, 'enhanced', 'Summary')
    mine.type(' edit'); mine.blur(); page.run('undo'); summary.type(' next')
    expect(page.run('redo')).toBe(false)
    expect(mine.read()).toBe('Mine')
  })

  it('keeps earlier field history when native redo remains available after another field was edited', () => {
    const page = new PageUndo(), mine = notes(page, 'mine', 'Mine'), summary = notes(page, 'enhanced', 'Summary')
    mine.type(' first'); mine.blur(); mine.type(' second'); mine.blur()
    page.run('undo'); summary.type(' edit'); summary.blur(); mine.run('redo')
    page.run('undo'); expect(mine.read()).toBe('Mine first')
    page.run('undo'); expect(summary.read()).toBe('Summary')
    page.run('undo'); expect(mine.read()).toBe('Mine')
  })

  it('starts a fresh native group after an external replacement even before the previous typing group timed out', () => {
    const page = new PageUndo(), mine = notes(page, 'mine', 'Mine')
    mine.type(' old'); page.invalidate('mine'); mine.external('Agent replacement'); mine.type(' new')
    page.run('undo')
    expect(mine.read()).toBe('Agent replacement')
    expect(page.run('undo')).toBe(false)
  })

  it('skips a summary that is no longer editable without revealing it', () => {
    const page = new PageUndo(), focus = vi.fn(), run = vi.fn(() => true)
    page.register('enhanced', { read: () => undefined, focus, run })
    page.change('enhanced', 'Summary', 'Edited summary', 1)
    expect(page.run('undo')).toBe(false)
    expect(focus).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()
  })
})

describe('page shortcut and native menu routing', () => {
  function fixture(os = 'darwin') {
    const win = new EventTarget(), page = new PageUndo(), mine = notes(page, 'mine', 'Mine')
    let focused = false, menu: ((direction: 'undo' | 'redo') => void) | undefined
    const native = vi.fn(), setActive = vi.fn()
    vi.stubGlobal('document', { activeElement: { closest: () => focused ? {} : null } })
    vi.stubGlobal('window', Object.assign(win, { yogurt: { os, pageUndo: { native, setActive, onCommand: (cb: typeof menu) => { menu = cb; return () => { menu = undefined } } } } }))
    const disconnect = connectPageUndo(page)
    const press = (key: string, shiftKey = false, extra = {}) => {
      const event = Object.assign(new Event('keydown', { cancelable: true }), { key, shiftKey, metaKey: os === 'darwin', ctrlKey: os !== 'darwin', ...extra })
      win.dispatchEvent(event)
      return event.defaultPrevented
    }
    return { mine, native, setActive, disconnect, press, menu: (direction: 'undo' | 'redo') => menu?.(direction), focus: (value: boolean) => { focused = value; win.dispatchEvent(new Event(value ? 'focusin' : 'focusout')) } }
  }

  it.each(['darwin', 'win32', 'linux'])('routes the page shortcuts on %s and leaves focused typing alone', async os => {
    const f = fixture(os)
    f.mine.type(' edit'); f.mine.blur()
    f.focus(true)
    expect(f.press('z')).toBe(false)
    expect(f.mine.read()).toBe('Mine edit')
    expect(f.setActive).toHaveBeenLastCalledWith(false)
    f.focus(false); await Promise.resolve()
    expect(f.setActive).toHaveBeenLastCalledWith(true)
    expect(f.press('z')).toBe(true)
    expect(f.mine.read()).toBe('Mine')
    expect(os === 'darwin' ? f.press('z', true) : f.press('y')).toBe(true)
    expect(f.mine.read()).toBe('Mine edit')
    expect(f.press('z', false, { altKey: true })).toBe(false)
    expect(f.press('z', false, { isComposing: true })).toBe(false)
    f.disconnect()
    expect(f.press('z')).toBe(false)
    expect(f.setActive).toHaveBeenLastCalledWith(false)
  })

  it('uses the native field command if focus changed while the menu event was in flight', () => {
    const f = fixture()
    f.mine.type(' edit'); f.mine.blur(); f.focus(true)
    f.menu('undo')
    expect(f.native).toHaveBeenCalledExactlyOnceWith('undo')
    expect(f.mine.read()).toBe('Mine edit')
    f.focus(false); f.menu('undo')
    expect(f.mine.read()).toBe('Mine')
    f.disconnect(); f.menu('redo')
    expect(f.mine.read()).toBe('Mine')
  })
})
