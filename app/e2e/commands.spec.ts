import { closeSettings, openFromCorner } from './cornerNavigation'
import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

async function launch(env: Record<string, string> = {}) {
  const app = await electron.launch({ args: [join(import.meta.dirname, '../out/main/index.js')], env: {
    ...process.env, YOGURT_BACKGROUND: '1', YOGURT_FAKE: '1', YOGURT_USER_DATA: mkdtempSync(join(tmpdir(), 'yogurt-commands-')), ...env,
  } })
  const page = await app.firstWindow()
  await expect(page.getByTestId('home')).toBeVisible()
  return { app, page }
}

test('@everywhere search returns focus with the same ring the opener had', async () => {
  const { app, page } = await launch({ YOGURT_BACKGROUND: process.env.YOGURT_BACKGROUND ?? '1' })
  try {
    const opener = page.getByTestId('nav-home'), search = page.getByTestId('search')
    await opener.click()
    for (const keyboard of [false, true]) {
      if (keyboard) {
        await page.keyboard.press('Tab')
        await page.keyboard.press('Shift+Tab')
        await expect(opener).toBeFocused()
        await expect(opener).toHaveCSS('outline-style', 'solid')
      }
      await page.keyboard.press('ControlOrMeta+k')
      await expect(page.getByTestId('search-input')).toBeFocused()
      await page.keyboard.type('meet')
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Escape')
      await expect(search).toHaveCount(0)
      await expect(opener).toBeFocused()
      await expect(opener).toHaveCSS('outline-style', keyboard ? 'solid' : 'none')
    }
    await opener.click()
    await page.keyboard.press('ControlOrMeta+k')
    await page.getByTestId('search-input').fill('trash')
    await expect(page.getByTestId('command-trash')).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('trash-page')).toBeVisible()
    await expect(search).toHaveCount(0)
    await expect(opener).toBeFocused()
    await expect(opener).toHaveCSS('outline-style', 'none')

    // A shortcut from an unfocused page must not pick the first sidebar button.
    await opener.evaluate(el => (el as HTMLElement).blur())
    await page.keyboard.press('ControlOrMeta+k')
    await expect(page.getByTestId('search-input')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(search).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => document.activeElement === document.body)).toBe(true)

    if (await page.evaluate(() => window.yogurt.capabilities.calendarLink)) {
      await openFromCorner(page, 'settings-open', 'connections')
      await expect(page.getByTestId('calendar-link-add')).toHaveAttribute('aria-expanded', 'true')
      const input = page.getByTestId('calendar-link-input')
      await expect(input).toBeVisible()
      await expect(input).not.toBeFocused()
    }
  } finally { await app.close() }
})

test('a future date command opens Meetings on that agenda day and its week', async () => {
  const { app, page } = await launch()
  try {
    await page.clock.setFixedTime(new Date(2026, 10, 14, 12))
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('calendar:day')
      ipcMain.handle('calendar:day', (_event, at: number) => ({ status: 'granted', events: [
        { id: 'example', title: 'Example event', start: at, end: at + 60_000, attendees: [], url: null },
      ] }))
    })
    await page.getByRole('button', { name: 'Hide Agenda' }).click()
    await openFromCorner(page, 'nav-trash')
    const jump = async () => {
      await page.keyboard.press('Meta+k')
      await page.getByTestId('search-input').fill('November 11, 2028')
      await expect(page.getByTestId('search-date')).toContainText('2028')
      const row = page.getByTestId('command-agenda-date')
      await expect(row).toContainText('Go to Nov 11, 2028')
      await expect(row).toHaveAttribute('aria-selected', 'true')
      await page.keyboard.press('Enter')
      await expect(page.getByTestId('search')).toHaveCount(0)
    }
    await jump()
    await expect(page.getByTestId('home')).toBeVisible()
    const agenda = page.getByRole('complementary', { name: 'Agenda' })
    await expect(agenda.locator('.agenda-month')).toHaveText('November 2028')
    await expect(agenda.getByRole('button', { name: 'Saturday, November 11', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(agenda.locator('.agenda-week button').first()).toHaveAttribute('aria-label', 'Sunday, November 5')
    await agenda.getByTestId('event-details').click()
    await expect(agenda.getByTestId('event-details-content')).toBeVisible()
    await jump()
    await expect(agenda.getByTestId('event-details-content')).toHaveCount(0)
    await agenda.getByRole('button', { name: 'Next day', exact: true }).click()
    await expect(agenda.getByRole('button', { name: 'Sunday, November 12', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await jump()
    await expect(agenda.getByRole('button', { name: 'Saturday, November 11', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await openFromCorner(page, 'nav-trash')
    await page.getByTestId('nav-home').click()
    await expect(page.getByRole('button', { name: 'Hide Agenda' })).toBeVisible()
    await expect(agenda.getByRole('button', { name: 'Saturday, November 11', exact: true })).toHaveAttribute('aria-pressed', 'true')
    // A date jump persists across pages without changing the saved hidden preference.
    await page.reload()
    await expect(page.getByTestId('home')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Show Agenda' })).toBeVisible()
  } finally { await app.close() }
})

test('the sidebar shortcut, native View menu, command palette and shortcut reference stay in sync', async () => {
  const { app, page } = await launch()
  try {
    const toggle = page.locator('.workspace-sidebar-toggle')
    const menu = () => app.evaluate(({ Menu }) => {
      const item = Menu.getApplicationMenu()?.getMenuItemById('toggle-sidebar')
      return item ? { label: item.label, accelerator: item.accelerator, enabled: item.enabled } : null
    })
    const clickMenu = () => app.evaluate(({ Menu }) => {
      const item = Menu.getApplicationMenu()!.getMenuItemById('toggle-sidebar')!
      item.click(item, undefined, { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, triggeredByAccelerator: false })
    })
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect(toggle).toHaveAttribute('aria-keyshortcuts', 'Control+Meta+S')
    await toggle.hover()
    await expect(page.getByRole('tooltip', { name: 'Hide sidebar (⌃⌘S)', exact: true })).toBeVisible()
    await expect.poll(menu).toEqual({ label: 'Hide sidebar', accelerator: 'Control+Command+S', enabled: true })
    await page.keyboard.press('Control+Meta+s')
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect.poll(menu).toMatchObject({ label: 'Show sidebar' })
    await clickMenu()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await page.keyboard.press('Meta+k')
    await page.getByTestId('search-input').fill('sidebar')
    const command = page.getByTestId('command-sidebar')
    await expect(command).toContainText('Hide sidebar')
    await expect(command.locator('.search-shortcut > .sr-only')).toHaveText('⌃⌘S')
    await command.click()
    await expect(page.getByTestId('search')).toHaveCount(0)
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await page.keyboard.press('Meta+/')
    await expect(page.getByTestId('shortcut-row').filter({ hasText: 'Toggle Sidebar' })).toContainText('⌃⌘S')
    // Neither route into the shortcut changes the workspace behind a modal.
    await page.keyboard.press('Control+Meta+s')
    await clickMenu()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('shortcuts-dialog')).toHaveCount(0)
    // innerWidth changes before the resize event lands, so wait for the event or it can close the sidebar opened below
    await page.evaluate(() => { (window as unknown as { narrowed: Promise<void> }).narrowed = new Promise(done => addEventListener('resize', function on() { if (innerWidth === 720) { removeEventListener('resize', on); done() } })) })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => !w.webContents.getURL().includes('#'))!.setSize(720, 520))
    await page.evaluate(() => (window as unknown as { narrowed: Promise<void> }).narrowed)
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await page.keyboard.press('Control+Meta+s')
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect.poll(menu).toMatchObject({ label: 'Hide sidebar' })
    // Only narrowing past the breakpoint closes it; a later resize while narrow leaves the person's choice alone.
    const resized = page.evaluate(() => new Promise(done => addEventListener('resize', done, { once: true })))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => !w.webContents.getURL().includes('#'))!.setSize(720, 600))
    await resized
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(await page.locator('.workspace-sidebar-gap').evaluate(el => el.getAnimations().some(a => a.playState === 'running'))).toBe(false)
  } finally { await app.close() }
})

test('page shortcuts are taught in the palette, work there, and respect modal editing', async () => {
  const { app, page } = await launch()
  try {
    for (const [id, shortcut, key, screen] of [
      ['chat', '⌘2', 'Meta+2', 'chat-page'], ['trash', '⌘3', 'Meta+3', 'trash-page'],
      ['settings', '⌘,', 'Meta+,', 'settings'], ['meetings', '⌘1', 'Meta+1', 'home'],
    ]) {
      await page.keyboard.press('Meta+k')
      await page.getByTestId('search-input').fill(id)
      const command = page.getByTestId(`command-${id}`)
      await command.hover()
      await expect(command.locator('.search-shortcut > .sr-only')).toHaveText(shortcut)
      expect((await command.locator('.search-shortcut').boundingBox())!.x).toBeGreaterThan((await command.locator('.command-label').boundingBox())!.x)
      await page.keyboard.press(key)
      await expect(page.getByTestId('search')).toHaveCount(0)
      await expect(page.getByTestId(screen)).toBeVisible()
    }
    await page.getByTestId('folder-create').click()
    await page.getByTestId('folder-name-input').fill('123')
    await page.keyboard.press('Meta+2')
    await expect(page.getByTestId('folder-name-input')).toHaveValue('123')
    await expect(page.getByTestId('home')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('folder-name-input')).toHaveCount(0)
    await page.keyboard.press('Meta+/')
    for (const label of ['Meetings', 'Ask', 'Trash']) await expect(page.getByTestId('shortcut-row').filter({ has: page.getByText(label, { exact: true }) })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('shortcuts-dialog')).toHaveCount(0)
    const id = await app.evaluate(() => (globalThis as unknown as { __fake__: { bigMeeting(n: number): string } }).__fake__.bigMeeting(0))
    await page.evaluate(id => window.yogurt.nav.go(`/note/${id}`), id)
    await page.getByTestId('note-notes-tab').click()
    await page.getByTestId('note-mine').fill('Keep this draft when switching pages.')
    await page.keyboard.press('Meta+2')
    await expect(page.getByTestId('chat-page')).toBeVisible()
    await expect.poll(() => page.evaluate(id => window.yogurt.notes.get(id).then(n => n.mine), id)).toBe('Keep this draft when switching pages.')
  } finally { await app.close() }
})

test('the command palette opens pages and folders and changes appearance and settings', async () => {
  const { app, page } = await launch()
  try {
    const folder = await page.evaluate(() => window.yogurt.folders.create('Standup'))
    const command = async (query: string, id: string) => {
      await page.keyboard.press('Meta+k')
      await page.getByTestId('search-input').fill(query)
      await page.getByTestId(`command-${id}`).click()
      await expect(page.getByTestId('search')).toHaveCount(0)
    }
    await command('settings', 'settings')
    await expect(page.getByTestId('settings')).toBeVisible()
    await command('dark', 'theme-dark')
    expect((await page.evaluate(() => window.yogurt.settings.get())).theme).toBe('dark')
    await expect(page.getByTestId('settings-theme')).toHaveText('Dark')
    await command('light', 'theme-light')
    await expect(page.getByTestId('settings-theme')).toHaveText('Light')
    const before = await page.evaluate(() => window.yogurt.settings.get())
    await command('login', 'login')
    expect((await page.evaluate(() => window.yogurt.settings.get())).openAtLogin).toBe(!before.openAtLogin)
    await command('Standup', `folder-${folder!.id}`)
    await expect(page.getByTestId('folder-title')).toHaveText('Standup')
    await command('chat', 'chat')
    await expect(page.getByTestId('chat-page')).toBeVisible()
    await page.keyboard.press('Meta+k')
    await page.getByTestId('search-input').fill('trash')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('trash-page')).toBeVisible()
  } finally { await app.close() }
})

test('appearance commands mark the saved choice, allow a no-op and switch between all three modes', async () => {
  const { app, page } = await launch()
  try {
    await page.evaluate(() => window.yogurt.settings.setTheme('system'))
    for (const [current, next, query] of [
      ['system', 'dark', 'Dark theme'],
      ['dark', 'light', 'Light theme'],
      ['light', 'system', 'Match my Mac'],
    ] as const) {
      await page.keyboard.press('Meta+k')
      await page.getByTestId('search-input').fill('Appearance')
      await expect(page.locator('[data-testid^="command-theme-"]')).toHaveCount(3)
      const saved = page.getByTestId(`command-theme-${current}`)
      await expect(saved).toHaveAttribute('aria-current', 'true')
      await expect(saved).toContainText('✓')
      await page.getByTestId('search-input').fill(current === 'system' ? 'Match my' : current)
      await expect(saved).toHaveAttribute('aria-selected', 'true')
      await page.keyboard.press('Enter')
      await expect(page.getByTestId('search')).toHaveCount(0)
      expect((await page.evaluate(() => window.yogurt.settings.get())).theme).toBe(current)
      await page.keyboard.press('Meta+k')
      await page.getByTestId('search-input').fill(query)
      await page.keyboard.press('Enter')
      await expect(page.getByTestId('search')).toHaveCount(0)
      expect((await page.evaluate(() => window.yogurt.settings.get())).theme).toBe(next)
    }
  } finally { await app.close() }
})

test('command ranking controls visible order, selection and Enter alongside matching meetings', async () => {
  const { app, page } = await launch()
  try {
    const id = await app.evaluate(() => (globalThis as unknown as { __fake__: { bigMeeting(n: number): string } }).__fake__.bigMeeting(0))
    await page.evaluate(id => window.yogurt.meetings.rename(id, 'Dark light settings trash theme mode budget review'), id)
    const folder = await page.evaluate(() => window.yogurt.folders.create('Dark planning'))
    await page.reload()
    await expect(page.getByTestId('home')).toBeVisible()
    await page.keyboard.press('Meta+k')
    const input = page.getByTestId('search-input')
    const results = page.getByRole('listbox', { name: 'Results' })
    const options = results.getByRole('option')
    for (const [query, expected] of [
      ['', `search-${id}`], ['dark', 'command-theme-dark'], ['light', 'command-theme-light'],
      ['set', 'command-settings'], ['trash', 'command-trash'], ['budget review', `search-${id}`],
      ['theme', 'command-theme-light'], ['mode', 'command-theme-light'],
    ]) {
      await input.fill(query)
      await expect(results).toHaveAttribute('aria-busy', 'false')
      await expect(options.first()).toHaveAttribute('id', expected)
      if (query) await expect(options.last()).toHaveAttribute('id', 'command-all-meetings')
      await expect(results.locator('[aria-selected="true"]')).toHaveAttribute('id', expected)
      await expect(input).toHaveAttribute('aria-activedescendant', expected)
      await expect(results.locator('[aria-selected="true"] .search-return, [aria-selected="true"] .search-shortcut')).toBeVisible()
      await expect(page.getByTestId('search-result')).toHaveCount(1)
    }
    // Commands, folders and meetings retain a single keyboard order across the fixed and scrolling sections.
    await input.fill('')
    await expect(results).toHaveAttribute('aria-busy', 'false')
    await input.fill('dark')
    await expect(options).toHaveCount(4)
    await expect(input).toHaveAttribute('aria-activedescendant', 'command-theme-dark')
    await expect(options.nth(1)).toHaveAttribute('id', `command-folder-${folder!.id}`)
    await expect(options.nth(2)).toHaveAttribute('id', `search-${id}`)
    await expect(options.last()).toHaveAttribute('id', 'command-all-meetings')
    await page.keyboard.press('ArrowDown')
    await expect(input).toHaveAttribute('aria-activedescendant', `command-folder-${folder!.id}`)
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    await expect(input).toHaveAttribute('aria-activedescendant', 'command-all-meetings')
    await page.keyboard.press('ArrowUp')
    await expect(input).toHaveAttribute('aria-activedescendant', `search-${id}`)
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('search')).toHaveCount(0)
    expect(await page.evaluate(() => window.yogurt.nav.current())).toBe(`/note/${id}`)
    await page.keyboard.press('Meta+k')
    await input.fill('set')
    await expect(page.getByTestId('command-settings')).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('settings')).toBeVisible()
  } finally { await app.close() }
})

test('Enter during a pending search follows command ranking', async () => {
  const { app, page } = await launch({ YOGURT_FAKE_SEARCH_SLOW: '1' })
  try {
    const id = await app.evaluate(() => (globalThis as unknown as { __fake__: { bigMeeting(n: number): string } }).__fake__.bigMeeting(0))
    await page.evaluate(id => window.yogurt.meetings.rename(id, 'Dark mode planning'), id)
    await page.evaluate(() => window.yogurt.settings.setTheme('light'))
    await page.keyboard.press('Meta+k')
    await expect(page.getByTestId('search-input')).toBeFocused()
    await expect(page.getByTestId('command-theme-dark')).toHaveCount(0)
    await page.getByTestId('search-input').fill('dark')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('search')).toHaveCount(0)
    expect((await page.evaluate(() => window.yogurt.settings.get())).theme).toBe('dark')
    await expect(page.getByTestId('home')).toBeVisible()
    await page.keyboard.press('Meta+k')
    await page.getByTestId('search-input').fill('mode')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('search')).toHaveCount(0)
    expect((await page.evaluate(() => window.yogurt.settings.get())).theme).toBe('light')
    await expect(page.getByTestId('home')).toBeVisible()
  } finally { await app.close() }
})

test('Ask is pinned and sends the question into a new conversation, including folder scope', async () => {
  const { app, page } = await launch()
  try {
    const folder = await page.evaluate(() => window.yogurt.folders.create('Project'))
    for (const scoped of [false, true]) {
      await page.evaluate(route => window.yogurt.nav.go(route), scoped ? `/folder/${folder!.id}` : '')
      await expect(page.getByTestId(scoped ? 'folder-title' : 'home')).toBeVisible()
      await page.keyboard.press('Meta+k')
      const query = 'What did we decide about the launch?'
      await page.getByTestId('search-input').fill(query)
      const ask = page.getByTestId('search-ask')
      await expect(page.getByRole('listbox').getByRole('option').first()).toHaveAttribute('id', 'search-ask')
      await expect(ask).toContainText('Ask Yogurt')
      await expect(ask.locator('.command-label')).toHaveText(query)
      await expect(ask).toHaveAttribute('aria-selected', 'true')
      if (scoped) await ask.click()
      else await page.keyboard.press('Enter')
      await expect(page.getByTestId('search')).toHaveCount(0)
      await expect(page.getByTestId('chat-page')).toBeVisible()
      await expect(page.getByTestId('chat-page-question')).toHaveText(query)
      const conversation = await page.evaluate(async () => window.yogurt.conversations.get((await window.yogurt.nav.current()).slice(6)))
      expect(conversation!.turns).toHaveLength(1)
      expect(conversation!.chips.map(c => ({ kind: c.kind, id: c.id }))).toEqual(scoped ? [{ kind: 'folder', id: folder!.id }] : [])
    }
  } finally { await app.close() }
})

test('a parsed date chip can be removed with its button or Backspace', async () => {
  const { app, page } = await launch()
  try {
    await page.keyboard.press('Meta+k')
    const input = page.getByTestId('search-input')
    for (const keyboard of [false, true]) {
      await input.fill('standup nov 10')
      await expect(page.getByTestId('search-date')).toBeVisible()
      await expect(page.getByTestId('search-date-highlight')).toHaveText('nov 10')
      if (keyboard) {
        await input.evaluate(el => (el as HTMLInputElement).setSelectionRange(0, 0))
        await page.keyboard.press('Backspace')
      } else await page.getByTestId('search-date-clear').click()
      await expect(page.getByTestId('search-date')).toHaveCount(0)
      await expect(input).toHaveValue('standup')
      await expect(input).toBeFocused()
    }
  } finally { await app.close() }
})

test('selection updates the shortcut and footer, and the secondary shortcut sends to Ask', async () => {
  const { app, page } = await launch()
  try {
    await page.keyboard.press('Meta+k')
    const input = page.getByTestId('search-input')
    await expect(input).toBeFocused()
    await input.fill('settings')
    const settings = page.getByTestId('command-settings')
    await expect(settings).toHaveAttribute('aria-selected', 'true')
    await expect(settings.locator('.search-shortcut > .sr-only')).toHaveText('⌘,')
    await expect(settings.locator('svg')).toHaveCount(0)
    await expect(page.getByTestId('search-primary-hint')).toHaveText('↵Go to')
    await expect(page.getByTestId('search-secondary-hint')).toContainText('Ask')
    await page.keyboard.press('ArrowDown')
    await expect(settings.locator('kbd')).toHaveCount(0)
    await expect(page.locator('[data-testid^="command-settings-"]')).toHaveCount(0)
    await expect(page.getByTestId('command-all-meetings')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('search-primary-hint')).toHaveText('↵Search')
    await expect(page.locator('[role=option] kbd')).toHaveCount(1)
    await page.keyboard.press('Meta+Enter')
    await expect(page.getByTestId('search')).toHaveCount(0)
    await expect(page.getByTestId('chat-page-question')).toHaveText('settings')
    await page.keyboard.press('Meta+k')
    await input.fill('Octob')
    await expect(page.getByTestId('search-date-highlight')).toHaveCount(0)
    await input.fill('October 28')
    await expect(page.getByTestId('search-date-highlight')).toHaveText('October 28')
    await expect(page.getByTestId('search-date')).toContainText('October 28')
    await page.keyboard.press('Tab')
    await expect(page.getByTestId('search-date-clear')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(input).toHaveValue('')
    await expect(page.getByTestId('search-date')).toHaveCount(0)
  } finally { await app.close() }
})

test('people filters recognize exact identities and require a choice for partial names', async () => {
  const { app, page } = await launch()
  try {
    const ids = await app.evaluate(() => {
      const fake = (globalThis as unknown as { __fake__: { bigMeeting(n: number): string } }).__fake__
      return [fake.bigMeeting(0), fake.bigMeeting(0), fake.bigMeeting(0)]
    })
    await page.evaluate(async ids => {
      for (const id of ids.slice(0, 2)) await window.yogurt.meetings.setAttendees(id, [{ name: 'Riley Example', email: 'riley@example.test' }])
      await window.yogurt.meetings.rename(ids[2], 'Riley Example')
    }, ids)
    await page.keyboard.press('Meta+k')
    const input = page.getByTestId('search-input')
    for (const query of ['Riley Example', 'riley@example.test']) {
      await input.fill(query)
      await expect(page.getByTestId('search-person-filter')).toHaveCount(1)
      await expect(page.getByTestId('search-person-highlight')).toHaveText(query)
      await expect(input).toHaveValue(query)
      await expect(page.getByTestId('command-settings')).toHaveCount(0)
      await expect(page.getByTestId('search-result')).toHaveCount(2)
      await page.getByTestId('search-person-filter').getByRole('button').click()
      await expect(input).toHaveValue('')
    }
    for (const key of ['Enter', 'Tab']) {
      await input.fill('Ril today')
      await expect(page.getByTestId('search-person-filter')).toHaveCount(0)
      await expect(page.getByTestId('search-person')).toHaveCount(1)
      await expect(page.getByTestId('search-result')).toHaveCount(3)
      await page.getByTestId('search-person').hover()
      await page.keyboard.press(key)
      await expect(page.getByTestId('search-person-filter')).toHaveCount(1)
      await expect(input).toHaveValue('Riley Example today')
      await expect(page.getByTestId('search-person-highlight')).toHaveText('Riley Example')
      await expect(page.getByTestId('search-result')).toHaveCount(2)
      await page.getByTestId('search-date-clear').click()
      await input.evaluate((el: HTMLInputElement) => el.setSelectionRange(0, 0))
      await page.keyboard.press('Backspace')
      await expect(page.getByTestId('search-person-filter')).toHaveCount(0)
      await expect(input).toHaveValue('')
      await expect(page.getByTestId('search-result')).toHaveCount(2)
    }
  } finally { await app.close() }
})

test('closing the palette cancels a pending Enter while search is still answering', async () => {
  const { app, page } = await launch({ YOGURT_FAKE_SEARCH_SLOW: '1' })
  try {
    await app.evaluate(() => (globalThis as unknown as { __fake__: { manyMeetings(n: number): void } }).__fake__.manyMeetings(1))
    await page.reload()
    await expect(page.getByTestId('past-note')).toBeVisible()
    await page.keyboard.press('Meta+k')
    await page.getByTestId('search-input').fill('bud')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('search')).toHaveCount(0)
    // The fake search replies after one second; a closed palette must not navigate then.
    await page.waitForTimeout(1200)
    await expect(page.getByTestId('home')).toBeVisible()
  } finally { await app.close() }
})

test('bracket history works in both directions, branches correctly, and keeps a note draft', async () => {
  const { app, page } = await launch()
  try {
    await app.evaluate(() => (globalThis as unknown as { __fake__: { manyMeetings(n: number): void } }).__fake__.manyMeetings(1))
    await page.reload()
    await page.getByTestId('past-note').click()
    const id = (await page.evaluate(() => window.yogurt.nav.current())).slice(6)
    await page.getByTestId('note-notes-tab').click()
    await page.getByTestId('note-mine').fill('Keep this draft through navigation.')
    await page.keyboard.press('Meta+[')
    await expect(page.getByTestId('home')).toBeVisible()
    await page.keyboard.press('Meta+]')
    await expect(page.getByTestId('note')).toBeVisible()
    await page.getByTestId('note-notes-tab').click()
    await expect(page.getByTestId('note-mine')).toContainText('Keep this draft through navigation.')
    expect((await page.evaluate(id => window.yogurt.notes.get(id), id)).mine).toContain('Keep this draft through navigation.')
    await page.keyboard.press('Meta+,')
    await expect(page.getByTestId('settings')).toBeVisible()
    await closeSettings(page)
    await expect(page.getByTestId('note')).toBeVisible()
    await page.getByTestId('nav-chat').click()
    await expect(page.getByTestId('chat-page')).toBeVisible()
    await page.keyboard.press('Meta+]')
    await expect(page.getByTestId('chat-page')).toBeVisible()
    await page.getByTestId('nav-back').click()
    await expect(page.getByTestId('note')).toBeVisible()
    await page.getByTestId('nav-forward').click()
    await expect(page.getByTestId('chat-page')).toBeVisible()
    await page.keyboard.down('Meta')
    await page.keyboard.press('[')
    await page.keyboard.press('[')
    await page.keyboard.up('Meta')
    await expect(page.getByTestId('home')).toBeVisible()
    await page.keyboard.down('Meta')
    await page.keyboard.press(']')
    await page.keyboard.press(']')
    await page.keyboard.up('Meta')
    await expect(page.getByTestId('chat-page')).toBeVisible()
    await page.getByTestId('folder-create').click()
    await expect(page.getByTestId('folder-name')).toBeVisible()
    await page.keyboard.press('Meta+[')
    await expect(page.getByTestId('folder-name')).toBeVisible()
    await expect(page.getByTestId('chat-page')).toBeVisible()
    await page.keyboard.press('Escape')
  } finally { await app.close() }
})

test('typing keeps the settled rows, hints and panel height between keystrokes', async () => {
  const { app, page } = await launch()
  try {
    await app.evaluate(() => (globalThis as unknown as { __fake__: { manyMeetings(n: number): void } }).__fake__.manyMeetings(1))
    await page.reload()
    await expect(page.getByTestId('past-note')).toBeVisible()
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.keyboard.press('Meta+k')
    const panel = page.getByTestId('search'), input = panel.getByRole('combobox'), list = panel.getByRole('listbox')
    for (const [prefix, suffix, marker, label, hint] of [
      ['uncr', 'ates', 'search-none', 'No matches', '↵Search'],
      ['bud', 'get', 'search-result', 'Budget review', '↵Open note'],
    ]) {
      await input.fill(prefix)
      await expect(list).toHaveAttribute('aria-busy', 'false')
      await expect(panel.getByTestId(marker)).toContainText(label)
      await expect(panel.getByTestId('search-primary-hint')).toHaveText(hint)
      const observation = await panel.evaluateHandle((el, marker) => {
        const row = el.querySelector(`[data-testid="${marker}"]`)!
        const footer = el.querySelector('.search-footer')!
        const height = el.getBoundingClientRect().height, hints = footer.textContent
        const changes = new Set<string>()
        let searches = 0
        const observer = new MutationObserver(records => {
          searches += records.filter(r => r.attributeName === 'aria-busy' && r.oldValue === 'false').length
          if (!row.isConnected) changes.add('result detached')
          if (el.getBoundingClientRect().height !== height) changes.add('panel height changed')
          if (footer.textContent !== hints) changes.add('footer hints changed')
        })
        observer.observe(el, { subtree: true, childList: true, characterData: true, attributeFilter: ['aria-busy'], attributeOldValue: true })
        return () => { observer.disconnect(); return { searches, changes: [...changes] } }
      }, marker)
      for (const key of suffix) {
        await input.press(key)
        await expect(list).toHaveAttribute('aria-busy', 'false')
      }
      expect(await observation.evaluate(finish => finish())).toEqual({ searches: suffix.length, changes: [] })
      await expect(input).toHaveValue(prefix + suffix)
      await observation.dispose()
    }
  } finally { await app.close() }
})

test('shortcut help opens from the palette and its footer, is searchable, and closes with Escape', async () => {
  const { app, page } = await launch()
  try {
    const opener = page.getByTestId('nav-home')
    await opener.click()
    await page.keyboard.press('Meta+k')
    await page.getByTestId('search-input').fill('shortcuts')
    await expect(page.getByTestId('command-shortcuts')).toBeVisible()
    await page.getByTestId('command-shortcuts').click()
    const help = page.getByTestId('shortcuts-dialog')
    await expect(help).toBeVisible()
    await expect(help.getByRole('textbox')).toBeFocused()
    await help.getByRole('textbox').fill('forward')
    await expect(help.getByTestId('shortcut-row')).toHaveCount(1)
    await expect(help).toContainText('⌘]')
    await page.keyboard.press('Escape')
    await expect(help).toHaveCount(0)
    await expect(opener).toBeFocused()
    await expect(opener).toHaveCSS('outline-style', 'none')
    await page.keyboard.press('Meta+k')
    await page.getByTestId('search-shortcuts').click()
    await expect(help).toBeVisible()
    await page.keyboard.press('Escape')
    await page.keyboard.press('Meta+/')
    await expect(help).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('home')).toBeVisible()
  } finally { await app.close() }
})

test('closing Settings preserves a paged meeting list and history restores its scroll position', async () => {
  const { app, page } = await launch()
  try {
    await app.evaluate(() => (globalThis as unknown as { __fake__: { manyMeetings(n: number): void } }).__fake__.manyMeetings(180))
    await page.reload()
    const library = page.locator('.native-library')
    await expect(page.getByTestId('past-note').first()).toBeVisible()
    // Load beyond the first page before leaving; restoring only the offset would clamp against 40 rows.
    await library.evaluate(el => el.scrollTop = el.scrollHeight)
    await expect.poll(() => page.getByTestId('past-note').count()).toBeGreaterThan(40)
    await library.evaluate(el => el.scrollTop = 2700)
    const homeTop = await library.evaluate(el => el.scrollTop)
    await page.keyboard.press('Meta+,')
    await expect(page.getByTestId('settings')).toBeVisible()
    await page.getByRole('link', { name: 'View on GitHub' }).scrollIntoViewIfNeeded()
    await closeSettings(page)
    await expect(page.getByTestId('home')).toBeVisible()
    await expect.poll(() => library.evaluate(el => el.scrollTop)).toBeCloseTo(homeTop, 0)
    await page.getByTestId('nav-chat').click()
    await expect(page.getByTestId('chat-page')).toBeVisible()
    await page.keyboard.press('Meta+[')
    await expect(page.getByTestId('home')).toBeVisible()
    await expect.poll(() => library.evaluate(el => el.scrollTop)).toBeCloseTo(homeTop, 0)
    await page.keyboard.press('Meta+]')
    await expect(page.getByTestId('chat-page')).toBeVisible()
  } finally { await app.close() }
})


test('returning to a note keeps its reading tab and scroll position', async () => {
  const { app, page } = await launch()
  try {
    await app.evaluate(() => (globalThis as unknown as { __fake__: { manyMeetings(n: number): void } }).__fake__.manyMeetings(1))
    await page.reload()
    await page.getByTestId('past-note').click()
    await page.getByTestId('note-notes-tab').click()
    await page.getByTestId('note-mine').fill(Array.from({ length: 70 }, (_, i) => `Discussion point ${i + 1}.`).join('\n\n'))
    const pane = page.getByTestId('note-page-scroll')
    await pane.evaluate(el => el.scrollTop = 640)
    await expect.poll(() => pane.evaluate(el => el.scrollTop)).toBe(640)
    await page.keyboard.press('Meta+,')
    await expect(page.getByTestId('settings')).toBeVisible()
    await closeSettings(page)
    await expect(page.getByTestId('note-notes-tab')).toHaveAttribute('aria-selected', 'true')
    await expect.poll(() => pane.evaluate(el => el.scrollTop)).toBe(640)
    await expect(page.getByTestId('note-mine')).toContainText('Discussion point 70.')
  } finally { await app.close() }
})

test("a mouse's back and forward buttons move through pages like ⌘[ and ⌘]", async () => {
  const { app, page } = await launch()
  try {
    await page.keyboard.press('Meta+2')
    await expect(page.getByTestId('chat-page')).toBeVisible()
    // the side buttons as Chromium gets them from the mouse (a Logitech's back and forward)
    const cdp = await page.context().newCDPSession(page)
    const side = async (button: 'back' | 'forward') => {
      for (const type of ['mousePressed', 'mouseReleased'] as const) await cdp.send('Input.dispatchMouseEvent', { type, x: 400, y: 300, button, clickCount: 1 })
    }
    await side('back')
    await expect(page.getByTestId('home')).toBeVisible()
    await side('forward')
    await expect(page.getByTestId('chat-page')).toBeVisible()
  } finally { await app.close() }
})

test('the palette recovers from a rejected read', async () => {
  const { app, page } = await launch({ YOGURT_BACKGROUND: process.env.YOGURT_BACKGROUND ?? '1' })
  try {
    const setAvailable = (available: boolean) => app.evaluate(({ ipcMain }, available) => {
      ipcMain.removeHandler('search:query')
      ipcMain.handle('search:query', (_event, q: string) => {
        if (q !== 'Planning') return []
        if (!available) throw new Error('Read failed')
        return [{ meetingId: 'planning', title: 'Planning review', startedAt: 1, parts: [], attendees: [], preview: '' }]
      })
    }, available)
    await setAvailable(false)
    await page.keyboard.press('ControlOrMeta+k')
    await page.getByTestId('search-input').fill('Planning')
    const retry = page.getByTestId('search-retry')
    await expect(retry).toBeVisible()
    await expect(page.getByTestId('search-result')).toHaveCount(0)
    await setAvailable(true)
    await retry.click()
    await expect(page.getByTestId('search-result')).toContainText('Planning review')
    await expect(page.getByTestId('search-retry')).toHaveCount(0)
    await expect(page.getByRole('listbox')).toHaveAttribute('aria-busy', 'false')
  } finally { await app.close() }
})
