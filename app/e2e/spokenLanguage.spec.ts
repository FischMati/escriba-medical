import { openFromCorner } from './cornerNavigation'
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const main = join(import.meta.dirname, '../out/main/index.js')

async function launch(userData = mkdtempSync(join(tmpdir(), 'yogurt-spoken-')), system?: string) {
  const app = await electron.launch({ args: [main], env: { ...process.env, YOGURT_FAKE: '1', YOGURT_USER_DATA: userData, ...(system ? { YOGURT_SYSTEM_LANGUAGES: system } : {}) } })
  const page = await app.firstWindow()
  await expect(page.getByTestId('home')).toBeVisible()
  return { app, page, userData }
}
const fake = <T>(app: ElectronApplication, fn: string, arg?: unknown): Promise<T> =>
  app.evaluate((_e, [fn, arg]) => (globalThis as unknown as Record<string, Record<string, (a?: unknown) => unknown>>).__fake__[fn as string](arg), [fn, arg] as const) as Promise<T>
const languages = async (app: ElectronApplication) => (await fake<{ languages: string[] }>(app, 'prompts')).languages
const saved = (userData: string) => JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')).spoken

test('the spoken language picker: English only, another language or Auto for the recording going on, remembered and shown in Settings', async () => {
  const a = await launch()
  const { app, page } = a
  try {
    await page.evaluate(() => window.yogurt.settings.setSpoken('en'))
    await page.locator('#workspace-actions').getByRole('button', { name: 'Record', exact: true }).click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    await expect(page.getByTestId('spoken-name')).toHaveText('English')
    // whisper is told English, nothing is detected
    await expect.poll(async () => (await languages(app)).length, { timeout: 30_000 }).toBeGreaterThan(0)
    expect(new Set(await languages(app))).toEqual(new Set(['en']))

    await page.getByTestId('spoken-chip').click()
    const menu = page.getByTestId('spoken-menu')
    await expect(menu).toBeVisible()
    await expect(page.getByTestId('spoken-en')).toContainText('English only')
    await expect(page.getByTestId('spoken-en')).toContainText('Highest quality')
    await expect(page.getByTestId('spoken-en')).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByTestId('spoken-multi')).toContainText('Other language')
    await expect(page.getByTestId('spoken-multi')).toContainText('99 languages supported')
    await expect(page.getByTestId('spoken-multi')).toHaveAttribute('title', /not in English/)
    await expect(page.getByTestId('spoken-multi-info')).toHaveCount(0)

    // Multi-language turns the menu into the list to pick from: Auto first, then every other language
    // by name, in a list that scrolls inside the menu. Nothing changes until one is picked.
    const told = (await languages(app)).length
    await page.getByTestId('spoken-multi').click()
    // (a hidden test window never has focus itself, so the element is read instead)
    const focused = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.testid)
    const active = () => page.evaluate(() => document.querySelector<HTMLElement>('[data-testid="spoken-menu"] [data-active]')?.dataset.code)
    await expect.poll(focused).toBe('spoken-languages')
    await expect(page.getByTestId('spoken-filter')).toHaveCount(0)
    await expect(page.getByTestId('spoken-en')).toHaveCount(0)
    await expect(page.getByTestId('spoken-auto')).toContainText('Auto')
    // Auto says what it does, on one line that fits
    await expect(page.getByTestId('spoken-auto-about')).toHaveText('Detects the language as it changes')
    expect(await page.getByTestId('spoken-auto-about').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await expect(page.getByTestId('spoken-language')).toHaveCount(98)
    await expect(page.getByTestId('spoken-language').first()).toHaveText('Afrikaans')
    expect(await page.getByTestId('spoken-languages').evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
    expect(await menu.evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight })).toBe(true)
    expect(await page.evaluate(() => window.yogurt.settings.get().then((p) => p.spoken))).toBe('en')
    // back to the two choices: the row at the top, or Escape, which closes only from there
    await page.getByTestId('spoken-back').click()
    await expect(page.getByTestId('spoken-en')).toHaveAttribute('aria-checked', 'true')
    await page.getByTestId('spoken-multi').click()
    await page.keyboard.press('Escape')
    await expect.poll(focused).toBe('spoken-en')
    await page.getByTestId('spoken-multi').click()
    // Auto: the recording going on detects from its next words, and the choice is kept for the next ones
    await expect.poll(active).toBe('multi')
    await page.getByTestId('spoken-auto').click()
    await expect(menu).toHaveCount(0)
    await expect(page.getByTestId('spoken-name')).toHaveText('Auto')
    await expect.poll(() => saved(a.userData)).toBe('multi')
    await expect.poll(async () => (await languages(app)).slice(told), { timeout: 30_000 }).toContain('auto')
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')

    // the keyboard: the two choices open on the checked one, which says what is picked; the arrow keys move through the list, Enter pins the one they are on
    await page.getByTestId('spoken-chip').click()
    await expect.poll(focused).toBe('spoken-multi')
    await expect(page.getByTestId('spoken-picked')).toHaveText('Auto')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('spoken-auto')).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('End')
    await expect.poll(active).not.toBe('multi')
    await page.keyboard.press('Home')
    await expect.poll(active).toBe('multi')
    for (let i = 0; i < 99 && await active() !== 'de'; i++) await page.keyboard.press('ArrowDown')
    await expect.poll(active).toBe('de')
    const pinned = (await languages(app)).length
    await page.keyboard.press('Enter')
    await expect(menu).toHaveCount(0)
    await expect(page.getByTestId('spoken-name')).toHaveText('German')
    await expect.poll(() => saved(a.userData)).toBe('de')
    // told German from the next words: nothing guessed
    await expect.poll(async () => (await languages(app)).slice(pinned), { timeout: 30_000 }).toContain('de')

    // the language pinned shows under Multi-language, and the list opens on it, scrolled into view
    await page.getByTestId('spoken-chip').click()
    await expect(page.getByTestId('spoken-picked')).toHaveText('German')
    await page.getByTestId('spoken-multi').click()
    const german = page.locator('[data-testid="spoken-language"][data-code="de"]')
    await expect(german).toHaveAttribute('aria-selected', 'true')
    await expect(german).toBeInViewport()
    await expect.poll(active).toBe('de')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)

    // Settings shows the same choice in the same menu, and changes it back
    await page.getByTestId('note-stop').click()
    await openFromCorner(page, 'settings-open', 'recording')
    const picker = page.getByTestId('settings-spoken')
    await expect(picker).toHaveText('German')
    await picker.click()
    await page.getByTestId('spoken-multi').click()
    await expect(german).toBeInViewport()
    await page.getByTestId('spoken-back').click()
    await page.getByTestId('spoken-en').click()
    await expect(picker).toHaveText('English only')
    await expect.poll(() => saved(a.userData)).toBe('en')
    await picker.click()
    await page.getByTestId('spoken-multi').click()
    await page.locator('[data-testid="spoken-language"][data-code="es"]').click()
    await expect(picker).toHaveText('Spanish')
    await expect.poll(() => saved(a.userData)).toBe('es')
    await picker.click()
    await page.getByTestId('spoken-multi').click()
    await page.getByTestId('spoken-auto').click()
    await expect(picker).toHaveText('Auto')
    await expect.poll(() => saved(a.userData)).toBe('multi')
  } finally { await app.close() }

  // after a relaunch the next recording starts in Multi-language
  const b = await launch(a.userData)
  try {
    await b.page.locator('#workspace-actions').getByRole('button', { name: 'Record', exact: true }).click()
    await expect(b.page.getByTestId('spoken-name')).toHaveText('Auto')
    await expect.poll(async () => (await languages(b.app)).length, { timeout: 30_000 }).toBeGreaterThan(0)
    expect(new Set(await languages(b.app))).toEqual(new Set(['auto']))
  } finally { await b.app.close() }
})

test('a language pinned: the interface\'s own comes first after Auto, and whisper is told it', async () => {
  const { app, page, userData } = await launch(undefined, 'es-ES')
  try {
    await page.evaluate(() => window.yogurt.settings.setSpoken('en'))
    await page.locator('#workspace-actions').getByRole('button', { name: 'Grabar', exact: true }).click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    await page.getByTestId('spoken-chip').click()
    // the list lands beneath the pointer: a second click without moving it picks nothing
    await page.getByTestId('spoken-multi').dblclick()
    await expect(page.getByTestId('spoken-auto')).toBeVisible()
    expect(await page.evaluate(() => window.yogurt.settings.get().then((p) => p.spoken))).toBe('en')
    const own = page.getByTestId('spoken-language').first()
    await expect(own).toHaveText('Español')
    await expect(own).toHaveAttribute('aria-selected', 'false')
    const told = (await languages(app)).length
    await own.click()
    await expect(page.getByTestId('spoken-name')).toHaveText('Español')
    await expect.poll(() => saved(userData)).toBe('es')
    // told Spanish from the next words: nothing guessed, nothing translated
    await expect.poll(async () => (await languages(app)).slice(told), { timeout: 30_000 }).toContain('es')
    expect((await languages(app)).slice(told)).not.toContain('auto')
  } finally { await app.close() }
})
