import { meterHeights } from './meterGeometry'
import { _electron as electron, expect, test, type Locator } from '@playwright/test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// More replaces the status on hover; reveal it before the click's hit-target check.
async function openRowMenu(row: Locator) {
  await row.hover()
  const more = row.getByTestId('past-note-more')
  await expect(more).toHaveCSS('opacity', '1')
  await expect(more).toHaveCSS('pointer-events', 'auto')
  await more.click()
}

test('the header recorder returns from every other page and follows pause, rename and finish', async () => {
  const app = await electron.launch({ args: [join(import.meta.dirname, '../out/main/index.js')], env: {
    ...process.env, YOGURT_BACKGROUND: '1', YOGURT_FAKE: '1', YOGURT_USER_DATA: mkdtempSync(join(tmpdir(), 'yogurt-recording-return-')),
  } })
  try {
    const page = await app.firstWindow()
    const bar = page.getByTestId('rec-bar')
    const link = bar.getByTestId('recording-return')
    await expect(page.getByTestId('home')).toBeVisible()
    await expect(link).toHaveCount(0)
    await app.evaluate(() => (globalThis as unknown as { __fake__: { manyMeetings(o: { n: number; clean: boolean }): void } }).__fake__.manyMeetings({ n: 1, clean: true }))
    await page.reload()
    const other = (await page.evaluate(() => window.yogurt.meetings.cards({ limit: 10 })))[0].id
    await page.getByTestId('new-note').click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    const id = (await page.evaluate(() => window.yogurt.nav.current())).slice('/note/'.length)
    await page.getByTestId('note-title').getByRole('button').click()
    await page.getByTestId('note-title-input').fill('Launch planning and customer feedback')
    await page.getByTestId('note-title-input').press('Enter')
    await expect(page.getByTestId('note-title')).toHaveText('Launch planning and customer feedback')
    await expect(link).toHaveAttribute('aria-current', 'page')

    const go = async (route: string) => {
      await page.evaluate((route) => window.yogurt.nav.go(route), route)
      await expect.poll(() => page.evaluate(() => window.yogurt.nav.current())).toBe(route)
    }
    for (const route of ['/chat', '/trash', '/settings', '', `/note/${other}`]) {
      await go(route)
      await expect(link).toBeVisible()
      await expect(link.locator('time')).toHaveText(/\d+:\d{2}/)
      await expect(link).not.toHaveAttribute('aria-current', 'page')
      await expect(link).toHaveAttribute('title', 'Open Launch planning and customer feedback')
      await expect(link).toHaveAccessibleName(/^Recording, \d+:\d{2}$/)
      await expect(bar.getByTestId('note-mic')).toBeEnabled()
      await expect(bar.getByTestId('note-pause')).toBeEnabled()
      await expect(bar.getByTestId('note-stop')).toBeEnabled()
      await expect(page.locator('.workspace-toolbar').getByTestId('recording-return')).toBeVisible()
      expect((await link.boundingBox())!.height).toBeLessThanOrEqual(32)
      expect((await link.boundingBox())!.y).toBeLessThan(40)
      await expect(link.getByTestId('note-wave')).toBeVisible()
      if (route === '/chat') await expect.poll(async () => Number(await link.getByTestId('note-wave').getAttribute('data-level'))).toBeGreaterThan(0.05)
      expect(await bar.evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region'))).toBe('no-drag')
      if (route === '') await expect(page.getByTestId('new-note')).toHaveCount(0)
      if (route.startsWith('/note/')) {
        await page.getByTestId('chat-open').click()
        const chat = (await page.getByTestId('chat-panel').boundingBox())!, button = (await link.boundingBox())!
        expect(button.y + button.height).toBeLessThan(chat.y)
        const menu = (await page.getByTestId('note-topbar').boundingBox())!
        expect(menu.x + menu.width).toBeLessThanOrEqual(button.x)
        await page.getByTestId('chat-close').click()
      }
      await link.click()
      await expect(page.getByTestId('note-title')).toHaveText('Launch planning and customer feedback')
      await expect(link).toHaveAttribute('aria-current', 'page')
      await expect.poll(() => page.evaluate(() => window.yogurt.nav.current())).toBe(`/note/${id}`)
    }

    await go('/chat')
    const pillStyle = () => bar.evaluate(el => {
      const css = getComputedStyle(el), rect = el.getBoundingClientRect()
      return { fill: css.backgroundColor, ink: css.color, radius: css.borderRadius, font: css.font, height: rect.height }
    })
    const styles = new Map<string, Awaited<ReturnType<typeof pillStyle>>>()
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme }, colorScheme)
      styles.set(colorScheme, await pillStyle())
    }
    await link.click()
    await page.getByTestId('note-pause').click()
    await expect(page.getByTestId('note-pause')).toHaveAccessibleName('Resume recording')
    await go('/chat')
    await expect(bar).toHaveAttribute('data-paused', 'true')
    await expect(link).toHaveAccessibleName(/^Paused, \d+:\d{2}$/)
    await expect(link.locator('.recording-return-icon')).toHaveCSS('opacity', '0')
    const frozen = await link.locator('time').textContent()
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme }, colorScheme)
      await expect.poll(pillStyle).toEqual(styles.get(colorScheme))
    }
    await page.waitForTimeout(1100)
    await expect(link.locator('time')).toHaveText(frozen!)
    await page.reload()
    await expect(bar).toHaveAttribute('data-paused', 'true')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes('#'))!.setSize(720, 600))
    await expect(page.getByTestId('workspace')).toHaveClass(/sidebar-collapsed/)
    for (const direction of ['ltr', 'rtl']) {
      await page.evaluate((direction) => { document.documentElement.dir = direction }, direction)
      const bounds = (await bar.boundingBox())!, composer = (await page.locator('.ask-composer').boundingBox())!
      expect(bounds.x).toBeGreaterThanOrEqual(0)
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(720)
      expect(bounds.y).toBeLessThan(40)
      expect(bounds.x >= composer.x + composer.width || bounds.x + bounds.width <= composer.x || bounds.y + bounds.height <= composer.y).toBe(true)
    }
    await page.evaluate(() => { document.documentElement.dir = 'ltr' })
    await link.click()
    await expect(page.getByTestId('note-pause')).toBeVisible()
    await page.getByTestId('note-pause').click()
    await expect(page.getByTestId('note-pause')).toHaveAccessibleName('Pause recording')
    await go('/settings')
    await expect(bar).not.toHaveAttribute('data-paused', 'true')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const meter = link.getByTestId('note-wave')
    await expect(meter).toHaveAttribute('data-live', '0')
    // Reduced motion still reports changes in level, but the peak no longer travels.
    for (let i = 0; i < 2; i++) {
      const heights = await meterHeights(meter)
      expect(heights).toHaveLength(5)
      expect(heights[0]).toBeCloseTo(heights[4], 2)
      expect(heights[1]).toBeCloseTo(heights[3], 2)
      expect(heights[2]).toBeGreaterThanOrEqual(heights[1])
      expect(await meter.evaluate(el => el.getAnimations({ subtree: true }).some(a => a.effect?.getTiming().iterations === Infinity))).toBe(false)
      if (i === 0) await page.waitForTimeout(200)
    }
    await page.evaluate((id) => window.yogurt.meetings.stop(id), id)
    await expect(link).toHaveCount(0)
    await expect(page.getByTestId('assistant-open')).toHaveCount(0)
  } finally { await app.close() }
})


test('recording row and note overflows share Pause, Resume and Stop, including keyboard order', async () => {
  const app = await electron.launch({ args: [join(import.meta.dirname, '../out/main/index.js')], env: {
    ...process.env, YOGURT_BACKGROUND: '1', YOGURT_FAKE: '1', YOGURT_USER_DATA: mkdtempSync(join(tmpdir(), 'yogurt-recording-menus-')),
  } })
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('home')).toBeVisible()
    await page.getByTestId('new-note').click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    const id = (await page.evaluate(() => window.yogurt.nav.current())).slice('/note/'.length)
    const confirmed = async (paused: boolean) => expect.poll(() => page.evaluate(async id => !!(await window.yogurt.meetings.get(id))?.paused, id)).toBe(paused)
    await page.evaluate(() => window.yogurt.nav.go(''))
    const row = page.locator(`[data-row-id="${id}"]`)
    const menu = page.getByTestId('meeting-row-menu')
    await row.getByTestId('past-note-more').focus()
    await page.keyboard.press('Enter')
    await expect(menu.getByRole('menuitem').nth(0)).toHaveText('Pause')
    await expect(menu.getByRole('menuitem').nth(1)).toHaveText('Stop')
    await expect(menu.getByRole('menuitem', { name: 'Pause', exact: true })).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(menu.getByRole('menuitem', { name: 'Stop', exact: true })).toBeFocused()
    await page.keyboard.press('ArrowUp'); await page.keyboard.press('Enter')
    await confirmed(true)
    await openRowMenu(row)
    await expect(menu.getByRole('menuitem').nth(0)).toHaveText('Resume')
    await menu.getByRole('menuitem', { name: 'Resume', exact: true }).click()
    await confirmed(false)
    await page.getByTestId('recording-return').click()
    await page.getByTestId('note-menu-button').focus(); await page.keyboard.press('Enter')
    const noteMenu = page.getByTestId('note-menu')
    await expect(noteMenu.getByRole('menuitem', { name: 'Pause', exact: true })).toBeFocused()
    await page.keyboard.press('Enter'); await confirmed(true)
    await page.getByTestId('note-menu-button').click()
    await expect(noteMenu.getByRole('menuitem').nth(0)).toHaveText('Resume')
    await expect(noteMenu.getByRole('menuitem').nth(1)).toHaveText('Stop')
    await noteMenu.getByRole('menuitem', { name: 'Stop', exact: true }).click()
    await expect.poll(() => page.evaluate(async id => (await window.yogurt.meetings.get(id))?.state, id)).toMatch(/^(stopped|done)$/)
    await page.getByTestId('note-menu-button').click()
    await expect(noteMenu.getByTestId('meeting-recording-pause')).toHaveCount(0)
    await expect(noteMenu.getByTestId('meeting-recording-stop')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await page.evaluate(() => window.yogurt.nav.go(''))
    await openRowMenu(row)
    await expect(menu.getByRole('menuitem').nth(0)).toHaveText('Select')
    await expect(menu.getByTestId('meeting-recording-pause')).toHaveCount(0)
    await expect(menu.getByTestId('meeting-recording-stop')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await page.getByTestId('new-note').click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    const nextId = (await page.evaluate(() => window.yogurt.nav.current())).slice('/note/'.length)
    await page.evaluate(() => window.yogurt.nav.go(''))
    await openRowMenu(page.locator(`[data-row-id="${nextId}"]`))
    await menu.getByRole('menuitem', { name: 'Stop', exact: true }).click()
    await expect(page.getByTestId('recording-return')).toHaveCount(0)
    await expect.poll(() => page.evaluate(async id => (await window.yogurt.meetings.get(id))?.state, nextId)).toMatch(/^(stopped|done)$/)
  } finally { await app.close() }
})


for (const reducedMotion of ['no-preference', 'reduce'] as const) test(`meeting status responds immediately without moving its dot; symmetric fades (${reducedMotion})`, async () => {
  const app = await electron.launch({ args: [join(import.meta.dirname, '../out/main/index.js')], env: {
    ...process.env, YOGURT_BACKGROUND: '1', YOGURT_FAKE: '1', YOGURT_USER_DATA: mkdtempSync(join(tmpdir(), 'yogurt-status-feedback-')),
  } })
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('home')).toBeVisible()
    await app.evaluate(() => (globalThis as unknown as { __fake__: { manyMeetings(o: { n: number; clean: boolean }): void } }).__fake__.manyMeetings({ n: 1, clean: true }))
    await page.reload(); await page.emulateMedia({ reducedMotion })
    const other = (await page.evaluate(() => window.yogurt.meetings.cards({ limit: 10 })))[0].id
    await page.getByTestId('new-note').click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    const id = (await page.evaluate(() => window.yogurt.nav.current())).slice('/note/'.length)
    await page.evaluate(() => window.yogurt.nav.go(''))
    const row = page.locator(`[data-row-id="${id}"]`), otherTime = page.locator(`[data-row-id="${other}"] time`)
    const label = row.locator('.meeting-live-label>[aria-hidden=false]')
    await expect(label).toHaveText('Recording')
    const dot = await row.locator('.meeting-live>svg').boundingBox(), time = await otherTime.boundingBox()
    for (const paused of [true, false]) {
      await openRowMenu(row)
      // Record every rendered frame after the action, including the debounced card refresh.
      await page.evaluate(id => {
        const samples: string[] = []
        ;(window as unknown as { statusFrames: string[] }).statusFrames = samples
        document.addEventListener('click', () => {
          const end = performance.now() + 800
          const sample = () => {
            const text = document.querySelector(`[data-row-id="${id}"] .meeting-live-label>[aria-hidden=false]`)?.textContent
            if (text) samples.push(text)
            if (performance.now() < end) requestAnimationFrame(sample)
          }
          requestAnimationFrame(sample)
        }, { capture: true, once: true })
      }, id)
      await page.getByTestId('meeting-row-menu').getByRole('menuitem', { name: paused ? 'Pause' : 'Resume', exact: true }).click()
      await expect(label).toHaveText(paused ? 'Paused' : 'Recording')
      await page.waitForTimeout(850)
      const frames = await page.evaluate(() => (window as unknown as { statusFrames: string[] }).statusFrames)
      expect(frames.length).toBeGreaterThan(0)
      expect(new Set(frames)).toEqual(new Set([paused ? 'Paused' : 'Recording']))
      expect(await row.locator('.meeting-live>svg').boundingBox()).toEqual(dot)
      expect(await otherTime.boundingBox()).toEqual(time)
    }
    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur())
    for (const hovered of [false, true, false]) {
      if (hovered) await row.hover()
      else await page.mouse.move(0, 0)
      const transitions = await row.evaluate(el => [...el.querySelectorAll('.row-swap-meta,.row-swap-actions')].map(node => {
        const css = getComputedStyle(node)
        return { property: css.transitionProperty, duration: css.transitionDuration, delay: css.transitionDelay, transform: css.transform }
      }))
      expect(transitions).toHaveLength(2)
      for (const transition of transitions) expect(transition).toEqual({ property: 'opacity', duration: '0.12s', delay: '0s', transform: 'none' })
      await expect(row.locator('.row-swap-meta')).toHaveCSS('opacity', hovered ? '0' : '1')
      await expect(row.locator('.row-swap-actions')).toHaveCSS('opacity', hovered ? '1' : '0')
    }
  } finally { await app.close() }
})
