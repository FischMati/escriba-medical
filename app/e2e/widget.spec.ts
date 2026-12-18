import { meterHeights } from './meterGeometry'
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const main = join(import.meta.dirname, '../out/main/index.js')
const zoom = { bundleId: 'us.zoom.xos', name: 'zoom.us' }
type Snap = { visible: boolean; view: { kind: string; note: { text: string } | null; crashed: boolean } | null; notice: { title: string; body: string; meetingId: string } | null; bounds: { x: number; y: number; width: number; height: number } | null; workArea: { x: number; y: number; width: number; height: number } }

async function launch(settings?: object, micAck?: string, ...switches: string[]) {
  const userData = mkdtempSync(join(tmpdir(), 'yogurt-e2e-'))
  if (settings) writeFileSync(join(userData, 'settings.json'), JSON.stringify(settings))
  // These tests control foreground/background explicitly instead of competing for native focus.
  const app = await electron.launch({ args: [...switches, main], env: { ...process.env, YOGURT_BACKGROUND: '1', YOGURT_FAKE: '1', YOGURT_USER_DATA: userData, ...(micAck && { YOGURT_FAKE_MIC_ACK: micAck }) } })
  // the config's actionTimeout never reaches Electron's windows: without this a click that can't land waits out the
  // whole test, and the stuck app then holds up the worker's teardown too (how "pause says Paused" failed once)
  app.context().setDefaultTimeout(15_000)
  const page = await app.firstWindow()
  await expect(page.getByTestId('home')).toBeVisible()
  return { app, page }
}
const fake = <T>(app: ElectronApplication, fn: string, arg?: unknown): Promise<T> =>
  app.evaluate((_e, [fn, arg]) => (globalThis as unknown as Record<string, Record<string, (a?: unknown) => unknown>>).__fake__[fn as string](arg), [fn, arg] as const) as Promise<T>
const snap = (app: ElectronApplication) => fake<Snap>(app, 'widget')
const windowOf = async (app: ElectronApplication, hash: string): Promise<Page> => {
  for (let i = 0; i < 100; i++) {
    const w = app.windows().find((p) => p.url().includes(hash))
    if (w) return w
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`no ${hash} window`)
}
/** a call starts and the card's Take notes is pressed: the meeting is recording */
async function record(app: ElectronApplication, page: Page) {
  await fake(app, 'signals', { micApps: [zoom], events: [] })
  await (await windowOf(app, '#prompt')).getByTestId('prompt-take-notes').click()
  await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
  const widget = await windowOf(app, '#widget')
  await expect(widget.getByTestId('widget')).toBeVisible()
  return widget
}

async function leaveRecorder(w: Page) {
  // The mic swaps its SVG under the pointer. Leave from a target that stays mounted.
  await w.getByTestId('widget-wave').hover()
  await w.mouse.move(0, 0)
}

test('the widget is a compact horizontal recorder with one live wave and no external shadow', async () => {
  const { app, page } = await launch()
  try {
    expect((await snap(app)).visible).toBe(false)
    const w = await record(app, page)
    const pill = w.getByTestId('widget')
    await expect(pill).toHaveAttribute('data-kind', 'recording')
    await expect(pill).toHaveCSS('width', '79px')
    await expect(pill).toHaveAccessibleName(/^Recording /)
    const s = await snap(app)
    expect(s.visible).toBe(true)
    const style = await pill.evaluate((el) => ({ shadow: getComputedStyle(el).boxShadow, width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height }))
    // The snapshot keeps the resting pill bounds.
    expect(style.height).toBe(42)
    expect(s.bounds).toMatchObject({ width: Math.ceil(style.width), height: 42 })
    expect(style.shadow).toBe('none')
    // one meter, moved by the microphone of the fake call
    await expect(w.getByTestId('widget-wave')).toHaveCount(1)
    await expect.poll(async () => Number(await w.getByTestId('widget-wave').getAttribute('data-level')), { timeout: 15_000 }).toBeGreaterThan(0.05)
    await expect(w.getByTestId('widget-time')).toHaveCSS('width', '0px')
    // Recording controls belong in the meeting; the entire pill opens that note.
    await expect(w.getByTestId('widget-pause')).toHaveCount(0)
    await expect(w.getByTestId('widget-stop')).toHaveCount(0)
    await expect(w.getByTestId('widget-resume')).toHaveCount(0)
    await expect(w.getByTestId('logo')).toBeVisible()
    await expect(w.getByTestId('logo')).toHaveAttribute('aria-label', 'Escriba Medical')
    await expect(w.getByTestId('logo').locator(':scope > rect')).toHaveCSS('fill', 'rgb(255, 255, 255)')
    for (const colorScheme of ['light', 'dark'] as const) {
      await w.emulateMedia({ colorScheme })
      // The charcoal recorder keeps the Medical accent in both appearances.
      const accent = 'rgb(177, 207, 227)'
      await expect(w.getByTestId('widget-wave')).toHaveCSS('color', accent)
    }
    await pill.hover()
    await expect(pill).toHaveAttribute('data-open', 'true')
    await expect(w.getByTestId('widget-time')).toBeVisible()
    await expect(w.getByTestId('widget-time')).not.toHaveText('0:00')
  } finally { await app.close() }
})

async function captureCenteredReadout(app: ElectronApplication, pill: Locator, path: string) {
  const png = await pill.screenshot({ path, scale: 'device' })
  const { boxes, controls, center, width } = await pill.evaluate(el => {
    const bounds = el.getBoundingClientRect()
    const boxes = ['widget-wave', el.getAttribute('data-open') === 'true' ? 'widget-time' : 'logo'].map(id => {
      const b = el.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect()
      return { left: b.left - bounds.left, right: b.right - bounds.left, mid: b.top - bounds.top + b.height / 2 }
    })
    const center = el.getAttribute('data-open') === 'true' ? 27 : bounds.height / 2
    const controls = [...el.querySelectorAll('[data-testid="logo"], .widget-mic, .widget-mic svg, .widget-mic-off, .widget-mic-off svg')].map(node => {
      const b = node.getBoundingClientRect()
      return b.top - bounds.top + b.height / 2
    })
    return { boxes, controls, center, width: bounds.width }
  })
  expect(Math.abs(boxes[0].mid - boxes[1].mid)).toBeLessThanOrEqual(0.5)
  for (const box of boxes) expect(Math.abs(box.mid - center)).toBeLessThanOrEqual(0.5)
  for (const mid of controls) expect(Math.abs(mid - center)).toBeLessThanOrEqual(0.5)
  expect(png.readUInt32BE(16)).toBe(Math.round(width) * 2)
  // The old line boxes already lined up. Check the painted mark, digits and strokes at Retina scale too.
  const ink = await app.evaluate(({ nativeImage }, { data, boxes, center }) => {
    const image = nativeImage.createFromBuffer(Buffer.from(data, 'base64'))
    const pixels = image.toBitmap(), stride = image.getSize().width * 4
    return boxes.map(box => {
      const left = Math.floor(box.left * 2), right = Math.ceil(box.right * 2)
      const firstRow = Math.round((center - 10) * 2), lastRow = Math.round((center + 10) * 2)
      const background = pixels.subarray(firstRow * stride + left * 4, firstRow * stride + left * 4 + 3)
      let top = Infinity, bottom = -Infinity
      for (let y = firstRow; y < lastRow; y++) {
        for (let x = left; x < right; x++) {
          const i = y * stride + x * 4
          if (background.some((channel, c) => pixels[i + c] > channel + 8)) {
            top = Math.min(top, y); bottom = Math.max(bottom, y + 1)
          }
        }
      }
      return (top + bottom) / 4
    })
  }, { data: png.toString('base64'), boxes, center })
  for (const mid of ink) expect(Math.abs(mid - center)).toBeLessThanOrEqual(0.5)
  expect(Math.abs(ink[0] - ink[1])).toBeLessThanOrEqual(0.5)
}

test('each visible recorder frame fits its contents across hover, mute and unmute', async () => {
  const { app, page } = await launch()
  try {
    const w = await record(app, page), pill = w.getByTestId('widget')
    const header = page.getByTestId('note-mic'), mic = w.getByTestId('widget-mic')
    const badge = w.getByTestId('widget-mic-off')
    const watch = await pill.evaluateHandle(el => {
      const errors = new Set<string>(), seen = new Set<string>()
      const header = ['logo', 'widget-wave', 'widget-time'].map(id => el.querySelector(`[data-testid="${id}"]`))
      const sample = () => {
        const open = el.dataset.open === 'true', bounds = el.getBoundingClientRect()
        const timer = el.querySelector('.widget-time')
        const mark = el.querySelector('[data-testid="logo"]')!.getBoundingClientRect()
        if (!timer) errors.add('timer unmounted')
        if (header.some(node => !node || !el.contains(node))) errors.add('header node swapped')
        const moving = el.getAnimations({ subtree: true }).some(a => a.playState === 'running' && !((a.effect as KeyframeEffect | null)?.target?.closest('.recording-wave')))
        const divider = el.querySelector('.widget-mic-status')?.getBoundingClientRect()
        const label = open ? 'expanded' : divider ? 'muted pill' : 'unmuted pill'
        seen.add(label)
        const width = open ? 340 : 79 + (divider ? 49 : 0)
        if (!moving && Math.abs(bounds.width - width) > 0.01) errors.add(`${label} width ${bounds.width}, expected ${width}`)
        if (bounds.left < 0 || bounds.top < 0 || bounds.right > innerWidth || bounds.bottom > innerHeight) errors.add('surface outside native window')
        const wave = el.querySelector('[data-testid=widget-wave]')!.getBoundingClientRect()
        if (!moving && !open && divider && Math.abs(divider.left - wave.right - 12) > 0.01) errors.add('badge gap')
        if (mark.right > wave.left + 0.5) errors.add('mark overlaps bars')
        for (const [name, box] of [['mark', mark], ['wave', wave]] as const) {
          const over = Math.max(bounds.left - box.left, box.right - bounds.right, bounds.top - box.top, box.bottom - bounds.bottom)
          // mid-morph the surface and its contents animate on separate layers: a slow CI machine can paint one a pixel
          // ahead of the other for a frame. Settled, nothing may stick out at all
          if (over > (moving ? 1.5 : .5)) errors.add(`header clipped: ${name} by ${over.toFixed(2)}px, ${label}${moving ? ', moving' : ''}`)
        }
        if (!moving && timer && ((getComputedStyle(timer).opacity !== '0') !== open)) errors.add('timer visibility')
        if (divider && timer) {
          const badge = el.querySelector('.widget-mic-off')!.getBoundingClientRect(), clock = timer.getBoundingClientRect()
          const visibleRight = Math.min(badge.right, divider.right), visibleLeft = Math.max(badge.left, divider.left)
          if (visibleRight > visibleLeft && Number(getComputedStyle(timer).opacity) > .01 && clock.width > 0
            && Math.min(clock.right, visibleRight) > Math.max(clock.left, visibleLeft) + .5) errors.add('muted badge overlaps timer')
        }
        const preview = el.querySelector<HTMLElement>('.widget-preview')!
        const visible = getComputedStyle(preview).visibility === 'visible'
        const content = preview.getBoundingClientRect()
        if (!moving && (visible !== open || (visible && (content.left < bounds.left || content.right > bounds.right || content.bottom > bounds.bottom)))) errors.add('transcript clipped or visible in the pill')
        const brand = el.querySelector('.widget-brand')
        if (!brand || getComputedStyle(brand).opacity !== '1') errors.add('logo missing on open')
      }
      // Sample state commits as well as animation frames: an eventual width assertion misses the first bad paint.
      const observer = new MutationObserver(sample)
      observer.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-open'] })
      let frame = 0
      const tick = () => { sample(); frame = requestAnimationFrame(tick) }
      tick()
      return { stop: () => { observer.disconnect(); cancelAnimationFrame(frame); return { errors: [...errors], seen: [...seen] } } }
    })
    // First change mute in the compact pill, then collapse directly from each expanded mic state.
    await header.click()
    await expect(badge).toBeVisible()
    await header.click()
    await expect(badge).toHaveCount(0)
    await pill.hover()
    await mic.click()
    await expect(mic).toHaveAttribute('aria-pressed', 'true')
    await leaveRecorder(w)
    await expect(badge).toBeVisible()
    await pill.hover()
    await mic.click()
    await expect(mic).toHaveAttribute('aria-pressed', 'false')
    await leaveRecorder(w)
    await expect(pill).toHaveAttribute('data-open', 'false')
    const result = await watch.evaluate(watch => watch.stop())
    expect(result.seen.sort()).toEqual(['expanded', 'muted pill', 'unmuted pill'])
    expect(result.errors).toEqual([])
  } finally { await app.close() }
})

test('the pill follows its row when an item widens', async () => {
  const { app, page } = await launch()
  try {
    const w = await record(app, page), pill = w.getByTestId('widget')
    // Compact row offsets are 12px left / 13.5px right, plus the 1px pill border; keep it contained as it widens.
    const fit = () => pill.evaluate(el => {
      const row = el.querySelector('.widget-readout')!.getBoundingClientRect(), bounds = el.getBoundingClientRect()
      return { width: bounds.width, inset: bounds.right - row.right, inside: row.width > 0 && row.left >= bounds.left && row.right <= bounds.right }
    })
    await expect.poll(async () => (await fit()).inside).toBe(true)
    const before = await fit()
    expect(before.inset).toBeGreaterThan(11)
    // A wider badge grows the row by 30px (18px after its 12px gap).
    // React doesn't know this node, so put it back if a render drops it.
    const widen = () => pill.evaluate(el => {
      const row = el.querySelector('.widget-readout')!
      if (row.querySelector('[data-testid="widget-wide"]')) return
      const wide = document.createElement('span')
      wide.dataset.testid = 'widget-wide'
      wide.style.cssText = 'flex:none;width:18px;height:1px'
      row.append(wide)
    })
    await expect.poll(async () => { await widen(); return (await fit()).width }).toBe(before.width + 30)
    const after = await fit()
    await expect(pill.getByTestId('widget-time')).toHaveCSS('width', '0px')
    expect(after.inside).toBe(true)
    expect(after.inset).toBeGreaterThan(11)
    // The app's own record of the pill follows, so hover and clicks land on what is drawn.
    await expect.poll(async () => (await snap(app)).bounds?.width).toBe(before.width + 30)
    // And back: the pill never stays wider than its row either.
    await pill.evaluate(el => el.querySelector('[data-testid="widget-wide"]')!.remove())
    await expect.poll(async () => (await fit()).width).toBe(before.width)
  } finally { await app.close() }
})

test('the header and expanded card share confirmed mute, across collapse, reload and pause', async ({}, testInfo) => {
  const { app, page } = await launch(undefined, 'slow', '--force-device-scale-factor=2')
  try {
    const w = await record(app, page)
    const pill = w.getByTestId('widget')
    const header = page.getByTestId('note-mic'), card = w.getByTestId('widget-mic')
    const presented = (await fake<{ presented: number }>(app, 'main')).presented
    // Review captures of each mic state in both themes; CI keeps them with the ui-review artifact.
    const capture = async (name: string) => {
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme }); await w.emulateMedia({ colorScheme })
        const expanded = name.endsWith('card')
        const details = expanded ? ['logo', 'widget-wave', 'widget-time', 'widget-mic']
          : name === 'off-collapsed' ? ['logo', 'widget-wave', 'widget-mic-off'] : ['logo', 'widget-wave']
        if (expanded) {
          await expect(pill).toHaveCSS('width', '340px')
          await expect(pill.getByTestId('logo').locator(':scope > rect')).toHaveCSS('fill', 'rgb(255, 255, 255)')
        } else {
          await expect(pill.getByTestId('widget-time')).toHaveCSS('width', '0px')
          await expect(pill).toHaveCSS('width', name === 'off-collapsed' ? '128px' : '79px')
        }
        await expect(pill.getByTestId('widget-wave')).toHaveCSS('color', 'rgb(177, 207, 227)')
        await expect.poll(() => pill.evaluate((el, ids) => {
          const boxes = ids.map(id => el.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect())
          if (!boxes.every((box, i) => box && (i === 0 || box.left > boxes[i - 1]!.right))) return { check: 'header order', boxes }
          if (el.getAttribute('data-open') === 'true') return null
          const pill = el.getBoundingClientRect()
          const [mark, wave, mic] = boxes
          // Check the painted mark, not the 1px blank inset in its 20px SVG canvas.
          const ink = el.querySelector('[data-testid="logo"] > rect')!.getBoundingClientRect()
          const compact = { markWidth: mark!.width, leftInset: ink.left - pill.left, gap: wave!.left - mark!.right }
          if (Math.abs(compact.markWidth - 20) > .5 || Math.abs(compact.leftInset - 14) > .5 || Math.abs(compact.gap - 16.5) > .5) return { check: 'compact mark', ...compact }
          if (!mic) return Math.abs(pill.right - wave!.right - 14) <= 0.5 ? null : { check: 'right inset', inset: pill.right - wave!.right }
          const divider = el.querySelector('.widget-mic-status')?.getBoundingClientRect()
          if (!divider) return { check: 'missing mic divider' }
          const fits = Math.abs(divider.left - wave!.right - 12) <= 0.5 && Math.round(mic.left - divider.left) === 13
            && Math.abs(pill.right - mic.right - 14) <= .5
            && divider.top - pill.top === 9 && pill.bottom - divider.bottom === 9
            && mic.width === 24 && mic.height === 24
          return fits ? null : { check: 'mic geometry', divider, mic, wave, pill }
        }, details)).toBeNull()
        await page.getByTestId('note-state').locator('..').screenshot({ path: testInfo.outputPath(`mic-${name}-header-${colorScheme}.png`) })
        await captureCenteredReadout(app, pill, testInfo.outputPath(`mic-${name}-pill-${colorScheme}.png`))
      }
      await page.emulateMedia({ colorScheme: null }); await w.emulateMedia({ colorScheme: null })
    }
    await expect(card).toBeHidden()
    await expect(w.getByTestId('widget-mic-off')).toHaveCount(0)
    await capture('on-collapsed')
    await pill.hover()
    await expect(card).toHaveAccessibleName('Mute my mic')
    await capture('on-card')
    await card.click()
    await expect(header).toHaveAttribute('aria-busy', 'true')
    await expect(card).toBeDisabled()
    await expect(header).toHaveAccessibleName('Unmute my mic')
    await expect(card).toHaveAttribute('aria-pressed', 'true')
    await expect(w.getByTestId('widget-mic-off').locator('..')).toHaveCSS('width', '0px')
    await capture('off-card')
    await leaveRecorder(w)
    await expect(pill).toHaveAttribute('data-open', 'false')
    await expect(w.getByTestId('widget-mic-off')).toBeVisible()
    await capture('off-collapsed')
    expect((await fake<{ presented: number }>(app, 'main')).presented).toBe(presented)
    await page.reload()
    await expect(header).toHaveAttribute('aria-pressed', 'true')
    await page.getByTestId('note-pause').click()
    await expect(header).toBeDisabled()
    await expect(page.getByText('Mic will stay off on resume')).toBeVisible()
    await expect.poll(async () => (await snap(app)).visible).toBe(false)
    await page.screenshot({ path: testInfo.outputPath('mic-paused-note.png') })
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await page.screenshot({ path: testInfo.outputPath(`mic-paused-note-${colorScheme}.png`) })
    }
    await page.getByTestId('note-pause').click()
    // resuming takes a moment, and the mic button ignores keys until it has
    await expect(header).toBeEnabled()
    await header.press('Space')
    await expect(page.getByText('Unmuting mic…')).toBeVisible()
    await expect(header).toHaveAttribute('aria-pressed', 'false')
    await expect(w.getByTestId('widget-mic-off')).toHaveCount(0)
    await pill.hover()
    await expect(card).toHaveAccessibleName('Mute my mic')
    await page.getByTestId('note-stop').click()
  } finally { await app.close() }
})

test('one card click changes the mic icon once in each window, after confirmation', async ({}, testInfo) => {
  const { app, page } = await launch(undefined, 'slow')
  try {
    const w = await record(app, page)
    const pill = w.getByTestId('widget'), card = w.getByTestId('widget-mic')
    await pill.hover()
    await card.click({ trial: true })
    const header = page.getByTestId('note-mic')
    const preview = w.getByTestId('widget-preview-text')
    const top = await preview.evaluate(el => el.getBoundingClientRect().top)
    const watches = await Promise.all([card, header].map(button => button.evaluateHandle(el => {
      const states: string[] = [], icons: string[] = [], statusDelays: number[] = []
      const feedback = el.closest('.widget-pill')?.querySelector('.widget-preview > [role="status"]')
      let pendingAt: number | undefined
      const take = () => {
        const state = el.getAttribute('aria-pressed')!
        const icon = el.querySelector('svg')!.innerHTML
        if (states.at(-1) !== state) states.push(state)
        if (icons.at(-1) !== icon) icons.push(icon)
        if (el.getAttribute('aria-busy') === 'true') pendingAt ??= performance.now()
        else pendingAt = undefined
      }
      take()
      new MutationObserver(take).observe(el, { attributes: true, childList: true, subtree: true })
      if (feedback) new MutationObserver(() => {
        if (pendingAt !== undefined && feedback.classList.contains('mic-pending-status')) statusDelays.push(performance.now() - pendingAt)
      }).observe(feedback, { attributes: true, attributeFilter: ['class'] })
      return { states, icons, statusDelays }
    })))
    for (const [action, previous, next] of [['Muting', 'false', 'true'], ['Unmuting', 'true', 'false']] as const) {
      await card.click()
      await expect(card).toBeDisabled()
      await expect(card).toHaveAttribute('aria-pressed', previous)
      // A second click in either window while the helper is busy cannot issue the opposite command.
      for (const button of [card, header]) await button.evaluate(el => (el as HTMLButtonElement).click())
      const status = w.getByText(`${action} mic…`, { exact: true })
      await expect(status).toBeVisible()
      expect(await preview.evaluate(el => el.getBoundingClientRect().top)).toBeCloseTo(top, 0)
      await pill.screenshot({ path: testInfo.outputPath(`mic-${action.toLowerCase()}-pending-card.png`) })
      await expect(card).toHaveAttribute('aria-pressed', next)
      await expect(header).toHaveAttribute('aria-pressed', next)
      await expect(status).toBeHidden()
    }
    for (const watch of watches) {
      const { states, icons } = await watch.jsonValue()
      expect(states).toEqual(['false', 'true', 'false'])
      expect(icons).toHaveLength(3)
      expect(icons[0]).toEqual(icons[2])
      expect(icons[1]).not.toEqual(icons[0])
    }
    const { statusDelays } = await watches[0].jsonValue()
    expect(statusDelays).toHaveLength(2)
    for (const delay of statusDelays) expect(delay).toBeGreaterThanOrEqual(650)
  } finally { await app.close() }
})

test('a failed unmute keeps the mic off and the separate call audio warning visible', async () => {
  const { app, page } = await launch(undefined, 'stay-off')
  try {
    const w = await record(app, page)
    await page.getByTestId('note-mic').click()
    await fake(app, 'warn', 'no-system-audio')
    const card = w.getByRole('button', { name: 'Unmute my mic', exact: true })
    await card.click()
    await expect(w.getByText('Mic is still off.', { exact: true })).toBeVisible()
    await expect(card).toBeEnabled()
    await expect(page.getByTestId('note-mic')).toHaveAttribute('aria-pressed', 'true')
    await expect(w.getByTestId('widget-note')).toHaveText('Mic off. Escriba Medical can’t hear call audio.')
    await expect(w.getByTestId('logo')).toBeVisible()
  } finally { await app.close() }
})

test('a lost mute reply closes the recording and explains the failure in the note', async () => {
  const { app, page } = await launch(undefined, 'missing')
  try {
    await record(app, page)
    await page.getByRole('button', { name: 'Mute my mic', exact: true }).click()
    await expect(page.getByTestId('note-mic')).toHaveAttribute('aria-busy', 'true')
    await expect(page.getByTestId('note-mic')).toHaveAttribute('aria-pressed', 'false')
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', /^(stopped|done)$/, { timeout: 15000 })
    await expect(page.getByText('Mic mute couldn’t be confirmed.', { exact: true })).toBeVisible()
  } finally { await app.close() }
})

test('Stop closes the floating recorder and prepares a completion notification', async () => {
  const { app, page } = await launch()
  try {
    const w = await record(app, page)
    await fake(app, 'warn', 'no-system-audio')
    const preview = await windowOf(app, '#widget')
    await expect(preview.getByTestId('widget-note')).toBeVisible()
    const before = await fake<{ presented: number }>(app, 'main')
    await page.getByTestId('note-stop').click()
    expect((await fake<{ presented: number }>(app, 'main')).presented).toBe(before.presented)
    await expect.poll(() => w.isClosed()).toBe(true)
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', /^(stopped|done)$/)
    expect((await snap(app)).visible).toBe(false)
    expect((await snap(app)).bounds).toBeNull()
    expect((await snap(app)).notice?.title).toBe('Meeting captured')
  } finally { await app.close() }
})

test('Pause hides the recorder and preview; Resume in the meeting restores its placed position', async () => {
  const { app, page } = await launch()
  try {
    const w = await record(app, page)
    const bounds = (await snap(app)).bounds!
    const box = (await w.getByTestId('widget').boundingBox())!
    await w.mouse.move(box.x + 50, box.y + 20)
    const preview = await windowOf(app, '#widget')
    await expect(w.getByTestId('widget')).toHaveAttribute('data-open', 'true')
    await expect(preview.getByTestId('widget-preview')).toBeVisible()
    await page.getByTestId('note-pause').click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-paused', 'true')
    await expect(w.getByTestId('widget')).toHaveCount(0)
    await expect(preview.getByTestId('widget')).toHaveCount(0)
    await expect(w.getByTestId('logo')).toHaveCount(0)
    expect((await snap(app)).visible).toBe(false)
    expect((await snap(app)).notice).toBeNull()
    await page.getByTestId('note-pause').click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-paused', 'false')
    await expect(w.getByTestId('widget-wave')).toBeVisible()
    expect((await snap(app)).visible).toBe(true)
    expect((await snap(app)).bounds).toEqual(bounds)
    await page.getByTestId('note-pause').click()
    await expect(w.getByTestId('widget')).toHaveCount(0)
    await page.getByTestId('note-stop').click()
    await expect.poll(() => w.isClosed()).toBe(true)
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', /^(stopped|done)$/)
  } finally { await app.close() }
})

test('a failed Resume stays paused and hidden until a successful retry in the meeting', async () => {
  const { app, page } = await launch()
  try {
    const w = await record(app, page)
    await page.getByTestId('note-pause').click()
    await app.evaluate(({ ipcMain }) => {
      type Invoke = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown
      const original = (ipcMain as unknown as { _invokeHandlers: Map<string, Invoke> })._invokeHandlers.get('meetings:set-paused')!
      ipcMain.removeHandler('meetings:set-paused')
      let fails = true
      ipcMain.handle('meetings:set-paused', (event, ...args) => {
        if (fails) { fails = false; return false }
        return original(event, ...args)
      })
    })
    const bounds = (await snap(app)).bounds!
    await page.getByTestId('note-pause').click()
    const failure = page.getByTestId('app-toast').filter({ hasText: "Couldn't resume the recording." })
    await expect(failure).toBeVisible()
    await expect(failure).toContainText('Try again.')
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-paused', 'true')
    await expect(w.getByTestId('widget')).toHaveCount(0)
    expect((await snap(app)).visible).toBe(false)
    expect((await snap(app)).bounds).toEqual(bounds)
    await page.getByTestId('note-pause').click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-paused', 'false')
    await expect(w.getByTestId('widget-wave')).toBeVisible()
    expect((await snap(app)).visible).toBe(true)
    await page.getByTestId('note-stop').click()
  } finally { await app.close() }
})

test('clicking the widget opens the note', async () => {
  const { app, page } = await launch()
  try {
    const w = await record(app, page)
    const meeting = (await fake<{ route: string }>(app, 'main')).route
    await fake(app, 'go', '')
    await expect(page.getByTestId('home')).toBeVisible()
    const before = await fake<{ presented: number }>(app, 'main')
    await w.getByTestId('widget-wave').click()
    await expect(page.getByTestId('note-title')).toBeVisible()
    // the main window is brought to the front on the note (hidden in test runs, so the request is what is checked)
    expect(await fake<{ presented: number; route: string }>(app, 'main')).toMatchObject({ presented: before.presented + 1, route: meeting })
    expect((await snap(app)).visible).toBe(false)
  } finally { await app.close() }
})

test('closing the foreground window reveals the recorder and its click reopens that meeting', async () => {
  const { app, page } = await launch()
  try {
    const w = await record(app, page)
    const meeting = (await fake<{ route: string }>(app, 'main')).route
    await app.evaluate(({ BrowserWindow }) => {
      const main = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes('#'))!
      main.isFocused = () => true
      main.isVisible = () => true
      main.emit('focus')
    })
    expect((await snap(app)).visible).toBe(false)
    await app.evaluate(({ BrowserWindow }) => {
      const main = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes('#'))!
      // This fixture owns visibility; close now hides the same window instead of destroying it.
      main.isVisible = () => false
      main.close(); main.emit('hide')
    })
    await expect.poll(async () => (await snap(app)).visible).toBe(true)
    await w.getByTestId('widget-wave').click()
    await expect.poll(async () => (await fake<{ route: string }>(app, 'main')).route).toBe(meeting)
    expect((await snap(app)).visible).toBe(false)
    await expect.poll(() => app.windows().some((p) => !p.url().includes('#') && !p.isClosed())).toBe(true)
    expect(page.isClosed()).toBe(false)
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
  } finally { await app.close() }
})

test('the recorder hides when the main window is foregrounded and returns when it is backgrounded', async () => {
  const { app, page } = await launch()
  try {
    await record(app, page)
    expect((await snap(app)).visible).toBe(true)
    // Hidden test windows never receive macOS focus. Exercise the same native focus/blur events directly.
    const foreground = (value: boolean) => app.evaluate(({ BrowserWindow }, value) => {
      const main = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes('#'))!
      main.isFocused = () => value
      main.isVisible = () => true
      main.emit(value ? 'focus' : 'blur')
    }, value)
    await foreground(true)
    expect((await snap(app)).visible).toBe(false)
    // Renames/hints and first sizing must not re-show it over the foreground app.
    await fake(app, 'warn', 'no-system-audio')
    expect((await snap(app)).visible).toBe(false)
    await foreground(false)
    expect((await snap(app)).visible).toBe(true)
    await page.getByTestId('note-stop').click()
    await foreground(true)
    expect((await snap(app)).visible).toBe(false)
  } finally { await app.close() }
})

test('live transcription pausing opens the recorder to say so, then lets it close again (#217)', async () => {
  const { app, page } = await launch()
  try {
    const w = await record(app, page)
    await expect(w.getByTestId('widget')).toHaveAttribute('data-open', 'false')
    await fake(app, 'warn', 'live-paused')
    await expect(w.getByTestId('widget')).toHaveAttribute('data-open', 'true')
    await expect(w.getByTestId('widget-note')).toContainText('Live transcription paused')
    // held open it covered other windows for the rest of a long meeting: after 8 s it is the small pill again
    await expect(w.getByTestId('widget')).toHaveAttribute('data-open', 'false', { timeout: 15_000 })
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
  } finally { await app.close() }
})

test('a helper that dies is restarted with a hiccup note; a crash loop (a third crash within two minutes) stops the meeting and keeps the notes', async () => {
  const { app, page } = await launch()
  try {
    const w = await record(app, page)
    await fake(app, 'crashCapture')
    const preview = await windowOf(app, '#widget')
    await expect(preview.getByTestId('widget-note')).toHaveText('Recording resumed after an interruption.')
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    // The warning leaves after 4 s; the hidden conversation stays mounted for the next hover.
    await expect(preview.getByTestId('widget-note')).toHaveCount(0, { timeout: 8000 })
    expect(preview.isClosed()).toBe(false)
    // levels flow again from the new helper
    await expect.poll(async () => Number(await w.getByTestId('widget-wave').getAttribute('data-level')), { timeout: 15_000 }).toBeGreaterThan(0.05)
    // a second crash is restarted too (a long meeting can see a few unrelated ones); a third this soon is a loop
    await fake(app, 'crashCapture')
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    await fake(app, 'crashCapture')
    await expect.poll(() => w.isClosed()).toBe(true)
    expect((await snap(app)).visible).toBe(false)
    expect((await snap(app)).notice?.title).toBe('Recording stopped. Your notes are safe.')
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', /^(stopped|done)$/)
  } finally { await app.close() }
})

test('hints retain both unavailable recording inputs', async () => {
  const { app, page } = await launch()
  try {
    const w = await record(app, page)
    const before = (await snap(app)).bounds!
    await fake(app, 'warn', 'no-system-audio')
    const preview = await windowOf(app, '#widget')
    await expect(preview.getByTestId('widget-note')).toHaveText("Escriba Medical can't hear the call audio. Allow it in System Settings.")
    await fake(app, 'warn', 'no-mic')
    await expect(preview.getByTestId('widget-note')).toContainText("Escriba Medical can't hear your microphone or the call.")
    // Warnings expand the recorder without changing its saved pill bounds.
    expect((await snap(app)).bounds).toEqual(before)
    await w.mouse.move(0, 0)
    await w.waitForTimeout(220)
    await expect(preview.getByTestId('widget-note')).toBeVisible()
    await page.getByTestId('note-pause').click()
    await expect(w.getByTestId('widget')).toHaveCount(0)
    await expect(preview.getByTestId('widget')).toHaveCount(0)
    expect((await snap(app)).visible).toBe(false)
    expect((await snap(app)).bounds).toEqual(before)
    await expect(page.getByTestId('rec-hint')).toContainText("Escriba Medical can't hear your microphone or the call.")
  } finally { await app.close() }
})

test('reduced motion keeps five visible bars without travel', async () => {
  const { app, page } = await launch()
  try {
    const w = await record(app, page)
    const drawn = async (id: string) => (await meterHeights(w.getByTestId(id))).filter(h => h > 0).length === 5
    // the setting changing while the widget is up is picked up
    await w.emulateMedia({ reducedMotion: 'reduce' })
    await expect.poll(() => drawn('widget-wave')).toBe(true)
    // and so is the page opening with it already on
    await w.reload()
    await expect(w.getByTestId('logo')).toBeVisible()
    await expect(w.getByTestId('widget-time')).toHaveCSS('width', '0px')
    await expect.poll(() => drawn('widget-wave')).toBe(true)
  } finally { await app.close() }
})

test('the card and the widget speak the interface language, like the main window', async () => {
  // Hebrew reads right to left, so the page's direction shows the language took even before its table exists
  const { app, page } = await launch({ language: 'he' })
  try {
    await expect(page.locator('html')).toHaveAttribute('lang', 'he')
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
    await fake(app, 'signals', { micApps: [zoom], events: [] })
    const card = await windowOf(app, '#prompt')
    await expect(card.locator('html')).toHaveAttribute('lang', 'he')
    await expect(card.locator('html')).toHaveAttribute('dir', 'rtl')
    await card.getByTestId('prompt-take-notes').click()
    const w = await windowOf(app, '#widget')
    await expect(w.locator('html')).toHaveAttribute('lang', 'he')
    await expect(w.locator('html')).toHaveAttribute('dir', 'rtl')
  } finally { await app.close() }
})


test('keyboard Enter and Space open the meeting from the widget', async () => {
  const { app, page } = await launch()
  try {
    const w = await record(app, page)
    for (const key of ['Enter', 'Space']) {
      const before = await fake<{ presented: number }>(app, 'main')
      await w.getByTestId('widget').press(key)
      await expect.poll(async () => (await fake<{ presented: number }>(app, 'main')).presented).toBe(before.presented + 1)
    }
  } finally { await app.close() }
})

test('hover stays stationary and pointer-down movement drags immediately without opening the note', async () => {
  const { app, page } = await launch()
  try {
    const w = await record(app, page)
    const widget = w.getByTestId('widget')
    // Compact SVG inset: 12px + 1px border = 13px (painted mark: 14px).
    // Trailing bars: 13.5px + 1px border = 14.5px, rounded to 15px here.
    await expect.poll(() => widget.evaluate(el => { const r = el.getBoundingClientRect(), a = el.querySelector('[data-testid=logo]')!.getBoundingClientRect(), z = el.querySelector('[data-testid=widget-wave]')!.getBoundingClientRect(); return [Math.round(a.left - r.left), Math.round(r.right - z.right)] })).toEqual([13, 15])
    const before = (await snap(app)).bounds!
    const box = (await w.getByTestId('widget').boundingBox())!
    const presented = (await fake<{ presented: number }>(app, 'main')).presented
    await w.mouse.move(box.x + 50, box.y + 20)
    const preview = await windowOf(app, '#widget')
    await expect(w.getByTestId('widget')).toHaveAttribute('data-open', 'true')
    await expect(preview.getByTestId('widget-preview')).toBeVisible()
    expect((await snap(app)).bounds).toEqual(before)
    await expect(preview.getByTestId('widget-preview-text')).not.toHaveText('Listening for speech…', { timeout: 30_000 })
    // Hover movement alone is never a drag.
    await w.mouse.move(box.x + 20, box.y + 35)
    expect((await snap(app)).bounds).toEqual(before)
    expect((await fake<{ presented: number }>(app, 'main')).presented).toBe(presented)
    // In the expanded card the former pill position overlaps the microphone button.
    // Drag from the logo, which remains part of the movable surface.
    await expect(widget).toHaveCSS('width', '340px')
    const logo = (await w.getByTestId('logo').boundingBox())!
    const x = logo.x + logo.width / 2, y = logo.y + logo.height / 2
    await w.mouse.move(x, y)
    await w.mouse.down()
    await w.mouse.move(x - 30, y + 15)
    await w.mouse.up()
    await expect.poll(async () => (await snap(app)).bounds!.x).toBe(before.x - 30)
    expect((await snap(app)).bounds!.y).toBe(before.y + 15)
    expect((await fake<{ presented: number }>(app, 'main')).presented).toBe(presented)
  } finally { await app.close() }
})

test('pointer movement below the drag threshold still opens the note without moving the recorder', async () => {
  const { app, page } = await launch()
  try {
    const w = await record(app, page)
    const before = (await snap(app)).bounds!
    const box = (await w.getByTestId('widget').boundingBox())!
    const presented = (await fake<{ presented: number }>(app, 'main')).presented
    await w.mouse.move(box.x + 50, box.y + 20)
    await w.mouse.down()
    await w.mouse.move(box.x + 52, box.y + 22)
    await w.mouse.up()
    expect((await snap(app)).bounds).toEqual(before)
    await expect.poll(async () => (await fake<{ presented: number }>(app, 'main')).presented).toBe(presented + 1)
  } finally { await app.close() }
})

test('holding the pill does not open the note and a held press can still drag', async () => {
  const { app, page } = await launch()
  try {
    const w = await record(app, page)
    const before = (await snap(app)).bounds!
    const box = (await w.getByTestId('widget').boundingBox())!
    const presented = (await fake<{ presented: number }>(app, 'main')).presented
    await w.mouse.move(box.x + 50, box.y + 20)
    await w.mouse.down()
    await w.waitForTimeout(600)
    expect((await fake<{ presented: number }>(app, 'main')).presented).toBe(presented)
    await w.mouse.up()
    expect((await fake<{ presented: number }>(app, 'main')).presented).toBe(presented)
    expect((await snap(app)).bounds).toEqual(before)
    await w.mouse.down()
    await w.waitForTimeout(600)
    await w.mouse.move(box.x + 20, box.y + 30)
    await w.mouse.up()
    await expect.poll(async () => (await snap(app)).bounds!.x).toBe(before.x - 30)
    expect((await fake<{ presented: number }>(app, 'main')).presented).toBe(presented)
  } finally { await app.close() }
})

test('hover transcript shows a readable conversation and keeps your place when new speech arrives', async ({}, testInfo) => {
  const { app, page } = await launch()
  try {
    const w = await record(app, page)
    await w.getByTestId('widget').hover()
    await expect(w.getByTestId('widget')).toHaveAttribute('data-open', 'true')
    const preview = await windowOf(app, '#widget')
    await expect(w.getByTestId('widget')).toHaveCSS('width', '340px')
    await expect(preview.getByTestId('widget-preview-loading')).toHaveCount(0)
    const id = await page.getByTestId('note').getAttribute('data-meeting-id') || await page.evaluate(() => window.yogurt.widget.state().then(v => v!.meetingId))
    const send = async (start: number, count: number) => app.evaluate(({ BrowserWindow }, { id, start, count }) => {
      const target = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('#widget'))!
      for (let i = start; i < start + count; i++) target.webContents.send('transcript:segment', {
        meetingId: id, track: i % 2 ? 'me' : 'them', startMs: 100000 + i * 3000, endMs: 102000 + i * 3000,
        speaker: i % 2 ? 'me' : 'Alex', text: `Conversation line ${i + 1}. We should keep the next step clear.`,
      })
    }, { id, start, count })
    await send(0, 24)
    const log = preview.getByTestId('widget-preview-text')
    await expect(preview.getByTestId('widget-preview-bubble')).toHaveCount(24)
    await expect(w.getByTestId('widget')).toHaveCSS('height', '390px')
    if (process.env.YOGURT_UI_REVIEW !== 'before') {
      await expect(log).toHaveCSS('overflow-y', 'scroll')
      const scrollbar = () => log.evaluate(el => ({ width: getComputedStyle(el, '::-webkit-scrollbar').width, color: getComputedStyle(el, '::-webkit-scrollbar-thumb').backgroundColor, gutter: el.getBoundingClientRect().width - el.clientWidth }))
      const resting = await scrollbar()
      expect(resting).toMatchObject({ width: '4px', color: 'rgba(255, 255, 255, 0.314)' })
      expect(resting.gutter).toBe(4)
      const spacing = await log.evaluate(el => {
        const card = el.closest('.widget-preview')!
        const bubble = el.querySelector('.widget-preview-bubble')!
        return {
          edge: card.getBoundingClientRect().right - el.getBoundingClientRect().right,
          bubbleGap: el.getBoundingClientRect().right - bubble.getBoundingClientRect().right,
          overflow: el.scrollWidth - el.clientWidth,
        }
      })
      expect(spacing.edge).toBe(4) // the body has a 4px inset
      expect(spacing.bubbleGap).toBeLessThanOrEqual(8) // 4px scrollbar and 4px breathing room
      expect(spacing.overflow).toBe(0)
      await log.hover()
      expect(await scrollbar()).toEqual(resting)
    }
    await expect(log).toContainText('Alex')
    await expect.poll(() => log.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(2)
    await log.evaluate(el => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')) })
    await send(24, 1)
    expect(await log.evaluate(el => el.scrollTop)).toBe(0)
    await expect(preview.getByTestId('widget-preview-latest')).toBeVisible()
    for (const colorScheme of ['light', 'dark'] as const) {
      await preview.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
      await preview.getByTestId('widget-time').hover()
      await preview.screenshot({ path: testInfo.outputPath(`preview-${colorScheme}-before-latest.png`) })
    }
    const mainState = () => app.evaluate(({ BrowserWindow }) => {
      const main = BrowserWindow.getAllWindows().find(w => !w.webContents.getURL().includes('#'))!
      return { bounds: main.getBounds(), visible: main.isVisible(), focused: main.isFocused(), minimized: main.isMinimized() }
    })
    const mainBefore = await mainState()
    const presentedBefore = (await fake<{ presented: number }>(app, 'main')).presented
    await preview.getByTestId('widget-preview-latest').click()
    await expect.poll(() => log.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(2)
    expect(await mainState()).toEqual(mainBefore)
    expect((await fake<{ presented: number }>(app, 'main')).presented).toBe(presentedBefore)
    await expect(preview.getByTestId('widget-preview-latest')).toHaveCount(0)
    for (const colorScheme of ['light', 'dark'] as const) {
      await preview.emulateMedia({ colorScheme })
      await preview.screenshot({ path: testInfo.outputPath(`preview-${colorScheme}-latest.png`) })
    }
    const before = (await fake<{ presented: number }>(app, 'main')).presented
    if (process.env.YOGURT_UI_REVIEW !== 'before') {
      await expect(preview.getByTestId('widget-preview-open')).toHaveCount(0)
      await expect(preview.locator('.widget-preview-header')).toHaveCount(0)
    }
    await w.getByTestId('widget-wave').click()
    await expect.poll(async () => (await fake<{ presented: number }>(app, 'main')).presented).toBe(before + 1)
  } finally { await app.close() }
})

test('hover groups speaker runs and keeps live words stable through updates and a final line', async ({}, testInfo) => {
  const { app, page } = await launch()
  try {
    const w = await record(app, page)
    await w.getByTestId('widget').hover()
    await expect(w.getByTestId('widget')).toHaveAttribute('data-open', 'true')
    const preview = await windowOf(app, '#widget')
    await expect(preview.getByTestId('widget-preview')).toBeVisible()
    await expect(preview.getByTestId('widget-preview-loading')).toHaveCount(0)
    const id = await page.evaluate(() => window.yogurt.widget.state().then(v => v!.meetingId))
    const send = (channel: string, value: object) => app.evaluate(({ BrowserWindow }, { channel, value, id }) => {
      BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('#widget'))!.webContents.send(channel, { meetingId: id, ...value })
    }, { channel, value, id })
    await send('transcript:segment', { track: 'them', speaker: 'Alex', startMs: 100000, endMs: 102000, text: 'The launch checklist is ready.' })
    await send('transcript:segment', { track: 'them', speaker: 'Alex', startMs: 102200, endMs: 104000, text: 'We can share it after this call.' })
    await send('transcript:segment', { track: 'them', speaker: 'Alex', startMs: 106000, endMs: 108000, text: 'There is one thing left to confirm.' })
    const alex = preview.locator('.widget-preview-turn').filter({ hasText: 'The launch checklist is ready.' })
    await expect(alex.locator('.widget-preview-speaker')).toHaveText('Alex')
    await expect(alex.getByTestId('widget-preview-bubble')).toHaveCount(2)
    const partial = (extra: boolean) => ({ track: 'them', startMs: 108100, text: extra ? 'Which date works best?' : 'Which date works', words: [
      { text: 'Which', startMs: 108100, endMs: 108300 }, { text: 'date', startMs: 108300, endMs: 108500 },
      { text: 'works', startMs: 108500, endMs: 108700 }, ...(extra ? [{ text: 'best?', startMs: 108700, endMs: 108900 }] : []),
    ] })
    await send('transcript:partial', partial(false))
    const live = alex.getByTestId('transcript-partial')
    await expect(live).toContainText('Which date works')
    await live.locator('.live-word').first().evaluate(el => { el.setAttribute('data-kept', 'yes') })
    await send('transcript:partial', partial(true))
    await expect(live).toContainText('Which date works best?')
    await expect(live.locator('.live-word').first()).toHaveAttribute('data-kept', 'yes')
    await send('transcript:segment', { track: 'them', speaker: 'Alex', startMs: 108100, endMs: 108900, text: 'Which date works best?' })
    await expect(alex.getByTestId('transcript-partial')).toHaveCount(0)
    await expect(alex.getByTestId('widget-preview-bubble')).toHaveCount(2)
    expect((await alex.innerText()).match(/Which date works best\?/g)).toHaveLength(1)
    await preview.screenshot({ path: testInfo.outputPath('speaker-run.png') })
    for (let i = 0; i < 12; i++) await send('transcript:segment', {
      track: i % 2 ? 'me' : 'them', speaker: i % 2 ? 'me' : 'Jamie', startMs: 120000 + i * 4000, endMs: 123000 + i * 4000,
      text: i % 2 ? 'I can send the draft this afternoon, then we can review it together.' : 'That works. Let us keep the scope clear and check in tomorrow.',
    })
    await expect(w.getByTestId('widget')).toHaveCSS('height', '390px')
    const log = preview.getByTestId('widget-preview-text')
    await expect.poll(() => log.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(2)
    await preview.screenshot({ path: testInfo.outputPath('conversation-tall.png') })
    await log.evaluate(el => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')) })
    await w.mouse.move(0, 0)
    await preview.waitForTimeout(220)
    await w.getByTestId('widget-wave').hover()
    expect(preview.isClosed()).toBe(false)
    expect(await log.evaluate(el => el.scrollTop)).toBe(0)
    await preview.getByTestId('widget-preview-latest').click()
    await log.dispatchEvent('wheel', { deltaY: -100 })
    await log.evaluate(el => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')) })
    await preview.waitForTimeout(300)
    expect(await log.evaluate(el => el.scrollTop)).toBe(0)
  } finally { await app.close() }
})
