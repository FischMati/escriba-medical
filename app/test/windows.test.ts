import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Mocks only: content protection is never switched on for a real window here
const made = vi.hoisted(() => [] as { hidden: boolean; destroyed: boolean; protectionCalls: number }[])
vi.mock('electron', () => ({
  BrowserWindow: class {
    static getAllWindows() { return made }
    hidden = false; destroyed = false; protectionCalls = 0
    constructor() { made.push(this) }
    setContentProtection(on: boolean) { this.protectionCalls++; this.hidden = on }
    isDestroyed() { return this.destroyed }
  },
}))
import { createShareGuard, hiddenWhenSharing, hideWhenSharing, newWindow } from '../src/main/windows'

let platform = 'darwin'
vi.stubGlobal('process', new Proxy(process, { get: (obj, key) => key === 'platform' ? platform : Reflect.get(obj, key) }))
afterEach(() => { hideWhenSharing(false); made.length = 0; platform = 'darwin' })

const src = join(__dirname, '../src')
const files = (dir: string): string[] => readdirSync(dir).flatMap(name => {
  const path = join(dir, name)
  return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : []
})

it('makes every Yogurt window through newWindow, so a window added later is hidden from sharing too', () => {
  const makers = files(src).filter(f => /new\s+(?:\w+\.)?(?:BrowserWindow|BaseWindow)\b/.test(readFileSync(f, 'utf8')))
  expect(makers.map(f => relative(src, f).replaceAll('\\', '/')).sort()).toEqual(['main/windows.ts'])
})

it.each(['darwin', 'win32'])('hides current and later windows without a restart on %s', os => {
  platform = os
  const before = newWindow({}) as unknown as { hidden: boolean }
  expect(before.hidden).toBe(false)
  hideWhenSharing(true)
  expect(hiddenWhenSharing()).toBe(true)
  expect(before.hidden).toBe(true)
  const later = newWindow({}) as unknown as { hidden: boolean; destroyed: boolean }
  expect(later.hidden).toBe(true)
  // a closed window is left alone
  later.destroyed = true
  hideWhenSharing(false)
  expect(hiddenWhenSharing()).toBe(false)
  expect(made.map(w => w.hidden)).toEqual([false, true])
})

it('stays off on Linux, which cannot hide a window from capture', () => {
  platform = 'linux'
  hideWhenSharing(true)
  expect(hiddenWhenSharing()).toBe(false)
  expect((newWindow({}) as unknown as { hidden: boolean }).hidden).toBe(false)
  expect(made.every(w => w.protectionCalls === 0)).toBe(true)
})

describe('hide when sharing during calls and recordings only', () => {
  const setup = () => {
    let now = 0
    const icon: boolean[] = []
    const guard = createShareGuard({ now: () => now, graceMs: 4_000, changed: on => icon.push(on) })
    const win = newWindow({}) as unknown as { hidden: boolean }
    return { guard, win, icon, at: (ms: number) => { now = ms } }
  }

  it('protects every window and moves the icon once a call app is on the mic, and lets go only after the grace', () => {
    const { guard, win, icon, at } = setup()
    guard.setting(true)
    // the setting alone: screenshots outside calls show Yogurt
    expect(win.hidden).toBe(false)
    expect(icon).toEqual([])
    guard.call(true)
    expect(win.hidden).toBe(true)
    expect((newWindow({}) as unknown as { hidden: boolean }).hidden).toBe(true)
    expect(icon).toEqual([true])
    // the call goes on, then a mute or headset change lets go of the mic for a moment: no flicker
    at(3_000); guard.call(true)
    at(5_000); guard.call(false)
    at(6_999); guard.call(false)
    expect(win.hidden).toBe(true)
    at(7_000); guard.call(false)
    expect(win.hidden).toBe(false)
    expect(made.every(w => !w.hidden)).toBe(true)
    // one move out and one back for the whole call
    expect(icon).toEqual([true, false])
  })

  it('a recording alone protects at once and its stop lets go at once, unless a call is still on the mic', () => {
    const { guard, win, icon, at } = setup()
    guard.setting(true)
    guard.recording(true)
    expect(win.hidden).toBe(true)
    guard.recording(false)
    expect(win.hidden).toBe(false)
    guard.recording(true); guard.call(true)
    at(1_000); guard.recording(false)
    expect(win.hidden).toBe(true)
    at(5_000); guard.call(false)
    expect(win.hidden).toBe(false)
    expect(icon).toEqual([true, false, true, false])
  })

  it('never protects with the setting off, and turning it off mid-call lets go at once', () => {
    const { guard, win, icon } = setup()
    guard.call(true); guard.recording(true)
    expect(win.hidden).toBe(false)
    expect(guard.wanted()).toBe(false)
    guard.setting(true)
    expect(win.hidden).toBe(true)
    guard.setting(false)
    expect(win.hidden).toBe(false)
    expect(icon).toEqual([true, false])
  })

  it('never on Linux, icon included', () => {
    platform = 'linux'
    const { guard, icon } = setup()
    guard.setting(true); guard.call(true); guard.recording(true)
    expect(guard.wanted()).toBe(false)
    expect(hiddenWhenSharing()).toBe(false)
    expect(icon).toEqual([])
  })
})
