import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Who said what, after the meeting: voices told apart before the summary (voices/, here the fake stand-in
 * YOGURT_FAKE_VOICES).
 */
const main = join(import.meta.dirname, '../out/main/index.js')
const zoom = { bundleId: 'us.zoom.xos', name: 'zoom.us' }

async function launch(env: Record<string, string> = {}) {
  const userData = mkdtempSync(join(tmpdir(), 'yogurt-e2e-'))
  const app = await electron.launch({ args: [main], env: { ...process.env, YOGURT_FAKE: '1', YOGURT_USER_DATA: userData, ...env } })
  const page = await app.firstWindow()
  await expect(page.getByTestId('home')).toBeVisible()
  return { app, page }
}
const fake = <T>(app: ElectronApplication, fn: string, arg?: unknown): Promise<T> =>
  app.evaluate((_e, [fn, arg]) => (globalThis as unknown as Record<string, Record<string, (a?: unknown) => unknown>>).__fake__[fn as string](arg), [fn, arg] as const) as Promise<T>
const windowOf = async (app: ElectronApplication, hash: string): Promise<Page> => {
  for (let i = 0; i < 100; i++) {
    const w = app.windows().find((p) => p.url().includes(hash))
    if (w) return w
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`no ${hash} window`)
}
const whoOf = (page: Page, text: string) => page.getByTestId('transcript-turn').filter({ has: page.getByTestId('transcript-line').filter({ hasText: text }) }).getByTestId('transcript-who')

/** a meeting whose other side the call app never named (no Accessibility), stopped, its transcript open */
async function finished(app: ElectronApplication, page: Page) {
  await fake(app, 'signals', { micApps: [zoom], events: [] })
  await (await windowOf(app, '#prompt')).getByTestId('prompt-take-notes').click()
  await page.getByRole('tab', { name: 'Transcript', exact: true }).click()
  await expect(page.getByTestId('transcript-line').filter({ hasText: 'She will send a draft' })).toBeVisible({ timeout: 40_000 })
  await page.getByTestId('note-stop').click()
}

// voices are told apart only in a room on one microphone: on a call the other side is already its own track, and
// numbering its voices got people wrong
test('on a call the voices number no one: a meeting whose call app named no one stays Them, with telling speakers apart on', async () => {
  const { app, page } = await launch({ YOGURT_FAKE_AX: 'denied', YOGURT_FAKE_VOICES: '1' })
  try {
    await finished(app, page)
    await page.getByTestId('note-transcript-toggle').click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', /^(stopped|done)$/)
    await expect(whoOf(page, 'The site goes live on Tuesday')).toHaveText('Them')
    await expect(whoOf(page, 'She will send a draft')).toHaveText('Them')
  } finally { await app.close() }
})

test('without the voices, a meeting whose call app named no one stays Them', async () => {
  const { app, page } = await launch({ YOGURT_FAKE_AX: 'denied' })
  try {
    await finished(app, page)
    await page.getByTestId('note-transcript-toggle').click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', /^(stopped|done)$/)
    await expect(whoOf(page, 'The site goes live on Tuesday')).toHaveText('Them')
  } finally { await app.close() }
})

test('the mic\'s own turns are always You, and no name can be clicked to change it', async () => {
  const { app, page } = await launch({ YOGURT_FAKE_AX: 'denied' })
  try {
    await finished(app, page)
    await page.getByTestId('note-transcript-toggle').click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', /^(stopped|done)$/)
    const mine = page.getByTestId('transcript-turn').filter({ has: page.getByTestId('transcript-line').filter({ hasText: 'Can we go over the launch plan' }) }).getByTestId('transcript-who')
    await expect(mine).toHaveText('You')
    expect(await mine.evaluate((el) => el.tagName)).toBe('SPAN')
  } finally { await app.close() }
})

test('Tell speakers apart is a switch in Recording & notes, and Settings has no Beta section while it has nothing to try', async () => {
  const { app, page } = await launch()
  try {
    await fake(app, 'go', '/settings/recording')
    const panel = page.getByTestId('settings-page-recording')
    await expect(panel).toBeVisible()
    await expect(page.getByTestId('settings-nav-beta')).toHaveCount(0)
    const toggle = panel.getByTestId('settings-speakers-apart-toggle')
    await expect(panel.getByTestId('settings-speakers-apart')).toContainText('For in-person meetings recorded on one microphone')
    const was = await toggle.getAttribute('aria-checked')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-checked', was === 'true' ? 'false' : 'true')
  } finally { await app.close() }
})
