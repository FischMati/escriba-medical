import { useEffect, useState, useRef, createElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { AnnouncementCard, Announcements, type Announcement } from '../src/renderer/src/components/Announcements'
import { toasts } from '../src/renderer/src/components/TrashToast'
import { LOCALES, setLanguage, t } from '../src/shared/i18n'
import { brandText } from '../src/escriba/brand'
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), useState: vi.fn(), useEffect: vi.fn(), useRef: vi.fn() }))
vi.mock('../src/renderer/src/components/TrashToast', () => ({ toasts: { add: vi.fn() } }))
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); setLanguage('en') })
async function offer(show: boolean) {
  let visible: boolean | null = null
  const cleared = { current: false }
  vi.mocked(useRef).mockReturnValue(cleared)
  vi.mocked(useState).mockImplementation(() => [visible, (value: unknown) => { visible = value as boolean } ] as never)
  const api = { granola: { offer: vi.fn(async () => show), dismiss: vi.fn(async () => {}), onChange: vi.fn((_refresh: () => void) => () => {}) }, meetings: { onChange: vi.fn((_refresh: () => void) => () => {}) }, nav: { go: vi.fn() } }
  vi.stubGlobal('window', { yogurt: api })
  expect(Announcements({})).toBeNull()
  const cleanup = vi.mocked(useEffect).mock.calls.at(-1)![0]()
  await Promise.resolve()
  const deck = Announcements({})!
  return { api, cards: deck.props.cards as Announcement[], cleanup, render: () => Announcements({})! }
}
function button(node: ReactNode, name: string): ReactElement<{ onClick(): void | Promise<void> }> {
  const el = node as ReactElement<{ className?: string; children?: ReactNode }>
  if (el?.props?.className === name) return el as never
  for (const child of [el?.props?.children].flat(Infinity) as ReactNode[]) { if (!child || typeof child !== 'object') continue; try { return button(child, name) } catch {} }
  throw Error('Button missing: ' + name)
}
it('renders only the eligible real Granola card, with its translated import label in every locale', async () => {
  for (const { id } of LOCALES) {
    setLanguage(id)
    const { cards } = await offer(true)
    expect(cards.map(card => card.id)).toEqual(['granola'])
    const table = JSON.parse(readFileSync(new URL(`../src/shared/locales/${id}.json`, import.meta.url), 'utf8'))
    for (const key of ['Use Granola?', 'Connect Granola to bring your meetings into Yogurt.', 'Import now']) expect(table[key]).toBeTruthy()
    expect(table['Granola notes']).toBeUndefined()
    expect(table['Import from Granola']).toBeUndefined()
    expect(cards[0].title).toBe(table['Use Granola?'])
    expect(cards[0].body).toBe(brandText(table['Connect Granola to bring your meetings into Yogurt.']))
    expect(cards[0].action).toBe(table['Import now'])
    const html = renderToStaticMarkup(createElement(AnnouncementCard, { item:cards[0], dismiss:cards[0].dismiss }))
    expect(html).toContain(t('Import now'))
  }
})
it.each(['announcement-action', 'announcement-dismiss'])('persists clearing through %s and ignores a later true offer', async name => {
  const { api, cards, render } = await offer(true)
  const card = AnnouncementCard({ item:cards[0], dismiss:cards[0].dismiss })
  await button(card, name).props.onClick()
  expect(api.granola.dismiss).toHaveBeenCalledOnce()
  if (name === 'announcement-action') {
    expect(api.nav.go).toHaveBeenCalledExactlyOnceWith('/settings/import')
    expect(api.granola.dismiss.mock.invocationCallOrder[0]).toBeLessThan(api.nav.go.mock.invocationCallOrder[0])
  } else expect(api.nav.go).not.toHaveBeenCalled()
  expect(render().props.cards).toEqual([])
  api.granola.onChange.mock.calls[0][0]()
  await Promise.resolve()
  expect(api.granola.offer).toHaveBeenCalledTimes(2)
  expect(render().props.cards).toEqual([])
})
it('keeps Import now retryable if saving the cleared record fails', async () => {
  const { api, cards, render } = await offer(true)
  api.granola.dismiss.mockRejectedValueOnce(Error('disk full'))
  await cards[0].open()
  expect(api.nav.go).not.toHaveBeenCalled()
  expect(render().props.cards).toHaveLength(1)
  expect(toasts.add).toHaveBeenCalledOnce()
  await cards[0].open()
  expect(api.nav.go).toHaveBeenCalledWith('/settings/import')
  expect(render().props.cards).toEqual([])
})
it('keeps the card absent when the existing Granola eligibility check says no', async () => {
  const { api, cards } = await offer(false)
  expect(api.granola.offer).toHaveBeenCalledOnce()
  expect(cards).toEqual([])
})
it('has no fixture layer or fictional announcement copy in shipped source', () => {
  const source = fileURLToPath(new URL('../src/', import.meta.url))
  function files(dir: string): string[] { return readdirSync(dir, { withFileTypes:true }).flatMap(file => file.isDirectory() ? files(join(dir,file.name)) : [join(dir,file.name)]) }
  for (const file of files(source).filter(file => /\.(tsx?|json|css)$/.test(file))) {
    expect(readFileSync(file,'utf8'), file).not.toMatch(/mockAnnouncements|MockAnnouncements|announcementPreview|YOGURT_MOCK_ANNOUNCEMENTS|This is a temporary announcement\.|Related notes|Weekly recap/)
  }
})
