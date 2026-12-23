import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

async function launch(withAgenda = false) {
  const app = await electron.launch({ args: [join(import.meta.dirname, '../out/main/index.js')], env: {
    ...process.env, YOGURT_FAKE: '1', ...(withAgenda && { YOGURT_FAKE_CALENDAR: 'granted' }),
    YOGURT_USER_DATA: mkdtempSync(join(tmpdir(), 'yogurt-start-')),
  } })
  const page = await app.firstWindow()
  await expect(page.getByTestId('home')).toBeVisible()
  return { app, page }
}
async function folderPage(page: Page) {
  const folder = await page.evaluate(async () => {
    const folder = (await window.yogurt.folders.create('Therapy'))!
    window.yogurt.nav.go(`/folder/${folder.id}`)
    return folder
  })
  await expect(page.getByTestId('folder-title')).toHaveText('Therapy')
  return folder
}
const meetingId = (page: Page) => page.evaluate(async () => (await window.yogurt.nav.current()).slice('/note/'.length))
const foldersOf = (page: Page, id: string) => page.evaluate(id => window.yogurt.folders.of(id), id)
const stop = async (page: Page) => {
  await page.getByTestId('note-stop').click()
  await expect(page.getByTestId('note-state')).not.toHaveAttribute('data-state', 'recording')
}

test('Medical checks stale Resume requests and returns from a tray recording to its transcript', async () => {
  const { app, page } = await launch()
  try {
    expect(await page.evaluate(() => window.yogurt.capabilities.calendar)).toBe(false)
    // A stale Resume choice must not turn into a new session without a privacy decision.
    expect(await page.evaluate(() => window.escriba.session.startExisting(null, undefined, '00000000-0000-4000-8000-000000000000'))).toEqual({ error: 'gone' })
    expect(await page.evaluate(() => window.yogurt.widget.state())).toBeNull()
    await app.evaluate(() => (globalThis as unknown as { __fake__: { trayClick(action: string): void } }).__fake__.trayClick('new'))
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    const id = await meetingId(page)
    await expect(page.getByTestId('note-transcript-toggle')).toHaveAttribute('aria-selected', 'true')
    await page.getByTestId('nav-home').click()
    await expect(page.getByTestId('home')).toBeVisible()
    await app.evaluate(() => (globalThis as unknown as { __fake__: { warn(code: string): void } }).__fake__.warn('no-mic'))
    await expect(page.getByTestId('recording-warning')).toBeVisible()
    await page.getByTestId('recording-warning-open').click()
    await expect(page.getByTestId('rec-hint')).toBeVisible()
    await expect(page.getByTestId('recording-warning')).toHaveCount(0)
    await expect(page.getByTestId('recording-return')).toHaveAttribute('aria-current', 'page')
    expect(await meetingId(page)).toBe(id)
    await stop(page)
  } finally { await app.close() }
})

test('a live event resumes the same note from the title bar and menu, keeping the edited-summary safeguard', async () => {
  test.setTimeout(90_000)
  const { app, page } = await launch(true)
  try {
    const now = await page.evaluate(() => { const date = new Date(); date.setHours(12, 0, 0, 0); return +date })
    await page.clock.setFixedTime(now)
    await app.evaluate(async (_e, now) => {
      const fake = (globalThis as unknown as { __fake__: { advance(ms: number): Promise<void>; calendarEvents(events: unknown[]): void } }).__fake__
      await fake.advance(now - Date.now())
      fake.calendarEvents([{ id: 'resume-event', title: 'Resume fixture', start: new Date(now - 60_000).toISOString(), end: new Date(now + 30 * 60_000).toISOString(), attendees: [] }])
    }, now)
    await page.reload()
    await expect(page.getByTestId('new-note')).toHaveText('Take notes · Resume fixture')
    await page.getByTestId('new-note').click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    const id = await meetingId(page)
    await expect.poll(() => page.evaluate(id => window.yogurt.transcript.get(id).then(lines => lines.length), id), { timeout: 20_000 }).toBeGreaterThan(0)
    await app.evaluate(() => { process.env.YOGURT_FAKE_LLM_MS = '120' })
    await stop(page)
    await expect.poll(() => page.evaluate(id => window.yogurt.notes.get(id).then(notes => notes.status), id)).toBe('writing')
    await page.getByTestId('note-summary-tab').click()
    // The tab changes in a view-transition callback; establish the reading state before leaving.
    await expect(page.getByTestId('note-summary-tab')).toHaveAttribute('aria-selected', 'true')
    const prior = await page.evaluate(id => window.yogurt.transcript.get(id), id)
    await page.getByTestId('nav-home').click()
    await expect(page.getByTestId('new-note')).toHaveText('Resume recording')
    await page.getByTestId('new-note').click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    await expect(page.getByTestId('summary-stop')).toHaveCount(0)
    await app.evaluate(() => { process.env.YOGURT_FAKE_LLM_MS = '1' })
    expect(await meetingId(page)).toBe(id)
    await expect(page.getByTestId('resume-confirm')).toHaveCount(0)
    await expect(page.getByTestId('note-transcript-toggle')).toHaveAttribute('aria-selected', 'true')
    const continued = await page.evaluate(id => window.yogurt.transcript.get(id), id)
    for (const line of prior) expect(continued.find(next => next.id === line.id)).toEqual(line)
    expect(await page.evaluate(() => window.yogurt.meetings.cards({ limit: 10 }))).toHaveLength(1)

    await page.getByTestId('note-notes-tab').click()
    await page.getByRole('textbox', { name: 'My notes', exact: true }).fill('Keep this earlier decision.')
    await stop(page)
    await expect(page.getByTestId('note-resume')).toHaveAccessibleName('Resume recording', { timeout: 30_000 })
    await expect(page.getByTestId('note-resume')).toBeEnabled()
    await page.getByTestId('note-summary-tab').click()
    await page.getByRole('textbox', { name: 'Summary', exact: true }).fill('Keep this edited summary until confirmation.')
    await page.getByTestId('nav-home').click()
    await page.getByTestId('recording-choices').click()
    const row = page.getByTestId('recording-meeting')
    await expect(row).toContainText('Resume notes · Resume fixture')
    await row.click()
    await expect(page.getByTestId('resume-confirm')).toBeVisible()
    expect(await meetingId(page)).toBe(id)
    await page.getByTestId('resume-cancel').click()
    await expect(page.getByTestId('note-state')).not.toHaveAttribute('data-state', 'recording')
    // The Summary editor keeps its heading block, so the saved text may start with markdown.
    expect((await page.evaluate(id => window.yogurt.notes.get(id), id)).enhanced).toContain('Keep this edited summary until confirmation.')
    await page.getByTestId('nav-home').click()
    await page.getByTestId('new-note').click()
    await page.getByTestId('resume-yes').click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    await expect(page.getByTestId('note-transcript-toggle')).toHaveAttribute('aria-selected', 'true')
    await page.getByTestId('note-notes-tab').click()
    await expect(page.getByRole('textbox', { name: 'My notes', exact: true })).toHaveText('Keep this earlier decision.')
    expect(await meetingId(page)).toBe(id)
    expect(await page.evaluate(() => window.yogurt.meetings.cards({ limit: 10 }))).toHaveLength(1)
  } finally { await app.close() }
})

test('recording from a folder files the note immediately and keeps it there after navigation', async () => {
  const { app, page } = await launch()
  try {
    const folder = await folderPage(page)
    const empty = page.getByTestId('folder-empty')
    for (const name of ['Add meetings', 'New note', 'Record']) {
      await expect(empty.getByRole('button', { name, exact: true })).toBeVisible()
    }
    await page.getByTestId('start-recording').click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    const id = await meetingId(page)
    await expect(page.getByTestId('note-folders-summary')).toHaveText('Therapy')
    await expect(page.getByTestId('folder-suggestion')).toHaveCount(0)
    expect(await foldersOf(page, id)).toMatchObject([{ id: folder.id }])
    await expect(page.locator('[role="dialog"]').filter({ hasNot: page.getByText("Let everyone know you're recording.", { exact: true }) })).toHaveCount(0)
    await stop(page)
    await page.evaluate(id => window.yogurt.nav.go(`/folder/${id}`), folder.id)
    await page.getByTestId('past-note').click()
    await page.reload()
    await expect(page.getByTestId('note-folders-summary')).toHaveText('Therapy')
    expect(await foldersOf(page, id)).toMatchObject([{ id: folder.id }])
  } finally { await app.close() }
})

test('a folder note can record later in the same folder; Meetings and Chat create unfiled recordings', async () => {
  const { app, page } = await launch()
  try {
    const folder = await folderPage(page)
    await page.keyboard.press('ControlOrMeta+n')
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'prepared')
    await expect(page.getByTestId('note-folders-summary')).toHaveText('Therapy')
    const id = await meetingId(page)
    const editor = page.getByRole('textbox', { name: 'My notes', exact: true })
    await editor.fill('Written before recording.')
    await page.getByTestId('note-start').click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    expect(await meetingId(page)).toBe(id)
    await page.getByTestId('note-notes-tab').click()
    await expect(editor).toHaveText('Written before recording.')
    expect(await foldersOf(page, id)).toMatchObject([{ id: folder.id }])
    await stop(page)

    await page.getByTestId('nav-home').click()
    await page.getByTestId('new-note').click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    await expect(page.getByTestId('folder-suggestion')).toHaveCount(0)
    await stop(page)

    await page.getByTestId('nav-chat').click()
    await page.getByTestId('start-recording').click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    await expect(page.getByTestId('folder-suggestion')).toHaveCount(0)
    expect(await foldersOf(page, await meetingId(page))).toEqual([])
    await stop(page)
    await page.getByTestId('nav-chat').click()
    const chat = await page.evaluate(() => window.yogurt.conversations.ask(null, 'What was discussed?'))
    await page.evaluate(id => window.yogurt.nav.go(`/chat/${id}`), chat)
    await expect(page.getByTestId('chat-page')).toBeVisible()
    await expect(page.locator('#workspace-actions').getByTestId('start-recording')).toBeEnabled()
    await page.getByTestId('start-recording').click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    expect(await foldersOf(page, await meetingId(page))).toEqual([])
    await stop(page)
  } finally { await app.close() }
})

test('a failed folder start stays on the folder with no membership or pending suggestion', async () => {
  const { app, page } = await launch()
  try {
    const folder = await folderPage(page)
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('meetings:start')
      ipcMain.handle('meetings:start', () => ({ error: 'failed' }))
    })
    await page.getByTestId('start-recording').click()
    await expect(page.getByTestId('start-recording-message')).toBeVisible()
    await expect(page.getByTestId('start-recording')).toBeEnabled()
    await expect(page.getByTestId('folder-page')).toBeVisible()
    await expect(page.getByTestId('folder-suggestion')).toHaveCount(0)
    expect(await page.evaluate(id => window.yogurt.meetings.cards({ folder: id, limit: 10 }), folder.id)).toEqual([])
  } finally { await app.close() }
})

test('an active recording replaces start actions and a raced start identifies the existing note', async () => {
  const { app, page } = await launch()
  try {
    const folder = await folderPage(page)
    // A second entry point wins the race after this button was shown but before its request reaches main.
    await app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as typeof ipcMain & { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
      const start = handlers.get('meetings:start')!
      ipcMain.removeHandler('meetings:start')
      ipcMain.handle('meetings:start', async (...args) => { await start(args[0], null); return start(...args) })
    })
    await page.getByTestId('start-recording').click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    const id = await meetingId(page)
    const reused = await page.evaluate(() => window.yogurt.meetings.start(null))
    expect(reused).toEqual({ id, alreadyRecording: true })
    await expect(page.getByTestId('folder-suggestion')).toHaveCount(0)
    for (const route of [`/folder/${folder.id}`, '/chat']) {
      await page.evaluate(route => window.yogurt.nav.go(route), route)
      await expect(page.getByTestId('recording-return')).toBeVisible()
      await expect(page.getByTestId('start-recording')).toHaveCount(0)
    }
    expect(await foldersOf(page, id)).toEqual([])
    await page.getByTestId('recording-return').click()
    await stop(page)
  } finally { await app.close() }
})

test('localized recording actions leave room for a long folder title at the smallest window width', async () => {
  const { app, page } = await launch(true)
  try {
    const folder = await folderPage(page)
    const title = 'Planning the next release and reviewing open questions '.repeat(4).trim()
    await app.evaluate((_e, title) => {
      const now = Date.now()
      ;(globalThis as unknown as { __fake__: { calendarEvents(events: unknown[]): void } }).__fake__.calendarEvents([
        { id: 'long-title', title, start: new Date(now - 60_000).toISOString(), end: new Date(now + 30 * 60_000).toISOString(), attendees: [] },
      ])
    }, title)
    // The fake calendar hook refreshes main's consumers; reload to read it in the renderer.
    await page.reload()
    await expect(page.getByTestId('start-recording')).toHaveAttribute('title', `Take notes · ${title}`)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => !w.webContents.getURL().includes('#'))!.setSize(720, 520))
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(720)
    await page.evaluate(id => window.yogurt.folders.rename(id, 'Therapy and personal reflections '.repeat(6)), folder.id)
    await expect(page.getByTestId('folder-title')).toHaveText('Therapy and personal reflections '.repeat(6).trim())
    for (const locale of ['en', 'de', 'ar']) {
      await page.evaluate(locale => window.yogurt.settings.setLanguage(locale), locale)
      await expect(page.locator('html')).toHaveAttribute('lang', locale)
      const action = page.getByTestId('start-recording')
      await expect(action).toBeVisible()
      await expect.poll(async () => {
        const heading = (await page.getByTestId('folder-title').boundingBox())!
        const toolbar = (await page.locator('.workspace-toolbar').boundingBox())!
        return heading.y - (toolbar.y + toolbar.height)
      }).toBeGreaterThanOrEqual(12)
      const split = (await page.locator('.recording-split').boundingBox())!
      expect(split.width).toBeLessThanOrEqual(276)
      expect(await action.locator('.recording-label-text:not(.recording-label-leaving)').evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true)
      await expect(action).toHaveAttribute('title', new RegExp(title.trim()))
      const button = split
      expect(button.x).toBeGreaterThanOrEqual(locale === 'ar' ? 132 : 0)
      expect(button.x + button.width).toBeLessThanOrEqual(await page.evaluate(() => innerWidth))
      await expect(action).toBeEnabled()
    }
  } finally { await app.close() }
})

test('two live meetings open the title-bar menu; arrows, Enter and Escape choose or dismiss it', async () => {
  const { app, page } = await launch(true)
  try {
    const now = await page.evaluate(() => { const date = new Date(); date.setHours(12, 0, 0, 0); return +date })
    await page.clock.setFixedTime(now)
    await app.evaluate(async (_e, now) => {
      const fake = (globalThis as unknown as { __fake__: { advance(ms: number): Promise<void>; calendarEvents(events: unknown[]): void } }).__fake__
      await fake.advance(now - Date.now())
      fake.calendarEvents([
        { id: 'first', title: 'Planning review', start: new Date(now - 60_000).toISOString(), end: new Date(now + 30 * 60_000).toISOString(), attendees: [{ name: 'Robin Vale', email: null }] },
        { id: 'second', title: 'Project review', start: new Date(now - 30_000).toISOString(), end: new Date(now + 30 * 60_000).toISOString(), attendees: [] },
        { id: 'soon', title: 'Release review', start: new Date(now + 8 * 60_000).toISOString(), end: new Date(now + 38 * 60_000).toISOString(), attendees: [] },
      ])
    }, now)
    await page.reload()
    const action = page.getByTestId('new-note')
    const menu = page.getByRole('menu', { name: 'Record', exact: true })
    await expect(action).toHaveText('Record')
    await expect(page.getByTestId('event-start')).toHaveCount(0)
    await page.getByTestId('recording-choices').click()
    await expect(menu).toBeVisible()
    await expect(page.getByTestId('note-state')).toHaveCount(0)
    await expect(menu.getByTestId('recording-meeting')).toHaveText(['Planning reviewNow', 'Project reviewNow', 'Release reviewin 8 min'])
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    await expect(page.getByTestId('recording-choices')).toBeFocused()
    await page.getByTestId('recording-choices').press('ArrowDown')
    await expect(menu.getByTestId('recording-meeting').first()).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    await expect(page.getByTestId('note-title')).toHaveText('Project review')
    const id = await meetingId(page)
    expect(await page.evaluate(id => window.yogurt.meetings.get(id).then(m => m?.eventId), id)).toBe('second')
    await page.getByTestId('nav-home').click()
    await expect(page.getByTestId('recording-return')).toBeVisible()
    await expect(page.getByTestId('recording-choices')).toHaveCount(0)
    await page.getByTestId('recording-return').click()
    await stop(page)
    await page.getByTestId('nav-home').click()
    await page.getByTestId('recording-choices').press('ArrowUp')
    await expect(menu.getByTestId('recording-mic-choice')).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(menu.getByTestId('recording-upload')).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(menu.getByTestId('recording-unattached')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    const unattached = await meetingId(page)
    expect(await page.evaluate(id => window.yogurt.meetings.get(id).then(m => m?.eventId), unattached)).toBeNull()
  } finally { await app.close() }
})
