import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const css = readFileSync(new URL('../src/renderer/src/styles.css', import.meta.url), 'utf8')
it('lays out a fixed header above the content viewport at every window height, without measured sticky offsets', () => {
  expect(css).toMatch(/\.note-reading-area \{[^}]*flex-direction:column;[^}]*min-height:0;/)
  expect(css).toMatch(/\.note-tabs-header \{[^}]*position:relative;[^}]*z-index:2;[^}]*flex:none;/)
  expect(css).toMatch(/\.note-page-scroll \{[^}]*scroll-padding-block-start:20px;/)
  expect(css).not.toMatch(/--note-heading-height|--note-tabs-height/)
  expect(css).not.toMatch(/\.note-(?:header|tabs-header)[^{]*\{[^}]*position:sticky/)
  expect(css).toContain('@media (forced-colors:active) { .note-primary-tabs::after { display:none; } }')
})
it('uses one page viewport and leaves the floating player outside it', () => {
  expect(css).toMatch(/\.note-page-scroll \{[^}]*overflow-y:auto;[^}]*scrollbar-gutter:stable both-edges;/)
  expect(css).toContain('.note-page-scroll .transcript-inline [data-testid="transcript"] { overflow:visible; }')
  expect(css).toContain('.main-window .note-notes-pane { overflow:visible; }')
  expect(css).toContain('.note-footer>.transcript-player-dock { background:transparent; }')
})

it('keeps long folder suggestions within their existing limit inside the labeled property row', () => {
  expect(css).toMatch(/\.note-properties \.note-folder-proposal \{[^}]*max-width:min\(256px,100%\)/)
})
