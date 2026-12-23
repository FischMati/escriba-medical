import { describe, expect, it } from 'vitest'
import { getSchema } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table'
import { EditorState } from '@tiptap/pm/state'
import { Slice } from '@tiptap/pm/model'
import { closeHistory, history, redo, undo } from '@tiptap/pm/history'
import type { DecorationSet } from '@tiptap/pm/view'
import { docToMd, mdToDoc, type PMNode } from '../src/shared/markdown'
import { tableNumbers } from '../src/renderer/src/tableNumbers'
import { longTableCell, longTableId, markdownTableCases } from './fixtures/markdownTableCases'

const T = { tables: true }
const cell = (type: string, text: string): PMNode => ({ type, content: [text ? { type: 'paragraph', content: [{ type: 'text', text }] } : { type: 'paragraph' }] })
const schema = getSchema([StarterKit, TableKit])
const editorState = (md: string) => EditorState.create({ schema, doc: schema.nodeFromJSON(mdToDoc(md, T)), plugins: [tableNumbers] })
const alignedCells = (state: EditorState) => {
  const decorations = tableNumbers.props.decorations!.call(tableNumbers, state) as DecorationSet
  return decorations.find().map(d => state.doc.nodeAt(d.from)!.textContent)
}
const column = (values: string[], rule = '---') => ['| Name | Value |', `| --- | ${rule} |`, ...values.map((value, i) => `| Row ${i + 1} | ${value} |`)].join('\n')

describe('Markdown tables in notes', () => {
  const md = ['| Region | Q3 | Q4 |', '| --- | --- | --- |', '| EMEA | 1.2 | 1.4 |', '| US | 3 | 3.1 |'].join('\n')

  it('a table becomes a table with a header row', () => {
    const doc = mdToDoc(md, T)
    expect(doc.content).toHaveLength(1)
    const [head, ...rows] = doc.content![0].content!
    expect(doc.content![0].type).toBe('table')
    expect(head).toEqual({ type: 'tableRow', content: ['Region', 'Q3', 'Q4'].map(t => cell('tableHeader', t)) })
    expect(rows[1]).toEqual({ type: 'tableRow', content: ['US', '3', '3.1'].map(t => cell('tableCell', t)) })
  })

  it('comes back as the same Markdown', () => {
    expect(docToMd(mdToDoc(md, T))).toBe(md)
  })

  it('keeps explicit left, right and center alignment on headers and body cells', () => {
    const src = '| Left | Right | Center |\n| :--- | ---: | :---: |\n| 1 | text | 3 |'
    const doc = mdToDoc(src, T)
    for (const row of doc.content![0].content!) {
      expect(row.content!.map(c => c.attrs?.align)).toEqual(['left', 'right', 'center'])
    }
    expect(docToMd(doc)).toBe(src)
    const state = editorState(src)
    expect(docToMd(state.doc.toJSON())).toBe(src)
    expect(alignedCells(state)).toEqual([])
    state.doc.descendants(node => {
      if (node.type.name === 'tableCell' || node.type.name === 'tableHeader') {
        expect(node.type.spec.toDOM!(node)).toEqual([node.type.name === 'tableHeader' ? 'th' : 'td', expect.objectContaining({ style: `text-align: ${node.attrs.align}` }), 0])
      }
    })
  })

  it('right-aligns numeric body cells and their header without rewriting Markdown', () => {
    const state = editorState(md)
    expect(alignedCells(state)).toEqual(['Q3', 'Q4', '1.2', '1.4', '3', '3.1'])
    expect(docToMd(state.doc.toJSON())).toBe(md)
  })

  it.each([
    ['0', '12', '-29', '−1.5', '+2', '.75', '1,250.25', '1 200', '1\u202f200'],
    ['$0', '$12', '€1.2k', '£1,250.50', '-$29', '$-12', '(€12.50)', '12 €'],
    ['0%', '12.5%', '-29%', '100 %'],
  ])('right-aligns numbers, currencies and percentages: %j', (...values) => {
    const src = column(values)
    const state = editorState(src)
    expect(alignedCells(state)).toEqual(['Value', ...values])
    expect(docToMd(state.doc.toJSON())).toBe(src)
  })

  it('leaves mixed columns and number-like text at their normal alignment', () => {
    for (const values of [['1', 'Up to 25', 'Unlimited'], ['1', '1,2'], ['1', 'Q3'], ['1', '12/month'], ['1', '1–3']]) {
      expect(alignedCells(editorState(column(values)))).toEqual([])
    }
  })

  it('ignores empty cells but does not infer alignment for an entirely empty column', () => {
    expect(alignedCells(editorState(column(['', '12', '', '29'])))).toEqual(['Value', '', '12', '', '29'])
    expect(alignedCells(editorState(column(['', ''])))).toEqual([])
    expect(alignedCells(editorState(column([])))).toEqual([])
  })

  it('uses the visible number inside inline formatting', () => {
    expect(alignedCells(editorState(column(['**12**', '*29*', '[42](https://example.com)'])))).toEqual(['Value', '12', '29', '42'])
  })

  it('recomputes alignment when editing turns a numeric column into a mixed column and back', () => {
    const src = column(['1', '25'])
    let state = editorState(src), at = 0
    state.doc.descendants((node, pos) => { if (node.isText && node.text === '25') at = pos })
    state = state.apply(state.tr.insertText('Unlimited', at, at + 2))
    expect(alignedCells(state)).toEqual([])
    expect(docToMd(state.doc.toJSON())).toBe(src.replace('25', 'Unlimited'))
    state = state.apply(state.tr.insertText('25', at, at + 'Unlimited'.length))
    expect(alignedCells(state)).toEqual(['Value', '1', '25'])
    expect(docToMd(state.doc.toJSON())).toBe(src)
  })

  it('leaves merged cells alone', () => {
    const doc = mdToDoc('| Total |\n| --- |\n| 12 |', T)
    for (const row of doc.content![0].content!) row.content![0].attrs = { colspan: 2 }
    expect(alignedCells(EditorState.create({ schema, doc: schema.nodeFromJSON(doc) }))).toEqual([])
  })

  it.each(markdownTableCases)('worst case: $name', ({ markdown, align }) => {
    const state = editorState(markdown)
    const decorations = tableNumbers.props.decorations!.call(tableNumbers, state) as DecorationSet
    const right = new Set(decorations.find().map(d => d.from))
    const rows: string[][] = []
    state.doc.descendants((node, pos) => {
      if (node.type.name === 'tableRow') rows.push([])
      if (node.type.name === 'tableHeader' || node.type.name === 'tableCell') rows.at(-1)!.push(node.attrs.align ?? (right.has(pos) ? 'right' : 'start'))
    })
    expect(rows.length).toBeGreaterThan(0)
    for (const row of rows) expect(row).toEqual(align)
    expect(docToMd(schema.nodeFromJSON(mdToDoc(docToMd(state.doc.toJSON()), T)).toJSON())).toBe(docToMd(state.doc.toJSON()))
  })

  it('keeps the exact long-cell fixture sizes and every row and column', () => {
    expect(longTableCell).toHaveLength(400)
    expect(longTableId).toHaveLength(80)
    const wide = editorState(markdownTableCases.find(c => c.name === '12 columns')!.markdown).doc.firstChild!
    expect(wide.childCount).toBe(3)
    wide.forEach(row => expect(row.childCount).toBe(12))
    expect(editorState(markdownTableCases.find(c => c.name === '1,000 rows')!.markdown).doc.firstChild!.childCount).toBe(1001)
  })

  it('keeps explicit alignment on identifier columns', () => {
    const state = editorState('| ID | Phone |\n| ---: | :---: |\n| 00123 | 4155550123 |')
    expect(alignedCells(state)).toEqual([])
    state.doc.firstChild!.forEach(row => expect([row.child(0).attrs.align, row.child(1).attrs.align]).toEqual(['right', 'center']))
  })

  it('pastes explicit left, right and center columns alongside numeric inference', () => {
    const source = markdownTableCases.find(c => c.name === 'Explicit and inferred alignment')!.markdown
    let state = editorState('')
    const pasted = schema.nodeFromJSON(mdToDoc(source, T))
    state = state.apply(state.tr.replaceSelection(new Slice(pasted.content, 0, 0)))
    expect(docToMd(state.doc.toJSON())).toBe(source)
    expect(alignedCells(state)).toEqual(['Inferred', '42', '84'])
  })

  it('does not mistake arbitrary words or annotated non-numbers for amounts', () => {
    for (const value of ['FOO 50', '50 FOO', 'TBD¹', 'Unlimited*', '1.2.3¹', 'Q3†']) {
      expect(alignedCells(editorState(column(['12', value])))).toEqual([])
    }
  })

  it('typing, deleting and undoing a word recomputes alignment without changing history', () => {
    const src = column(['12', '25'])
    let state = EditorState.create({ schema, doc: schema.nodeFromJSON(mdToDoc(src, T)), plugins: [tableNumbers, history()] }), end = 0
    state.doc.descendants((node, pos) => { if (node.isText && node.text === '25') end = pos + node.nodeSize })
    state = state.apply(state.tr.insertText(' seats', end))
    expect(alignedCells(state)).toEqual([])
    state = state.apply(closeHistory(state.tr).delete(end, end + 6))
    expect(alignedCells(state)).toEqual(['Value', '12', '25'])
    const dispatch = (tr: typeof state.tr) => { state = state.apply(tr) }
    expect(undo(state, dispatch)).toBe(true)
    expect(alignedCells(state)).toEqual([])
    expect(undo(state, dispatch)).toBe(true)
    expect(alignedCells(state)).toEqual(['Value', '12', '25'])
    expect(docToMd(state.doc.toJSON())).toBe(src)
    expect(redo(state, dispatch)).toBe(true)
    expect(alignedCells(state)).toEqual([])
  })

  it('keeps the text around it, and marks inside cells', () => {
    const src = ['## Numbers', '', '| Who | Note |', '|:---|---:|', '| **Ana** | owns [the deck](https://x.co) |', '', 'After the table']
    const doc = mdToDoc(src.join('\n'), T)
    expect(doc.content!.map(b => b.type)).toEqual(['heading', 'paragraph', 'table', 'paragraph', 'paragraph'])
    const ana = doc.content![2].content![1].content![0].content![0].content![0]
    expect(ana).toEqual({ type: 'text', text: 'Ana', marks: [{ type: 'bold' }] })
    expect(docToMd(doc)).toBe(['## Numbers', '', '| Who | Note |', '| :--- | ---: |', '| **Ana** | owns [the deck](https://x.co) |', '', 'After the table'].join('\n'))
  })

  it('a pipe inside a cell survives the round trip', () => {
    const src = ['| Cmd | Means |', '| --- | --- |', '| a \\| b | either |'].join('\n')
    const doc = mdToDoc(src, T)
    expect(doc.content![0].content![1].content![0]).toEqual(cell('tableCell', 'a | b'))
    expect(docToMd(doc)).toBe(src)
  })

  it('short rows are filled out to the header width, and rows without outer pipes still count', () => {
    const doc = mdToDoc(['A | B', '--- | ---', 'only one |', 'not a row'].join('\n'), T)
    expect(doc.content!.map(b => b.type)).toEqual(['table', 'paragraph'])
    expect(doc.content![0].content![1]).toEqual({ type: 'tableRow', content: [cell('tableCell', 'only one'), cell('tableCell', '')] })
  })

  it('pipes without a separator line stay plain text', () => {
    expect(mdToDoc('a | b\nc | d', T).content!.map(b => b.type)).toEqual(['paragraph', 'paragraph'])
  })

  it('other readers (chat, search, export) keep tables as text unless they ask for them', () => {
    expect(mdToDoc(md).content!.every(b => b.type === 'paragraph')).toBe(true)
  })

  it('while a table streams in, its header shows as text until the separator arrives', () => {
    expect(mdToDoc('| A | B |\n| -', { ...T, streaming: true }).content![0].type).toBe('paragraph')
    expect(mdToDoc('| A | B |\n| --- | --- |\n| 1', { ...T, streaming: true }).content![0].type).toBe('table')
  })
})
