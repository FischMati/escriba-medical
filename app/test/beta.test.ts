import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BETA_FEATURES } from '../src/shared/beta'
import { isAppRoute, settingsSections } from '../src/shared/routes'
import { beginReminderOnboarding, loadSettings, tellsSpeakersApart } from '../src/main/settings'

describe('Settings → Beta', () => {
  it('is hidden while there is nothing to try, and comes back as soon as a feature is added', () => {
    expect(BETA_FEATURES).toEqual([])
    expect(settingsSections).not.toContain('beta')
    expect(isAppRoute('/settings/beta')).toBe(false)
    const routes = readFileSync(join(__dirname, '../src/shared/routes.ts'), 'utf8')
    expect(routes).toContain("id !== 'beta' || BETA_FEATURES.length > 0")
  })
})

describe('Tell speakers apart, in Settings → Recording & notes', () => {
  const profile = () => mkdtempSync(join(tmpdir(), 'yogurt-speakers-'))
  it('is on for a new install', () => {
    const file = join(profile(), 'settings.json')
    beginReminderOnboarding(file)
    expect(tellsSpeakersApart(loadSettings(file))).toBe(true)
  })
  it('stays as it was for people who already use Yogurt: off unless they turned it on', () => {
    const dir = profile(), file = join(dir, 'settings.json')
    writeFileSync(file, JSON.stringify({ theme: 'dark' }))
    beginReminderOnboarding(file)
    expect(tellsSpeakersApart(loadSettings(file))).toBe(false)
    // notes but no settings file yet: still not new
    const dir2 = profile(), file2 = join(dir2, 'settings.json')
    writeFileSync(join(dir2, 'yogurt.db'), '')
    beginReminderOnboarding(file2)
    expect(tellsSpeakersApart(loadSettings(file2))).toBe(false)
    expect(tellsSpeakersApart({ tellSpeakersApart: true })).toBe(true)
  })
  it('has a switch in Recording & notes, saved through its own handler', () => {
    const page = readFileSync(join(__dirname, '../src/renderer/src/screens/Settings.tsx'), 'utf8')
    const recording = page.slice(page.indexOf("page('recording'"), page.indexOf("page('dictation'"))
    expect(recording).toContain('data-testid="settings-speakers-apart-toggle"')
    const prefs = readFileSync(join(__dirname, '../src/main/preferences.ts'), 'utf8')
    expect(prefs).toMatch(/ipcMain\.handle\('settings:speakers-apart'[^\n]*\n\s*if \(typeof on !== 'boolean'\) return/)
  })
})
