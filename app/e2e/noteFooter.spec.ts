import { meterHeights } from './meterGeometry'
import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('one title-bar recorder and window-corner Ask stay usable at minimum size, with no footer bar', async () => {
  const app = await electron.launch({ args: [join(import.meta.dirname, '../out/main/index.js')], env: {
    ...process.env, YOGURT_BACKGROUND: '1', YOGURT_FAKE: '1', YOGURT_USER_DATA: mkdtempSync(join(tmpdir(), 'yogurt-header-')),
  } })
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('home')).toBeVisible()
    await page.locator('#workspace-actions').getByRole('button', { name: 'Record', exact: true }).click()
    const reminder = page.getByTestId('recording-reminder')
    await reminder.hover()
    await expect.poll(() => reminder.evaluate(el => {
      const ask = document.querySelector('.note-floating-ask')!
      return Math.round(ask.getBoundingClientRect().top - el.getBoundingClientRect().bottom)
    })).toBe(12)
    await reminder.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(page.locator('.note-footer-bar')).toHaveCount(0)
    await expect(page.getByTestId('note-save-status')).toHaveAttribute('role', 'status')
    await expect(page.locator('.note-footer').getByRole('status').filter({ hasText: 'Mic on in Yogurt' })).toHaveText('Mic on in Yogurt')
    await expect(page.getByTestId('note-notes-tab')).toHaveAttribute('aria-selected', 'true')
    await page.getByTestId('note-transcript-toggle').click()
    const header = page.locator('.note-header'), recorder = page.getByTestId('rec-bar')
    const controls = recorder.getByRole('group', { name: 'Meeting controls' })
    const open = page.getByTestId('recording-return')
    await expect(page.locator('.workspace-toolbar').getByTestId('rec-bar')).toBeVisible()
    await expect(header.getByTestId('rec-bar')).toHaveCount(0)
    await expect(open).toHaveAccessibleName(/^Recording, \d+:\d{2}$/)
    await expect(open).toHaveAttribute('aria-current', 'page')
    await expect(open.getByTestId('note-elapsed')).toBeVisible()
    await expect(open.getByTestId('note-elapsed')).toHaveAttribute('aria-hidden', 'true')
    const mic = controls.getByRole('button', { name: 'Mute my mic', exact: true })
    await expect(mic).toHaveAttribute('aria-pressed', 'false')
    await mic.hover()
    await expect(page.getByRole('tooltip', { name: 'Mute my mic in Yogurt' })).toBeVisible()
    await expect(controls.getByTestId('note-pause')).toBeVisible()
    await expect(controls.getByTestId('note-stop')).toBeVisible()
    await expect(recorder).toHaveCSS('border-top-width', '1px')
    await expect(controls.getByTestId('note-stop')).toHaveCSS('border-top-width', '0px')
    await expect(header.getByTestId('chat-open')).toHaveCount(0)
    await expect(page.locator('.note-floating-ask').getByTestId('chat-open')).toContainText('⌘J')
    await expect.poll(async () => Number(await page.getByTestId('note-wave').getAttribute('data-level')), { timeout: 15_000 }).toBeGreaterThan(0.05)
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
      const stopStyle = await page.getByTestId('note-stop').evaluate(el => ({ background: getComputedStyle(el).backgroundColor, color: getComputedStyle(el).color }))
      expect(stopStyle.background).toBe(await page.getByTestId('note-pause').evaluate(el => getComputedStyle(el).backgroundColor))
      expect(stopStyle.color).not.toBe(stopStyle.background)
      for (const dir of ['ltr', 'rtl']) {
        await page.evaluate(direction => { document.documentElement.dir = direction }, dir)
        await page.setViewportSize({ width: 720, height: 520 })
        await expect.poll(() => page.evaluate(() => innerWidth)).toBe(720)
        await expect(page.getByTestId('workspace')).toHaveClass(/sidebar-collapsed/)
        const targets = [open, mic, page.getByTestId('note-pause'), page.getByTestId('note-stop'), page.getByTestId('rec-mic-chip'), page.getByTestId('chat-open'), page.getByTestId('note-transcript-toggle'), page.getByTestId('note-notes-tab')]
        for (const target of targets) {
          await expect(target).toBeInViewport()
          const box = (await target.boundingBox())!
          expect(box.x).toBeGreaterThanOrEqual(0)
          expect(box.x + box.width).toBeLessThanOrEqual(720)
          expect(box.height).toBeGreaterThanOrEqual(28)
        }
        const askAtCorner = async () => {
          await expect.poll(() => page.getByTestId('chat-open').evaluate(el => {
            const anchor = el.closest('.note-floating-ask')!, box = el.getBoundingClientRect()
            const rtl = getComputedStyle(anchor).direction === 'rtl'
            return {
              portal: anchor.parentElement === document.body, position: getComputedStyle(anchor).position,
              height: box.height, bottom: innerHeight - box.bottom, end: rtl ? box.x : innerWidth - box.right,
              hit: el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)),
            }
          })).toEqual({ portal: true, position: 'fixed', height: 40, bottom: 18, end: 24, hit: true })
        }
        await askAtCorner()
        // Agenda changes the note pane, but never the window-corner control.
        const agenda = page.locator('#home-agenda-toggle')
        await agenda.click()
        await askAtCorner()
        await agenda.click()
        await askAtCorner()
        const body = (await page.getByTestId('transcript-panel').boundingBox())!
        expect(body.height).toBeGreaterThan(100)
        const headerBox = (await header.boundingBox())!
        expect(body.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height)
      }
    }
    await page.evaluate(() => { document.documentElement.dir = 'ltr' })
    // The effective viewport of a 720×520 window zoomed to 1.6× still exposes every primary action.
    await page.setViewportSize({ width: 450, height: 325 })
    for (const id of ['note-mic', 'note-pause', 'note-stop', 'rec-mic-chip', 'note-transcript-toggle', 'note-notes-tab']) {
      await expect(page.getByTestId(id)).toBeInViewport()
      const box = (await page.getByTestId(id).boundingBox())!
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(450)
    }
    expect((await page.getByTestId('transcript-panel').boundingBox())!.height).toBeGreaterThan(100)
    await expect(page.getByTestId('transcript-find-open')).toBeInViewport()
    const recordingWidth = (await recorder.boundingBox())!.width
    await page.getByTestId('note-pause').click()
    await expect(page.getByTestId('note-pause')).toHaveAccessibleName('Resume recording')
    await expect(open).toHaveAccessibleName(/^Paused, \d+:\d{2}$/)
    await expect(recorder).toHaveAttribute('data-paused', 'true')
    // With the timer hidden at this width, D retains flat bars rather than an empty first cell.
    await expect(open.locator('time')).toBeHidden()
    await expect(open.locator('.recording-return-icon')).toHaveCSS('opacity', '1')
    expect((await recorder.boundingBox())!.width).toBe(recordingWidth)
    const pausedWave = await meterHeights(page.getByTestId('note-wave'))
    expect(pausedWave.map(Math.round)).toEqual([4, 4, 4, 4, 4])
    await page.waitForTimeout(150)
    expect(await meterHeights(page.getByTestId('note-wave'))).toEqual(pausedWave)
    await page.getByTestId('note-pause').focus()
    await page.keyboard.press('Tab')
    await expect(page.getByTestId('note-stop')).toBeFocused()
    await page.keyboard.press('Meta+j')
    await expect(page.getByTestId('chat-input')).toBeFocused()
  } finally { await app.close() }
})

test('Stop cannot double-click through either portal to Resume or a new recording', async () => {
  const app = await electron.launch({ args: [join(import.meta.dirname, '../out/main/index.js')], env: {
    ...process.env, YOGURT_BACKGROUND: '1', YOGURT_FAKE: '1', YOGURT_FAKE_LLM_MS: '120', YOGURT_USER_DATA: mkdtempSync(join(tmpdir(), 'yogurt-recorder-swap-')),
  } })
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('home')).toBeVisible()
    await page.getByTestId('new-note').click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    const id = (await page.evaluate(() => window.yogurt.nav.current())).slice('/note/'.length)
    // Only control the clock read by the swap guard; advancing all renderer timers also pumps
    // background polling and animation frames, which can exhaust the test's wall-clock budget.
    await page.evaluate(() => {
      const start = performance.now()
      ;(window as unknown as { recorderClock: number }).recorderClock = 0
      Object.defineProperty(performance, 'now', { configurable: true, value: () => start + (window as unknown as { recorderClock: number }).recorderClock })
    })
    for (const target of ['note-resume', 'new-note']) {
      await test.step(`Stop to ${target}`, async () => {
        if (target === 'new-note') await page.evaluate(() => window.yogurt.nav.go(''))
        await expect(page.getByTestId('note-stop')).toBeVisible()
        await page.getByTestId('note-stop').dispatchEvent('click', { detail: 1 })
        await expect(page.getByTestId(target)).toBeVisible()
        // Advance the renderer's monotonic clock; CI scheduling must not turn 260 ms into >300 ms.
        for (const ms of [90, 170]) {
          await page.evaluate(ms => { (window as unknown as { recorderClock: number }).recorderClock += ms }, ms)
          const blocked = await page.getByTestId(target).evaluate(el => !el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })))
          expect(blocked).toBe(true)
          await expect(page.getByTestId('rec-bar')).toHaveCount(0)
        }
        expect((await page.evaluate(id => window.yogurt.meetings.get(id), id))!.state).not.toBe('recording')
        expect(await page.evaluate(() => window.yogurt.meetings.cards({ limit: 10 }))).toHaveLength(1)
        await page.evaluate(() => { (window as unknown as { recorderClock: number }).recorderClock += 40 })
        if (target === 'note-resume') {
          await page.getByTestId(target).dispatchEvent('click', { detail: 1 })
          await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
        }
      })
    }
  } finally { await app.close() }
})
