import { expect, it } from 'vitest'
import { toClipboard, withHead } from '../src/shared/exportNotes'

// A copied summary pasted somewhere else had no title, date or people (a Granola comparison, 12-08)
it('a copied summary starts with the meeting title, date and people, like the Markdown file', () => {
  const meeting = { title: 'Launch sync', startedAt: Date.UTC(2026, 11, 8, 17, 0), attendees: [{ name: 'Maya Chen', email: null }, { name: 'Sam Ortiz', email: null }] }
  const { text } = toClipboard(withHead(meeting as never, '## Pricing\n- Keep the free tier'))
  const lines = text.split('\n').filter(Boolean)
  expect(lines[0]).toBe('Launch sync')
  expect(lines[1]).toMatch(/2026/)
  expect(lines[2]).toBe('With: Maya Chen, Sam Ortiz')
  expect(text).toContain('Keep the free tier')
})
