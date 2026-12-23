import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { SpokenPicker } from '../src/renderer/src/components/SpokenMenu'

it('groups language and search at the tab row end with an 8px gap and a compact search slot', () => {
  const css = readFileSync(new URL('../src/renderer/src/styles.css', import.meta.url), 'utf8')
  expect(css).toMatch(/\.note-primary-tools \{[^}]*margin-inline-start:auto;[^}]*flex:0 1 auto;gap:8px;/)
  expect(css).toMatch(/\.note-transcript-tools \{ width:32px;min-width:32px;flex:none;/)
  expect(css).toContain('.note-primary-tools [data-testid=spoken-chip] { --muted:#515151; }')
  expect(css).toContain('@media (prefers-color-scheme:dark) { .note-primary-tools [data-testid=spoken-chip] { --muted:#b1b1b3; } }')
  expect(css).toContain('.note-reading-area:has([data-find-below=true] .transcript-find[data-open=true]) .transcript-inline [data-testid=transcript] { padding-top:58px; }')
})

it('uses the small muted language label and chevron, without a translate glyph or tab semantics', () => {
  const html = renderToStaticMarkup(createElement(SpokenPicker, { state: ['en', () => {}] }))
  const button = html.match(/<button[^>]*data-testid="spoken-chip"[^>]*>/)![0]
  expect(button).toContain('text-xs leading-5 text-muted')
  expect(button).toContain('px-1.5 py-1')
  expect(button).toContain('aria-haspopup="menu"')
  expect(button).not.toContain('role="tab"')
  expect(html).toContain('data-icon="ChevronDown"')
  expect(html).not.toContain('data-icon="Languages"')
})

it('keeps separate language and search hit targets when two side panels leave a narrow tab row', () => {
  const css = readFileSync(new URL('../src/renderer/src/styles.css', import.meta.url), 'utf8')
  const narrow = css.slice(css.indexOf('@container note-tabs (width < 300px)'))
  expect(narrow).toContain('.note-primary-tools { flex:none;gap:4px;min-width:0; }')
  expect(narrow).toContain('[data-testid=spoken-chip] { width:20px;')
  expect(narrow).toContain('text-overflow:ellipsis;white-space:nowrap;')
  expect(narrow).toContain('clip-path:inset(50%)')
  expect(css).toContain('width:min(376px,var(--note-tools-width,calc(100vw - 60px)))')
})

it('reveals transcript search inside its final bounds without translating a hidden field past the page edge', () => {
  const css = readFileSync(new URL('../src/renderer/src/styles.css', import.meta.url), 'utf8')
  const clip = css.match(/\.transcript-find-clip \{[^}]*\}/g)!.find(rule => rule.includes('position:absolute'))!
  expect(clip).toContain('clip-path:inset(0 0 0 calc(100% - 32px))')
  expect(clip).toContain('transition:clip-path var(--dur-micro) var(--ease-out),opacity var(--dur-micro) var(--ease-out);')
  expect(clip).not.toContain('transform:')
  const field = css.match(/^\.transcript-search-field \{[^}]*\}/m)![0]
  expect(field).not.toMatch(/transform:|transition[^:]*:/)
  expect(css).toContain('--dur-base: 180ms;')
  expect(css).toContain('.transcript-find:dir(rtl) .transcript-find-clip { clip-path:inset(0 calc(100% - 32px) 0 0); }')
  expect(css).toContain('.transcript-find[data-open=true] .transcript-find-clip { opacity:1;pointer-events:auto;clip-path:inset(0);transition-duration:var(--dur-base); }')
})

it('disables only horizontal overscroll on the root and every main page scroll surface', () => {
  const css = readFileSync(new URL('../src/renderer/src/styles.css', import.meta.url), 'utf8')
  expect(css).toContain('html.main-window, .main-window body, .main-window #root { overscroll-behavior-x:none; }')
  const rule = css.match(/\.main-window :is\([^}]*\) \{ overscroll-behavior-x:none; \}/)![0]
  for (const selector of ['.workspace-sidebar-body', '.native-library', '.note-page-scroll', '[data-testid=transcript]', '.ask-page', '.ask-thread', '.chat-history', 'textarea', '.settings-scroll', '.settings-nav-list', '.agenda-scroll', '.agenda-inspector-scroll', '.native-agenda']) expect(rule).toContain(selector)
  expect(rule).not.toMatch(/overscroll-behavior:|overscroll-behavior-y:|overflow:/)
})
