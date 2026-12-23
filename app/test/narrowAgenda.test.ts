import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const css = readFileSync(new URL('../src/renderer/src/workspace.css', import.meta.url), 'utf8')

it('reserves the search button height in the Meetings header when the sidebar is pinned', () => {
  expect(css).toMatch(/\.native-home \.library-page-heading \{[^}]*height:var\(--button-height\);/)
  expect(css).toContain('.workspace:not(.sidebar-collapsed) .home-search { display:none; }')
})

it('keeps Agenda at the right in narrow windows and gives its track back when hidden', () => {
  expect(css).toContain('grid-template-columns:minmax(0,1fr) var(--agenda-track)')
  expect(css).toMatch(/\.workspace-content:has\(>\.workspace-agenda\) \{[^}]*--agenda-track:0px/)
  expect(css).toContain('.workspace-content:has(>.workspace-agenda[data-agenda-open=true]) { --agenda-track:var(--agenda-size); }')
  expect(css).toMatch(/\.home-agenda-panel \{[^}]*grid-column:2;grid-row:1 \/ -1/)
  expect(css).not.toMatch(/\.home-agenda-panel \{[^}]*position:absolute/)
  expect(css).toMatch(/\.workspace-page \{[^}]*grid-area:1 \/ 1 \/ -1 \/ 2;[^}]*min-height:0;min-width:0;/)
  expect(css).not.toMatch(/(?:\.native-library|\.home-note)[^{]*\{[^}]*grid-column:1 \/ -1/)
  expect(css).not.toContain('width:calc(100% - var(--agenda-size))')
  expect(css).toMatch(/\.agenda-scroll \{[^}]*overflow-y:auto/)
})

it('keeps Agenda full height and compacts note actions inside their own toolbar column', () => {
  expect(css).not.toMatch(/\.workspace-toolbar[^{}]*\{[^}]*grid-column:1 \/ -1/)
  expect(css).not.toMatch(/\.home-agenda-panel \{[^}]*inset-block-start:52px/)
  expect(css).toMatch(/\.home-agenda-panel \.agenda-header \{[^}]*height:52px/)
  expect(css).toContain('#workspace-note-actions [data-testid=share-button] { width:28px;padding:0; }')
  expect(css).not.toMatch(/#workspace-note-actions \{[^}]*display:none/)
})

it('reserves native window controls inside the grid toolbar instead of shifting its recorder out of the window', () => {
  const toolbar = css.match(/^\.workspace-toolbar \{([^}]+)\}/m)![1]
  expect(toolbar).toContain('position:absolute')
  expect(toolbar).toContain('inset-inline:0')
  const gridToolbar = css.match(/\.workspace-content:has\(>\.workspace-agenda\)>\.workspace-toolbar \{([^}]+)\}/)![1]
  expect(gridToolbar).toContain('grid-area:1 / 1 / 2 / 2')
  expect(gridToolbar).not.toMatch(/position:(?:relative|static)/)
  expect(css).toContain(':root[data-chrome=overlay] .workspace-toolbar { right:var(--controls-end); }')
  expect(css).toContain(':root[data-chrome=overlay] .workspace:dir(rtl) .workspace-toolbar { right:max(0px,calc(var(--controls-end) - (100vw - 100cqw))); }')
})

it('keeps the Agenda toggle out of the native left controls in RTL and removes its empty hit area on other pages', () => {
  const toggle = css.match(/#workspace-agenda-actions \{([^}]+)\}/)![1]
  expect(toggle).toContain('right:17px')
  expect(toggle).not.toContain('inset-inline-end')
  expect(css).toContain('#workspace-agenda-actions:empty { display:none; }')
  expect(css).toContain('.workspace:dir(rtl).sidebar-collapsed .workspace-toolbar:has(+ #workspace-agenda-actions:not(:empty)) { padding-right:56px; }')
  expect(css).toContain(':root[data-chrome=overlay] #workspace-agenda-actions { right:calc(17px + var(--controls-end)); }')
  expect(css).toContain(':root[data-chrome=overlay] .workspace:dir(rtl) #workspace-agenda-actions { right:calc(17px + max(0px,calc(var(--controls-end) - (100vw - 100cqw)))); }')
})

it('keeps the event list scrolling at the native minimum height and scrolls the whole Agenda at high zoom', () => {
  const rule = css.match(/@media \(max-height:(\d+)px\) \{\s*\.home-agenda-panel>\.native-agenda \{ overflow-y:auto; \}/)!
  const maxHeight = Number(rule[1])
  expect(520).toBeGreaterThan(maxHeight)
  expect(760 / 2).toBeLessThanOrEqual(maxHeight)
  const short = css.slice(rule.index)
  expect(short).toContain('.home-agenda-panel>.native-agenda { overflow-y:auto; }')
  expect(short).toContain('.home-agenda-panel .agenda-scroll { flex:none;min-height:0;overflow:visible; }')
})
it('does not bring back the stacked header at high zoom', () => {
  expect(css).not.toContain('@media (max-width:600px)')
  const panel = css.match(/\.home-agenda-panel \{([^}]+)\}/)![1]
  expect(panel).toContain('grid-row:1 / -1')
  expect(panel).toContain('border-inline-start:1px solid var(--line)')
})

it('slides the fixed calendar column with the same curve and duration as the sidebar, keeping its exit visible', () => {
  expect(css).toContain('justify-self:end;inline-size:var(--agenda-size)')
  expect(css).toContain('transform:translateX(100%);visibility:hidden;pointer-events:none;')
  expect(css).toContain('.workspace-agenda:dir(rtl)[data-agenda-open=false]>.home-agenda-panel { transform:translateX(-100%); }')
  const motion = css.slice(css.indexOf('@media (prefers-reduced-motion:no-preference)', css.indexOf('.home-agenda-panel {')))
  expect(motion).toContain('transition:transform 200ms cubic-bezier(.22,1,.36,1),visibility 0s 200ms;')
  expect(motion).toContain('transition:grid-template-columns 200ms cubic-bezier(.22,1,.36,1);')
  expect(motion).toContain('transition:padding-inline-end 200ms cubic-bezier(.22,1,.36,1);')
})
