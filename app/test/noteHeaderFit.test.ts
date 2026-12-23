import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { Children, isValidElement, type ReactNode } from 'react'
import type { Meeting } from '../src/shared/types'
import { NoteDate } from '../src/renderer/src/components/NoteDate'

vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useState: (value: unknown) => [value, vi.fn()], useRef: () => ({ current: null }), useCallback: (fn: unknown) => fn,
  useLayoutEffect: () => {},
}))
vi.mock('../src/renderer/src/motion', () => ({ usePopoverPresence: () => ({}) }))
vi.mock('../src/renderer/src/useNoteCalendar', () => ({ useNoteCalendar: () => ({}) }))
afterEach(() => vi.unstubAllGlobals())

type ChipChild = { className?: string; children?: ReactNode; ref?: (el: HTMLElement) => (() => void) | undefined }
function findName(node: ReactNode): ChipChild | undefined {
  if (!isValidElement<ChipChild>(node)) return
  if (node.props.className === 'note-date-chip-name') return node.props
  return Children.toArray(node.props.children).map(findName).find(Boolean)
}

it('keeps the full linked name accessible while a bounded property value ellipsizes', () => {
  const eventTitle = 'BOWLS AND DOMION — a very long meeting title'
  const date = NoteDate({ m: { startedAt: Date.now(), eventId: 'linked', eventTitle } as Meeting })
  expect(findName(date)?.children).toBe(eventTitle)
  const css = readFileSync(new URL('../src/renderer/src/styles.css', import.meta.url), 'utf8')
  expect(css).toMatch(/\.note-properties>div \{[^}]*grid-template-columns:110px minmax\(0,1fr\)/)
  expect(css).toMatch(/\.note-properties dd \{[^}]*min-width:0/)
  expect(css).toMatch(/\.note-date-chip-label \{[^}]*min-width:0;[^}]*overflow:hidden;[^}]*text-overflow:ellipsis/)
  const note = readFileSync(new URL('../src/renderer/src/screens/Note.tsx', import.meta.url), 'utf8')
  expect(note).toMatch(/<dl className="note-properties"[^]*<dt>\{t\('Meeting'\)\}<\/dt>[^]*<dt>\{t\('People'\)\}<\/dt>[^]*<dt>\{t\('Folder'\)\}<\/dt>[^]*<\/dl>/)
})

it('anchors wrapped actions to the inline end in both writing directions', () => {
  const css = readFileSync(new URL('../src/renderer/src/styles.css', import.meta.url), 'utf8')
  const actions = css.match(/\.note-header-actions \{([^}]+)\}/)?.[1]
  expect(actions).toContain('margin-inline-start:auto')
  expect(actions).toContain('justify-content:flex-end')
})
