import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const main = join(import.meta.dirname, '../out/main/index.js')

async function launch(userData = mkdtempSync(join(tmpdir(), 'yogurt-e2e-'))) {
  const app = await electron.launch({ args: [main], env: { ...process.env, YOGURT_FAKE: '1', YOGURT_USER_DATA: userData } })
  const page = await app.firstWindow()
  await expect(page.getByTestId('home')).toBeVisible()
  return { app, page, userData }
}
const fake = <T>(app: ElectronApplication, fn: string, arg?: unknown): Promise<T> =>
  app.evaluate((_e, [fn, arg]) => (globalThis as unknown as Record<string, Record<string, (a?: unknown) => unknown>>).__fake__[fn as string](arg), [fn, arg] as const) as Promise<T>

test('Medical shows every word that was said: um, uh, stutters and the mm-hmm, and no switch for it', async () => {
  const { app, page } = await launch()
  try {
    const id = await fake<string>(app, 'messyMeeting')
    await fake(app, 'go', `/note/${id}`)
    await page.getByRole('tab', { name: 'Transcript', exact: true }).click()
    const text = page.getByTestId('transcript-text'), turns = page.getByTestId('transcript-turn')
    await expect(text).toHaveText(['Um, so, how is the the launch looking?', 'Uh, pretty good. I I think the site is ready,', 'Mm-hmm.',
      'and we we can ship it on Tuesday.', "Great. I don't think we need, uh, another review.", 'No, no, no. One more review, you know, just to be safe.'])
    await expect(turns).toHaveCount(6)
    await expect(page.getByTestId('transcript-mode')).toHaveCount(0)
  } finally { await app.close() }
})
