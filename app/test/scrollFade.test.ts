import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('shares the page scroll viewport and tab fade, keeping standalone transcript fades', () => {
  const read = (path: string) => readFileSync(new URL(`../src/renderer/src/${path}`, import.meta.url), 'utf8')
  const css = read('workspace.css')
  const frame = css.match(/^\.note-reading-frame \{ (position[^}]+)\}/m)![1]
  expect(frame).toContain('margin:0 calc(')
  expect(frame).toContain('padding:0 2px')
  expect(css).toContain('.note-reading-clip { min-height:100%;border-radius:10px; }')
  expect(read('styles.css')).toMatch(/\.note-primary-tabs::after \{[^}]*block-size:20px;[^}]*pointer-events:none;/)
  expect(read('components/NoteReadingPane.tsx')).not.toContain('<ScrollFade')
  expect(read('components/Transcript.tsx')).toContain('<ScrollFade enabled={!scroll && active && loaded}><ol')
  expect(read('components/ScrollFade.tsx')).toContain('size = 20')
})

it('keeps note text and footer controls at their existing insets', () => {
  const css = readFileSync(new URL('../src/renderer/src/workspace.css', import.meta.url), 'utf8')
  // The former 4px scrollbar is gone; end padding stays aligned and clears the floating controls.
  expect(css).toContain('.note-reading-frame .note-notes-body { max-width:none;padding-block:22px 90px;padding-inline:12px; }')
  expect(css).not.toContain('.note-summary-rim')
  expect(css).not.toContain('.ask-border')
  expect(css).not.toContain('.note-reading-frame::before')
  expect(css).not.toContain('.note-summary-status')
  expect(css).not.toContain('data-has-summary')
  expect(css).toMatch(/\.note-latest \{[^}]*bottom:18px;/)
})
