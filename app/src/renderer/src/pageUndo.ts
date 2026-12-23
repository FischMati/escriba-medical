import { command, onMac } from './keys'

export type UndoDirection = 'undo' | 'redo'
type Field = 'title' | 'mine' | 'enhanced'
type Entry = { field: Field; before: string; after: string; group?: number }
type HistoryField = { read(): string | undefined; focus(): void; run(direction: UndoDirection): boolean }

/** Ordering and stale-text guards live here; the mounted fields own their undo steps and selections. */
export class PageUndo {
  private fields = new Map<Field, HistoryField>()
  private past: Entry[] = []
  private future: Entry[] = []
  private applying = false

  register(field: Field, editor: HistoryField) {
    this.fields.set(field, editor)
    return () => { if (this.fields.get(field) === editor) { this.fields.delete(field); this.invalidate(field) } }
  }

  invalidate(field: Field) {
    this.past = this.past.filter(entry => entry.field !== field)
    this.future = this.future.filter(entry => entry.field !== field)
  }

  change(field: Field, before: string, after: string, group?: number, direction?: UndoDirection) {
    if (this.applying || before === after) return
    if (direction === 'undo') {
      const entries = this.past.filter(entry => entry.field === field)
      // A native step can undo part of a typing session, or several changes grouped by the editor.
      const boundary = [...entries].reverse().find(entry => entry.before === after)
      if (boundary) {
        const removed = new Set(entries.slice(entries.indexOf(boundary)))
        this.past = this.past.filter(entry => !removed.has(entry))
      } else if (entries.at(-1)?.after === before) entries.at(-1)!.after = after
      else this.invalidate(field)
      this.future.push({ field, before: after, after: before })
    } else if (direction === 'redo') {
      const entry = [...this.future].reverse().find(entry => entry.field === field && entry.before === before && entry.after === after)
      if (entry) this.future.splice(this.future.indexOf(entry), 1)
      else this.future = this.future.filter(entry => entry.field !== field)
      this.past.push({ field, before, after, group })
    } else {
      this.future = []
      const last = this.past.at(-1)
      if (last?.field === field && last.after === before && last.group === group) last.after = after
      else this.past.push({ field, before, after, group })
    }
  }

  run(direction: UndoDirection): boolean {
    while (true) {
      const entry = (direction === 'undo' ? this.past : this.future).at(-1)
      if (!entry) return false
      const field = this.fields.get(entry.field), before = direction === 'undo' ? entry.after : entry.before
      if (!field || field.read() !== before) { this.invalidate(entry.field); continue }
      this.applying = true
      let applied = false
      try { field.focus(); applied = field.run(direction) } finally { this.applying = false }
      const after = field.read()
      if (!applied || after === undefined || before === after) { this.invalidate(entry.field); continue }
      this.change(entry.field, before, after, undefined, direction)
      return true
    }
  }

  clear() { this.past = []; this.future = []; this.fields.clear() }
}

export const editableFocus = () => !!document.activeElement?.closest('input, textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]')

export function connectPageUndo(history: PageUndo) {
  let active = true
  const publish = () => { if (active) window.yogurt.pageUndo.setActive(!editableFocus()) }
  const blur = () => queueMicrotask(publish)
  const key = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || !command(event) || editableFocus()) return
    const key = event.key.toLowerCase()
    const direction = key === 'z' ? event.shiftKey ? 'redo' : 'undo' : !onMac() && key === 'y' ? 'redo' : undefined
    if (!direction) return
    event.preventDefault()
    history.run(direction)
  }
  const off = window.yogurt.pageUndo.onCommand(direction => {
    // Focus can change while the menu's IPC message is in flight.
    if (editableFocus()) window.yogurt.pageUndo.native(direction)
    else history.run(direction)
  })
  window.addEventListener('keydown', key)
  window.addEventListener('focusin', publish)
  window.addEventListener('focusout', blur)
  publish()
  return () => {
    active = false; off(); history.clear(); window.yogurt.pageUndo.setActive(false)
    window.removeEventListener('keydown', key)
    window.removeEventListener('focusin', publish)
    window.removeEventListener('focusout', blur)
  }
}
