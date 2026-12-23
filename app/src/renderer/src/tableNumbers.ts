import { Plugin } from '@tiptap/pm/state'
import { TableMap } from '@tiptap/pm/tables'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

const NUMBER = /^(?:[+−-]?\p{Sc}?|\p{Sc}[+−-]?)\s*(?:(?:\d{1,3}(?:[,\u00a0\u202f ]\d{3})+|\d+)(?:\.\d+)?|\.\d+)[kmbt]?\s*[%\p{Sc}]?$/iu
const PLACEHOLDER = /^(?:[—–-]|n\/a|tbd)$/i
const IDENTIFIER = /\b(?:ids?|identifiers?|versions?|dates?|phone|telephone|tel)\b/i
const CURRENCIES = new Set(Intl.supportedValuesOf('currency'))
const isNumber = (value: string) => NUMBER.test(value
  .replace(/(?:[†‡*⁰¹²³⁴⁵⁶⁷⁸⁹]+|\[\^[\w-]+\])$/u, '')
  .replace(/^\((.+)\)$/, '-$1')
  .replace(/\b[A-Z]{3}\b/g, code => CURRENCIES.has(code) ? '$' : code))

/** Inferred alignment is decoration, so editing a number never adds Markdown alignment markers. */
export const tableNumbers = new Plugin({
  props: {
    decorations(state) {
      const decorations: Decoration[] = []
      state.doc.descendants((table, pos) => {
        if (table.type.name !== 'table') return
        const map = TableMap.get(table)
        for (let col = 0; col < map.width; col++) {
          const offsets = Array.from({ length: map.height }, (_, row) => map.map[row * map.width + col])
          const cells = offsets.map(offset => table.nodeAt(offset)!)
          // Explicit alignment wins; a merged cell doesn't describe a single column.
          if (cells.some(cell => cell.attrs.align || cell.attrs.colspan > 1 || cell.attrs.rowspan > 1)) continue
          // shortcut: identifier headings are English; expand when other-language fixtures need automatic label handling.
          if (cells.some(cell => cell.type.name === 'tableHeader' && IDENTIFIER.test(cell.textContent))) continue
          const values = cells.filter(cell => cell.type.name === 'tableCell').map(cell => cell.textBetween(0, cell.content.size, ' ').trim()).filter(value => value && !PLACEHOLDER.test(value))
          if (!values.length || !values.every(isNumber)) continue
          offsets.forEach((offset, row) => {
            const from = pos + 1 + offset
            decorations.push(Decoration.node(from, from + cells[row].nodeSize, { style: 'text-align: right' }))
          })
        }
        return false
      })
      return DecorationSet.create(state.doc, decorations)
    },
  },
})
