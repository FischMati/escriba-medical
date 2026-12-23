import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// @everywhere: the whole meeting (record, transcript, notes, the recording to play) on every computer the CI has, with
// the fake recorder, transcriber and notes model. The Windows and Linux runners are those computers; a Mac pretends.
const main = join(import.meta.dirname, '../out/main/index.js')
const platforms = process.platform === 'darwin' ? ['win32', 'linux'] : [process.platform]
const launch = async (platform: string, env: Record<string, string> = {}) => {
  const app = await electron.launch({ args: [main], env: { ...process.env, YOGURT_FAKE: '1', YOGURT_FAKE_PLATFORM: platform, YOGURT_USER_DATA: mkdtempSync(join(tmpdir(), 'yogurt-e2e-')), ...env } })
  const page = await app.firstWindow()
  await expect(page.getByTestId('home')).toBeVisible({ timeout: 15_000 })
  return { app, page }
}
const fake = <T>(app: ElectronApplication, fn: string, arg?: unknown): Promise<T> =>
  app.evaluate((_e, [fn, arg]) => (globalThis as unknown as Record<string, Record<string, (a?: unknown) => unknown>>).__fake__[fn as string](arg), [fn, arg] as const) as Promise<T>
const record = async (page: Page) => {
  await page.getByTestId('new-note').click()
  await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
  return (await page.evaluate(() => window.yogurt.nav.current())).slice('/note/'.length)
}

for (const platform of platforms) {
  test(`@everywhere on ${platform}: record, see the transcript, stop, and get notes and the recording`, async () => {
    const { app, page } = await launch(platform)
    try {
      const id = await record(page)
      await page.getByTestId('note-transcript-toggle').click()
      await expect(page.getByTestId('transcript-line').first()).toBeVisible({ timeout: 20_000 })
      await expect.poll(async () => (await page.evaluate((id) => window.yogurt.transcript.get(id), id)).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(2)
      await page.getByTestId('note-stop').click()
      await expect(page.getByTestId('note-summary-tab')).toHaveAttribute('aria-selected', 'true')
      await expect(page.getByTestId('note-enhanced')).toHaveAttribute('data-status', 'done', { timeout: 30_000 })
      await expect(page.getByTestId('note-enhanced-editor')).not.toBeEmpty()
      await expect.poll(() => page.evaluate((id) => window.yogurt.audio.tracks(id), id), { timeout: 30_000 }).toEqual(['me', 'them'])
    } finally { await app.close() }
  })

  test(`@everywhere on ${platform}: transcribe after Stop and then open the summary`, async () => {
    const { app, page } = await launch(platform)
    try {
      await page.evaluate(() => window.yogurt.settings.setTranscriptionTiming('after-call'))
      const id = await record(page)
      await expect(page.getByTestId('transcript-empty')).toContainText('after you stop recording')
      await page.getByTestId('chat-open').click()
      await expect(page.getByTestId('chat-input')).toHaveAccessibleDescription('Available when the transcript is ready.')
      await expect(page.getByTestId('chat-send')).toBeDisabled()
      await expect(page.getByTestId('chat-suggestion')).toHaveCount(0)
      await page.getByTestId('chat-close').click()
      await page.evaluate(() => window.yogurt.settings.setTranscriptionTiming('live'))
      await expect.poll(() => page.evaluate(async () => (await window.yogurt.widget.state())?.elapsedMs ?? 0), { timeout: 15_000 }).toBeGreaterThan(5000)
      expect(await page.evaluate(id => window.yogurt.transcript.get(id), id)).toHaveLength(0)
      await page.getByTestId('note-stop').click()
      await expect.poll(() => page.evaluate(id => window.yogurt.transcript.get(id), id), { timeout: 30_000 }).not.toHaveLength(0)
      await expect(page.getByTestId('note-summary-tab')).toHaveAttribute('aria-selected', 'true')
      await expect(page.getByTestId('note-enhanced')).toHaveAttribute('data-status', 'done', { timeout: 30_000 })
      await page.getByTestId('chat-open').click()
      await expect(page.getByTestId('chat-input')).toBeEditable()
    } finally { await app.close() }
  })

  test(`@everywhere on ${platform}: a meeting finished before the notes model is in says how far its download is, then gets notes`, async () => {
    const { app, page } = await launch(platform, { YOGURT_FAKE_NOTES_MODEL_MS: '16000' })
    try {
      const id = await record(page)
      await expect.poll(async () => (await page.evaluate((id) => window.yogurt.transcript.get(id), id)).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(1)
      await page.getByTestId('note-stop').click()
      const wait = page.getByTestId('note-enhanced-model-download')
      await expect(wait).toContainText("Waiting for Yogurt AI to download")
      await expect(wait).toContainText('%')
      await expect(page.getByTestId('note-enhanced-waiting')).toHaveCount(0)
      await expect(page.getByTestId('note-enhanced')).toHaveAttribute('data-status', 'done', { timeout: 40_000 })
    } finally { await app.close() }
  })

  test(`@everywhere on ${platform}: a mic the computer blocks is said in its own words, never System Settings`, async () => {
    const { app, page } = await launch(platform)
    try {
      await record(page)
      await fake(app, 'warn', 'no-mic')
      const hint = page.getByTestId('rec-hint')
      await expect(hint).toBeVisible()
      await expect(hint).not.toContainText('System Settings')
      if (platform === 'win32') {
        await expect(hint).toContainText('Windows Settings')
        await page.getByTestId('rec-hint-fix').click()
        await expect.poll(async () => (await fake<{ systemSettings: string[] }>(app, 'main')).systemSettings).toEqual(['ms-settings:privacy-microphone'])
      } else {
        await expect(hint).toContainText('Check your sound settings.')
        await expect(page.getByTestId('rec-hint-fix')).toHaveCount(0)
      }
      await page.getByTestId('note-stop').click()
    } finally { await app.close() }
  })
}

test('a Mac waiting for the notes model says it is still downloading, and how far', async () => {
  const app = await electron.launch({ args: [main], env: { ...process.env, YOGURT_FAKE: '1', YOGURT_USER_DATA: mkdtempSync(join(tmpdir(), 'yogurt-e2e-')), YOGURT_FAKE_NOTES_MODEL_MS: '16000' } })
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('home')).toBeVisible({ timeout: 15_000 })
    await record(page)
    await page.getByTestId('note-stop').click()
    const wait = page.getByTestId('note-enhanced-model-download')
    await expect(wait).toHaveText(/^Waiting for Yogurt AI to download \d+%$/)
    await expect(page.getByText('Generating notes')).toHaveCount(0)
  } finally { await app.close() }
})

for (const platform of platforms) for (const theme of ['light', 'dark'] as const) {
  for (const timing of [
    { transcriptionTiming: 'manual', summaryTiming: 'after-call' },
    { transcriptionTiming: 'manual', summaryTiming: 'manual' },
    { transcriptionTiming: 'live', summaryTiming: 'manual' },
  ] as const) test(`@everywhere on ${platform}: ${timing.transcriptionTiming} transcription and ${timing.summaryTiming} summary in ${theme}`, async () => {
    const { app, page } = await launch(platform)
    try {
      await page.evaluate(async ({ theme, timing }) => {
        await window.yogurt.settings.setTheme(theme)
        await window.yogurt.settings.setTranscriptionTiming(timing.transcriptionTiming)
        await window.yogurt.settings.setSummaryTiming(timing.summaryTiming)
      }, { theme, timing })
      await page.emulateMedia({ colorScheme: null })
      const id = await record(page)
      if (timing.transcriptionTiming === 'manual') {
        await expect(page.getByTestId('transcript-empty')).toContainText('You can transcribe this call when you are ready.')
        await expect(page.getByTestId('transcription-continue')).toHaveCount(0)
        await page.screenshot({ path: test.info().outputPath(`timing-transcribe-during-call-${theme}.png`), animations: 'disabled' })
        await page.getByTestId('chat-open').click()
        await expect(page.getByTestId('chat-input')).toHaveAccessibleDescription('Available when the transcript is ready.')
        await page.getByTestId('chat-close').click()
      } else {
        await page.getByTestId('note-transcript-toggle').click()
        await expect(page.getByTestId('transcript-line').first()).toBeVisible({ timeout: 20_000 })
      }
      await expect.poll(() => page.evaluate(async () => (await window.yogurt.widget.state())?.elapsedMs ?? 0), { timeout: 15_000 }).toBeGreaterThan(5000)
      await page.getByTestId('note-stop').click()
      if (timing.transcriptionTiming === 'manual') {
        const transcribe = page.getByRole('button', { name: 'Transcribe', exact: true })
        await expect(transcribe).toBeEnabled()
        expect(await page.evaluate(id => window.yogurt.transcript.get(id), id)).toHaveLength(0)
        expect((await page.evaluate(id => window.yogurt.notes.get(id), id)).status).toBe('idle')
        await page.screenshot({ path: test.info().outputPath(`timing-transcribe-after-stop-${theme}.png`), animations: 'disabled' })
        await transcribe.click()
      }
      await expect.poll(() => page.evaluate(id => window.yogurt.transcript.get(id), id), { timeout: 30_000 }).not.toHaveLength(0)
      if (timing.summaryTiming === 'manual') {
        await page.getByTestId('note-summary-tab').click()
        const generate = page.getByTestId('summary-manual').getByRole('button', { name: 'Generate summary', exact: true })
        await expect(generate).toBeEnabled()
        expect((await page.evaluate(id => window.yogurt.notes.get(id), id)).enhanced).toBeNull()
        await page.screenshot({ path: test.info().outputPath(`timing-summary-ready-${theme}.png`), animations: 'disabled' })
        await generate.click()
      }
      await expect(page.getByTestId('note-summary-tab')).toHaveAttribute('aria-selected', 'true')
      await expect(page.getByTestId('note-enhanced')).toHaveAttribute('data-status', 'done', { timeout: 30_000 })
      await expect(page.getByTestId('note-enhanced-editor')).not.toBeEmpty()
      if (timing.summaryTiming === 'manual') await page.screenshot({ path: test.info().outputPath(`timing-summary-written-${theme}.png`), animations: 'disabled' })
    } finally { await app.close() }
  })
}
