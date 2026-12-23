import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const read = (file: string) => readFileSync(new URL(`../src/renderer/src/${file}`, import.meta.url), 'utf8')
const css = read('styles.css'), workspace = read('workspace.css')

it.each(['hover', 'active'])('keeps legacy neutral %s styles out of every purple recorder segment', state => {
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]+)\}/g)].filter(([, selector, body]) => selector.includes('.note-recording-group[data-recording=true] .note-record-action:' + state) && /background:var\(--control-/.test(body))
  expect(rules).toHaveLength(1)
  expect(rules[0][1]).toContain(':not(:where(.workspace-recorder *))')
  expect(rules[0][1]).toContain(':not(:where(#workspace-actions[data-recorder-swap] *))')
  expect(workspace).toContain('.workspace-recorder .note-record-action[aria-pressed=true] { background:#FFFFFF26;color:var(--primary-ink); }')
  expect(workspace).toMatch(/\.workspace-recorder \.note-record-action:is\(:hover,:active\)[^{]+\{ background:var\(--primary-hover\);color:var\(--primary-ink\); \}/)
})

it('shares the corner menu surface and rows across recorder and title-bar menus', () => {
  for (const file of ['CornerMenu', 'StartRecording', 'MicMenu', 'SpokenMenu', 'NoteMenu', 'ShareMenu', 'ShareDialog']) {
    expect(read(`components/${file}.tsx`), file).toContain('menu-entry workspace-menu')
  }
  expect(css).toMatch(/\.menu-entry:is\(\[role="menu"\],\.workspace-menu\) \{[^}]*border-radius:9px;padding:5px;[^}]*box-shadow:var\(--shadow\)/)
  expect(css).toMatch(/\.workspace-menu :is\([^}]+gap:10px/)
  expect(css).toContain('.workspace-menu svg { width:15px;height:15px;flex:none;color:var(--muted); }')
  expect(css).toContain('.workspace-menu-divider { height:1px;margin:4px 0;background:var(--line); }')
  expect(read('components/SpokenMenu.tsx')).not.toContain('ask-picker ask-selector')
  // Share is the only trigger; More remains its own menu.
  expect(read('components/ShareMenu.tsx')).not.toContain('data-testid="share-export-menu"')
  expect(read('components/ShareMenu.tsx')).toMatch(/data-testid="share-button"[^<]*aria-haspopup="menu"/)
})
