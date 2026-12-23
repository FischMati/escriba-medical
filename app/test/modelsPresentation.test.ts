import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { LOCALES, setLanguage, t } from '../src/shared/i18n'
import type { LocalModel, ModelInventory } from '../src/shared/models'
import { ModelsSettings, modelSize } from '../src/renderer/src/components/ModelsSettings'

const state = vi.hoisted(() => ({ inventory: undefined as ModelInventory | undefined, selected: undefined as LocalModel | undefined, call: 0 }))
vi.mock('react', async importOriginal => {
  const react = await importOriginal<typeof import('react')>()
  return { ...react, useState: (...args: Parameters<typeof react.useState>) => {
    const index = state.call++
    return index === 0 ? [state.inventory, vi.fn()] : index === 2 ? [state.selected, vi.fn()] : react.useState(...args)
  } }
})
vi.mock('../src/renderer/src/components/LoadingContent', () => ({ LoadingContent: ({ children }: { children: ReactNode }) => children }))
vi.mock('../src/renderer/src/components/Modal', () => ({
  Modal: ({ title, description, children }: { title: string; description: string; children: ReactNode }) => createElement('section', {}, title, description, children),
  ModalClose: ({ children }: { children: ReactNode }) => createElement('button', {}, children),
}))
afterEach(() => { setLanguage('en'); state.inventory = undefined; state.selected = undefined; state.call = 0 })
const model: LocalModel = { id: 'notes', name: 'Example model', purpose: 'Writes summaries and answers questions.', bytes: 5150000000, inUse: false }
function render(rows: LocalModel[], selected?: LocalModel) {
  state.inventory = { models: rows, bytes: rows.reduce((n, m) => n + m.bytes, 0) }; state.selected = selected; state.call = 0
  return renderToStaticMarkup(createElement(ModelsSettings))
}
it('renders actual totals, purpose, usage and the existing accessible download bar', () => {
  const html = render([{ ...model, fraction: 0.42, blocked: 'downloading' }, { ...model, id: 'active', inUse: true, blocked: 'in-use' }])
  expect(html).toContain('10.3 GB on disk')
  expect(html).toContain('Writes summaries and answers questions.')
  expect(html).toContain('In use')
  expect(html).toContain('Downloading · 42%')
  expect(html).toMatch(/class="notes-download-progress" role="progressbar" aria-label="Example model" aria-valuemin="0" aria-valuemax="100" aria-valuenow="42"/)
  expect(html).not.toContain('aria-label="Remove Example model"')
})
it.each([
  { blocked: 'in-use' as const, inUse: true, meta: '5.2 GB · In use' },
  { blocked: 'downloading' as const, fraction: 0.42, meta: 'Downloading · 42%' },
  { blocked: 'busy' as const, meta: '5.2 GB · Preparing…' },
])('shows status without a Remove button when $blocked', ({ meta, ...status }) => {
  const html = render([{ ...model, ...status }])
  expect(html).toContain(meta)
  expect(html).not.toContain('<button')
  expect(html).not.toContain('modal-button')
})
it('offers Remove only for the removable row in a mixed list', () => {
  const html = render([{ ...model, id: 'active', name: 'Current model', inUse: true, blocked: 'in-use' }, model])
  expect(html).not.toContain('aria-label="Remove Current model"')
  expect(html.match(/<button\b/g)).toHaveLength(1)
  expect(html).toContain('aria-label="Remove Example model"')
})
it('explains removal and offers it only when the current inventory allows it', () => {
  expect(render([model], model)).toContain('Your current models keep working, and Escriba Medical downloads this one again if needed.')
  expect(render([model], model)).toContain('modal-button danger')
  for (const blocked of ['in-use', 'downloading', 'busy'] as const) {
    const html = render([{ ...model, blocked }], model)
    expect(html).not.toContain('modal-button danger')
    expect(html).toContain('<button>Close</button>')
  }
})
it('uses local units and numbers at byte, MB and large-model sizes', () => {
  expect(modelSize(0)).toBe('0 byte')
  expect(modelSize(333590944)).toBe('333.6 MB')
  expect(modelSize(63390000000)).toBe('63.4 GB')
  setLanguage('de'); expect(modelSize(5150000000)).toContain('5,2')
})
it('renders all locales with translated text and preserved placeholders', () => {
  const source = ['../src/renderer/src/components/ModelsSettings.tsx', '../src/main/models.ts'].map(file => readFileSync(new URL(file, import.meta.url), 'utf8')).join('\n')
  const keys = [...source.matchAll(/\b(?:t|msg)\('([^']+)'/g)].map(m => m[1])
  for (const locale of LOCALES) {
    setLanguage(locale.id)
    const table = JSON.parse(readFileSync(new URL(`../src/shared/locales/${locale.id}.json`, import.meta.url), 'utf8'))
    for (const key of keys) {
      if (locale.id === 'en') continue
      expect(table[key], `${locale.id}: ${key}`).toBeTruthy()
      expect((table[key].match(/\{\w+\}/g) ?? []).sort()).toEqual((key.match(/\{\w+\}/g) ?? []).sort())
    }
    const html = render([{ ...model, fraction: 0.42 }])
    expect(html).toContain(t('Models'))
    expect(html).not.toContain('{percent}')
    expect(html).not.toContain('{size}')
  }
})
