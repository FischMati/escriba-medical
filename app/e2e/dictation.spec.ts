import { openFromCorner } from './cornerNavigation'
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const main = join(import.meta.dirname, '../out/main/index.js')
const fake = <T>(app: ElectronApplication, fn: string, arg?: unknown): Promise<T> =>
  app.evaluate((_e, [fn, arg]) => (globalThis as unknown as Record<string, Record<string, (a?: unknown) => unknown>>).__fake__[fn as string](arg), [fn, arg] as const) as Promise<T>

test.skip(process.platform === 'linux', 'dictation is Mac and Windows only')

test('dictation is off until turned on, keeps the shortcut picked, and lists what was dictated', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'yogurt-dictation-'))
  const app = await electron.launch({ args: [main], env: { ...process.env, YOGURT_FAKE: '1', YOGURT_USER_DATA: userData } })
  const page = await app.firstWindow()
  try {
    await expect(page.getByTestId('home')).toBeVisible()
    await openFromCorner(page, 'settings-open', 'dictation')
    const toggle = page.getByTestId('dictation-toggle')
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    // the spoken language is here too, the same setting meetings use
    await expect(page.getByTestId('dictation-settings').getByTestId('settings-spoken')).toHaveText('English only')
    // greyed out with the rest while dictation is off
    await expect(page.getByTestId('dictation-settings').getByTestId('settings-spoken')).toBeDisabled()
    await expect(page.getByTestId('dictation-settings').getByTestId('jargon-input')).toBeDisabled()
    const mac = process.platform === 'darwin'
    await expect(page.getByTestId('dictation-shortcut')).toHaveAccessibleName(mac ? 'Shortcut: ⌘⇧ Space' : 'Shortcut: Ctrl+Shift+Space')
    await expect(page.getByTestId('dictation-shortcut')).toBeDisabled()
    await expect(page.getByTestId('dictation-sounds')).toBeDisabled()
    await expect(page.getByTestId('dictation-history')).toBeVisible()
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByTestId('dictation-settings').getByTestId('settings-spoken')).toBeEnabled()
    await expect(page.getByTestId('dictation-settings').getByTestId('jargon-input')).toBeEnabled()
    await expect(page.getByTestId('dictation-shortcut')).toHaveAccessibleName(mac ? 'Shortcut: ⌘⇧ Space' : 'Shortcut: Ctrl+Shift+Space')

    const chooser = page.getByTestId('dictation-shortcut')
    const presets = page.getByTestId('dictation-shortcut-presets')
    await chooser.press('Enter')
    await expect(chooser).toHaveAttribute('aria-pressed', 'true')
    const recorder = page.getByTestId('dictation-shortcut-recorder')
    await expect(recorder).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(chooser).toBeFocused()
    await presets.press('Enter')
    await expect(page.getByRole('option')).toHaveCount(mac ? 5 : 2)
    await page.keyboard.press('Escape')
    await expect(presets).toBeFocused()
    // the Globe key's own setting matters only when Fn is the shortcut
    await expect(page.getByText('Press 🌐 key to', { exact: false })).toHaveCount(0)
    await presets.click()
    await page.getByRole('option', { name: 'Custom shortcut…', exact: true }).click()
    await expect(recorder).toBeFocused()
    await expect(chooser).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('a')
    await expect(page.getByTestId('dictation-recorder-cue').getByText('Include modifier keys.', { exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(chooser).toHaveAccessibleName(mac ? 'Shortcut: ⌘⇧ Space' : 'Shortcut: Ctrl+Shift+Space')
    await chooser.click()
    await expect(recorder).toBeFocused()
    await page.keyboard.press('Backspace')
    await expect(chooser).toHaveAttribute('aria-pressed', 'false')
    await expect(page.getByTestId('dictation-settings')).toContainText('No shortcut set.')
    expect(JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')).dictation.shortcut).toBe('')

    // A full combination stays visible for confirmation; Enter saves it.
    await chooser.click()
    await expect(recorder).toBeFocused()
    await page.keyboard.press(mac ? 'Meta+Alt+KeyK' : 'Control+Alt+KeyK')
    await expect(recorder).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(chooser).toHaveAccessibleName(mac ? 'Shortcut: ⌘⌥K' : 'Shortcut: Ctrl+Alt+K')
    await expect(chooser).toHaveAttribute('aria-pressed', 'false')
    await expect(chooser).toBeFocused()
    expect(JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')).dictation).toMatchObject({ on: true, shortcut: 'CommandOrControl+Alt+K' })

    // Clearing a custom item must not restore the dropdown's initial recommendation.
    await chooser.click()
    await expect(recorder).toBeFocused()
    await page.keyboard.press('Backspace')
    await expect(chooser).toHaveText('Add shortcut')
    await expect(chooser).toBeFocused()
    await chooser.click()
    await expect(recorder).toBeFocused()
    await page.keyboard.down(mac ? 'Meta' : 'Control')
    await page.keyboard.down('Alt')
    await page.keyboard.down('KeyK')
    await page.keyboard.up(mac ? 'Meta' : 'Control')
    await page.keyboard.up('Alt')
    await page.keyboard.press('Enter')
    await page.keyboard.up('KeyK')
    await expect(chooser).toHaveAccessibleName(mac ? 'Shortcut: ⌘⌥K' : 'Shortcut: Ctrl+Alt+K')
    await expect(chooser).toHaveAttribute('aria-pressed', 'false')

    // a dictation lands in Recent dictations
    await expect(page.getByTestId('dictation-history')).toContainText('What you dictate shows up here')
    await fake(app, 'dictate', 2)
    await expect(page.getByTestId('dictation-item')).toHaveCount(1)
    await expect(page.getByTestId('dictation-item')).toContainText('please send the quarterly report')
    await expect.poll(() => fake<boolean>(app, 'dictationWindow')).toBe(false)
    await page.getByTestId('dictation-item').hover()
    await page.screenshot({ path: join(import.meta.dirname, '../test-results/dictation-settings.png') })
    await page.getByTestId('dictation-clear').click()
    await expect(page.getByTestId('dictation-item')).toHaveCount(0)

    // Saved words can still be managed after the shortcut is released.
    await fake(app, 'dictate', 2)
    await expect(page.getByTestId('dictation-item')).toHaveCount(1)
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    await expect(chooser).toBeDisabled()
    await expect(page.getByTestId('dictation-sounds')).toBeDisabled()
    await page.getByTestId('dictation-item').getByRole('button', { name: 'Delete' }).click()
    await expect(page.getByTestId('dictation-item')).toHaveCount(0)
    await expect(page.getByTestId('dictation-history')).toBeVisible()
    await expect(page.getByTestId('dictation-shortcut')).toHaveAccessibleName(mac ? 'Shortcut: ⌘⌥K' : 'Shortcut: Ctrl+Alt+K')
  } finally { await app.close() }
})
