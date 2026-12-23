import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const main = join(import.meta.dirname, '../out/main/index.js')
const zoom = { bundleId: 'us.zoom.xos', name: 'zoom.us' }

/** askFirst: "Stop recording when the call ends" off, so the end of a call asks (autoStop.spec.ts has it on) */
async function launch(o: { askFirst?: boolean; background?: boolean } = {}) {
  const userData = mkdtempSync(join(tmpdir(), 'yogurt-e2e-'))
  if (o.askFirst) writeFileSync(join(userData, 'settings.json'), JSON.stringify({ stopWhenCallEnds: false }))
  const app = await electron.launch({ args: [main], env: { ...process.env, ...(o.background ? { YOGURT_BACKGROUND: '1' } : {}), YOGURT_FAKE: '1', YOGURT_USER_DATA: userData } })
  const page = await app.firstWindow()
  await expect(page.getByTestId('home')).toBeVisible()
  return { app, page }
}
type Reading = { micApps: { bundleId: string; name: string }[]; events: unknown[] }
const signals = (app: ElectronApplication, r: Reading) =>
  app.evaluate((_e, r) => (globalThis as unknown as { __fake__: { signals(r: unknown): Promise<void> } }).__fake__.signals(r), r)
const advance = (app: ElectronApplication, ms: number) =>
  app.evaluate((_e, ms) => (globalThis as unknown as { __fake__: { advance(ms: number): Promise<void> } }).__fake__.advance(ms), ms)
const card = async (app: ElectronApplication): Promise<Page> => {
  for (let i = 0; i < 100; i++) {
    const w = app.windows().find((p) => p.url().includes('#prompt'))
    if (w) return w
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error('no prompt card')
}
const event = () => {
  const start = Date.now() - 60_000
  return { id: 'ev1', title: 'Design review', start, end: start + 30 * 60_000, attendees: [{ name: 'Guest', email: 'guest@example.test' }], url: 'https://zoom.us/j/1' }
}

test('a call starts: the card offers notes, and Take notes opens the meeting recording', async () => {
  const { app, page } = await launch()
  try {
    await signals(app, { micApps: [zoom], events: [event()] })
    const p = await card(app)
    await expect(p.getByTestId('prompt-heading')).toHaveText('Take notes?')
    await expect(p.getByTestId('prompt-heading')).toHaveCSS('font-size', '13px')
    await expect(p.getByTestId('prompt-title')).toHaveCSS('font-size', '12px')
    await expect(p.getByTestId('prompt-take-notes')).toHaveText('Start recording')
    await expect(p.getByTestId('prompt-take-notes')).not.toHaveClass(/primary/)
    await expect(p.getByTestId('prompt-title')).toHaveText('Design review')
    await p.getByTestId('prompt-take-notes').click()
    await expect(page.getByTestId('note-title')).toHaveText('Design review')
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-paused', 'false')
  } finally { await app.close() }
})

test('a call with no event is named after the app', async () => {
  const { app, page } = await launch()
  try {
    await signals(app, { micApps: [zoom], events: [] })
    const p = await card(app)
    await expect(p.getByTestId('prompt-title')).toHaveText('Zoom call')
    await p.getByTestId('prompt-take-notes').click()
    await expect(page.getByTestId('note-title')).toHaveText('Zoom call')
  } finally { await app.close() }
})

test('the compact start offer follows appearance and stays open after interaction', async () => {
  const { app, page } = await launch()
  try {
    await page.evaluate(() => window.yogurt.settings.setTheme('light'))
    await signals(app, { micApps: [zoom], events: [event()] })
    const p = await card(app)
    await p.emulateMedia({ colorScheme: null })
    await expect(p.getByTestId('prompt')).toBeVisible()
    expect(await p.evaluate(() => ({width:innerWidth,height:innerHeight}))).toEqual({width:381,height:60})
    await expect(p.getByTestId('prompt')).toHaveCSS('background-color', 'rgb(255, 255, 255)')
    const heading = await p.getByTestId('prompt-heading').boundingBox(), action = await p.getByTestId('prompt-take-notes').boundingBox()
    expect(action!.x).toBeGreaterThan(heading!.x + heading!.width)
    await page.evaluate(() => window.yogurt.settings.setTheme('dark'))
    await expect(p.getByTestId('prompt')).toHaveCSS('background-color', 'rgb(41, 41, 43)')
    await p.clock.install(); await p.reload()
    await expect(p.getByTestId('prompt')).toBeVisible()
    await p.getByTestId('prompt').hover()
    await expect(p.getByTestId('prompt-countdown')).toHaveCSS('animation-play-state', 'paused')
    await p.clock.fastForward(20_000)
    expect(p.isClosed()).toBe(false)
    await p.getByTestId('prompt-take-notes').focus()
    await p.mouse.move(-10, -10)
    await p.clock.fastForward(20_000)
    expect(p.isClosed()).toBe(false)
    await p.getByTestId('prompt-take-notes').evaluate(el => (el as HTMLElement).blur())
    await p.clock.fastForward(60_000)
    expect(p.isClosed()).toBe(false)
    await expect(p.getByTestId('prompt')).toHaveAttribute('data-paused', 'true')
    await expect(p.getByTestId('prompt-countdown')).toHaveCSS('opacity', '0')
    await p.getByTestId('prompt-close').click()
    await expect.poll(() => p.isClosed()).toBe(true)
    await signals(app, { micApps: [zoom], events: [event()] })
    expect(app.windows().filter(w => w.url().includes('#prompt'))).toHaveLength(0)
  } finally { await app.close() }
})

test('an untouched start offer dismisses after twelve seconds and stays quiet for that meeting', async () => {
  const { app } = await launch()
  try {
    const ev = event()
    await signals(app, { micApps: [zoom], events: [ev] })
    const p = await card(app)
    await p.mouse.move(-10, -10)
    await p.clock.install({ time: 0 }); await p.clock.pauseAt(60_000); await p.reload()
    await expect(p.getByTestId('prompt')).toHaveAttribute('data-paused', 'false')
    await p.clock.fastForward(11_999)
    expect(p.isClosed()).toBe(false)
    await p.clock.fastForward(1)
    await expect.poll(() => p.isClosed()).toBe(true)
    await signals(app, { micApps: [zoom], events: [ev] })
    expect(app.windows().filter(w => w.url().includes('#prompt'))).toHaveLength(0)
  } finally { await app.close() }
})

test('closing the card keeps it quiet for that meeting', async () => {
  const { app } = await launch()
  try {
    const ev = event()
    await signals(app, { micApps: [zoom], events: [ev] })
    await (await card(app)).getByTestId('prompt-close').click()
    await expect.poll(() => app.windows().filter((w) => w.url().includes('#prompt')).length).toBe(0)
    await signals(app, { micApps: [zoom], events: [ev] })
    await new Promise((r) => setTimeout(r, 500))
    expect(app.windows().filter((p) => p.url().includes('#prompt'))).toHaveLength(0)
  } finally { await app.close() }
})

test('a browser on the mic without a meeting link makes no card', async () => {
  const { app } = await launch()
  try {
    await signals(app, { micApps: [{ bundleId: 'com.google.Chrome', name: 'Google Chrome' }], events: [] })
    await new Promise((r) => setTimeout(r, 500))
    expect(app.windows().filter((p) => p.url().includes('#prompt'))).toHaveLength(0)
  } finally { await app.close() }
})

test('when the call ends the card asks, and Stop stops the meeting; Keep going waits', async () => {
  const { app, page } = await launch({ askFirst: true })
  try {
    await signals(app, { micApps: [zoom], events: [event()] })
    await (await card(app)).getByTestId('prompt-take-notes').click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    // still on the call: nothing asked
    await advance(app, 20_000)
    await signals(app, { micApps: [zoom], events: [event()] })
    // Already quiet for a minute; the app must also be off the mic for 30 s.
    await app.evaluate(() => (globalThis as any).__fake__.silence(60_000))
    await signals(app, { micApps: [], events: [event()] })
    await advance(app, 31_000)
    const p = await card(app)
    await expect(p.getByTestId('prompt-heading')).toHaveText('Stop recording?')
    expect(await p.evaluate(() => [innerWidth, innerHeight])).toEqual([381, 60])
    await expect(p.locator('.call-prompt-icon')).toBeVisible()
    await expect(p.getByTestId('prompt-title')).toHaveText('Design review')
    await expect(p.getByTestId('prompt-countdown')).toHaveCount(0)
    await expect(p.getByRole('button', { name: 'Close', exact: true })).toHaveAttribute('data-testid', 'prompt-dismiss-stop')
    const boxes = await Promise.all(['prompt-keep-going', 'prompt-stop', 'prompt-dismiss-stop'].map(id => p.getByTestId(id).boundingBox()))
    const centres = boxes.map(b => b!.y + b!.height / 2)
    expect(Math.max(...centres) - Math.min(...centres)).toBeLessThan(1)
    await p.clock.install(); await p.reload()
    await expect(p.getByTestId('prompt-keep-going')).toBeVisible()
    await p.clock.fastForward(20_000)
    await expect(p.getByTestId('prompt-keep-going')).toBeVisible()
    await p.getByTestId('prompt-keep-going').click()
    await expect.poll(() => app.windows().filter((w) => w.url().includes('#prompt')).length).toBe(0)
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    await advance(app, 6 * 60_000)
    const q = await card(app)
    await q.getByTestId('prompt-stop').click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', /^(stopped|done)$/)
  } finally { await app.close() }
})
