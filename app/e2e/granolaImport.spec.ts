import { closeSettings } from './cornerNavigation'
import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

for (const width of [1100, 720]) for (const theme of ['light', 'dark'] as const) test(`Granola clears its card and remembers CSV imports (${width}, ${theme})`, async ({}, info) => {
  const app = await electron.launch({ args: [join(import.meta.dirname, '../out/main/index.js')], env: {
    ...process.env, YOGURT_FAKE: '1', YOGURT_FAKE_GRANOLA: '1', YOGURT_USER_DATA: mkdtempSync(join(tmpdir(), 'yogurt-granola-')),
  } })
  try {
    const page = await app.firstWindow()
    const prompt = page.getByRole('article', { name: 'Use Granola?', exact: true })
    const settings = page.getByTestId('import-settings')
    const result = settings.locator('.granola-result').getByRole('status')
    const anyCard = page.getByRole('article', { name: 'Use Granola?', exact: true, includeHidden: true })
    await page.evaluate(() => window.yogurt.nav.go('/meetings'))
    await expect(page.getByTestId('home')).toBeVisible()
    await page.setViewportSize({ width, height: width === 720 ? 520 : 760 })
    await page.emulateMedia({ colorScheme: theme })
    if (width === 720) {
      await expect(page.locator('#workspace-sidebar')).toHaveAttribute('aria-hidden', 'true')
      await expect(prompt).toHaveCount(0)
      await expect(anyCard).not.toBeInViewport()
      await page.getByTestId('sidebar-expand').click()
    }
    await expect(prompt).toBeInViewport()
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
    await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(theme === 'dark')
    await page.screenshot({ path: info.outputPath('granola-card-' + width + '-' + theme + '.png') })
    await prompt.getByRole('button', { name: 'Import now', exact: true }).click()
    await expect(page.getByTestId('settings-page-import').getByRole('heading', { name: 'Import', exact: true })).toBeInViewport()
    await expect(settings.getByRole('combobox', { name: 'Import from', exact: true })).toHaveText('Granola')
    await closeSettings(page)
    await expect(page.getByTestId('home')).toBeVisible()
    await expect.poll(() => page.evaluate(() => window.yogurt.granola.offer())).toBe(false)
    await expect(anyCard).toHaveCount(0)
    await page.reload()
    await expect(page.getByTestId('home')).toBeVisible({ timeout: 15_000 })
    await expect.poll(() => page.evaluate(() => window.yogurt.granola.offer())).toBe(false)
    await expect(anyCard).toHaveCount(0)
    await page.evaluate(() => window.yogurt.nav.go('/settings/import'))
    await expect(settings.getByRole('combobox', { name: 'Import from', exact: true })).toHaveText('Granola')
    await expect(settings.getByRole('button', {name:'Connect Granola'})).toBeInViewport()
    await expect(settings.getByRole('button', {name:'Connect Granola'})).toBeEnabled()
    await expect(settings.getByRole('radio', {name:'Connect', exact:true})).toBeChecked()
    await settings.locator('.granola-picker label').filter({hasText:'API key'}).click()
    await expect(settings.locator('input[type=password]')).toBeVisible()
    await settings.locator('.granola-picker label').filter({hasText:'CSV'}).click()
    await expect(settings.getByRole('radio', {name:'CSV', exact:true})).toBeChecked()
    await expect(settings.locator('input[type=password]')).toHaveCount(0)
    await expect(settings.getByRole('button', { name: 'Choose CSV' })).toBeInViewport()
    await page.screenshot({ path: info.outputPath('granola-settings-' + width + '-' + theme + '.png') })
    const file = { name: 'example.csv', mimeType: 'text/csv', buffer: Buffer.from('document_id,document_title,summary\na,Paper samples,Picked cobalt\nb,Blank,') }
    await settings.locator('.granola-picker label').filter({hasText:'CSV'}).click()
    await expect(settings.getByRole('button', {name:'Choose CSV'})).toBeEnabled()
    await settings.locator('input[type=file]').setInputFiles(file)
    await expect(result).toHaveText('Added 1 meeting')
    await settings.locator('summary').click()
    await expect(settings.locator('details')).toContainText('Blank')
    await expect(settings.getByRole('button', {name:'Import again'})).toBeEnabled()
    await settings.locator('input[type=file]').setInputFiles(file)
    await expect(result).toContainText('Added 0 meetings')
    await expect(result).toContainText('1 was already here.')
    await closeSettings(page)
    await expect(page.getByTestId('home')).toBeVisible()
    await expect(page.getByTestId('past-note').filter({ hasText: 'Paper samples' })).toBeVisible()
    await expect(page.getByRole('article', {name:'Use Granola?', exact:true, includeHidden:true})).toHaveCount(0)
  } finally { await app.close() }
})

for (const action of ['skip','csv'] as const) test('optional first-run Granola step: ' + action, async () => {
  const app = await electron.launch({ args: [join(import.meta.dirname, '../out/main/index.js')], env: {
    ...process.env, YOGURT_FAKE:'1', YOGURT_FAKE_PLATFORM:'darwin', YOGURT_FAKE_GRANOLA:'1', YOGURT_FAKE_PERMISSIONS:'granted',
    YOGURT_FAKE_CALENDAR:'granted', YOGURT_USER_DATA:mkdtempSync(join(tmpdir(), 'yogurt-granola-first-run-')),
  } })
  try {
    const page = await app.firstWindow()
    await page.getByTestId('intro-next').click()
    const step = page.getByTestId('granola-onboarding')
    await expect(step.getByRole('img', { name: 'Step 2 of 2', exact: true })).toBeVisible()
    await expect(step.locator('.ob-stage .ob-card')).toHaveCount(1)
    await expect(step.getByRole('button', {name:'Connect Granola'})).toBeEnabled()
    await expect(step.getByRole('radio', {name:'Connect', exact:true})).toBeChecked()
    await step.locator('.granola-picker label').filter({hasText:'API key'}).click()
    await expect(step.locator('input[type=password]')).toBeVisible()
    await step.locator('.granola-picker label').filter({hasText:'CSV'}).click()
    await expect(step.locator('input[type=password]')).toHaveCount(0)
    if (action === 'skip') await step.getByRole('button', {name:'Skip'}).click()
    else {
      const chooser = page.waitForEvent('filechooser')
      await step.getByRole('button', {name:'Choose CSV'}).click()
      await (await chooser).setFiles({name:'fixture.csv',mimeType:'text/csv',buffer:Buffer.from('document_id,document_title,summary\nsample,Synthetic note,Meeting summary')})
      await expect(step.getByRole('heading')).toHaveText('All set')
      await expect(step.locator('.ob-stage').getByText('Synthetic note')).toBeVisible()
      await step.getByRole('button', {name:'Continue'}).click()
    }
    await expect(page.getByTestId('home')).toBeVisible({timeout:15_000})
    await expect(page.getByRole('article', {name:'Use Granola?', exact:true, includeHidden:true})).toHaveCount(0)
    await page.evaluate(() => window.yogurt.nav.go('/settings/import'))
    const settings = page.getByTestId('import-settings')
    const result = settings.locator('.granola-result').getByRole('status')
    if (action === 'csv') {
      await expect(settings.getByRole('radio', {name:'CSV', exact:true})).toBeChecked()
      await expect(result).toHaveText('Added 1 meeting')
    }
    await settings.locator('.granola-picker label').filter({hasText:'Connect'}).click()
    await expect(settings.getByRole('button', {name:'Connect Granola'})).toBeEnabled()
    await settings.locator('.granola-picker label').filter({hasText:'API key'}).click()
    await expect(settings.locator('input[type=password]')).toBeVisible()
    await settings.locator('.granola-picker label').filter({hasText:'CSV'}).click()
    await expect(settings.getByRole('radio', {name:'CSV', exact:true})).toBeChecked()
    await expect(settings.locator('input[type=password]')).toHaveCount(0)
    await expect(settings.getByRole('button', {name:action === 'csv' ? 'Import again' : 'Choose CSV'})).toBeEnabled()
    if (action === 'csv') await expect(result).toHaveText('Added 1 meeting')
  } finally { await app.close() }
})
