import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BETA_FEATURES, betaOn, isBetaKey } from '../src/shared/beta'
import { isAppRoute, settingsRoute, settingsSections } from '../src/shared/routes'
import { sectionFor, sections, visibleSections } from '../src/renderer/src/settingsSections'
import { tellsSpeakersApart } from '../src/main/settings'
import en from '../src/shared/locales/de.json'

describe('Settings → Beta', () => {
  it('keeps its own address, but Escriba leaves it out of Settings and an old link opens General', () => {
    expect(settingsSections.at(-1)).toBe('beta')
    expect(settingsRoute('beta')).toBe('/settings/beta')
    expect(isAppRoute('/settings/beta')).toBe(true)
    expect(visibleSections).toEqual(settingsSections.slice(0, -1))
    expect(sectionFor('beta')).toBe('general')
    expect(sections.beta.label()).toBe('Beta')
  })
  it('lists what can be tried: a title, a plain description and the setting it switches', () => {
    expect(BETA_FEATURES.map((f) => f.key)).toEqual(['tellSpeakersApart'])
    for (const f of BETA_FEATURES) {
      expect(f.title.length).toBeGreaterThan(3)
      expect(f.description.length).toBeGreaterThan(20)
      // every one is translated (the German table stands for the rest; i18n-tables checks them all)
      expect(en).toHaveProperty([f.title]); expect(en).toHaveProperty([f.description])
    }
    expect(new Set(BETA_FEATURES.map((f) => f.key)).size).toBe(BETA_FEATURES.length)
  })
  it('telling speakers apart says what it does, that it stays on this computer, and how big the download is', () => {
    const d = BETA_FEATURES.find((f) => f.key === 'tellSpeakersApart')!.description
    expect(d).toMatch(/Speaker 1, Speaker 2/)
    expect(d).toMatch(/on this computer/)
    expect(d).toMatch(/downloads a small model, about 100 MB/)
  })
  it('everything in it is off unless turned on: for a new profile, an old one that never stored it, and anything but true', () => {
    for (const f of BETA_FEATURES) {
      expect(betaOn({}, f.key)).toBe(false)
      expect(betaOn({ [f.key]: false }, f.key)).toBe(false)
      expect(betaOn({ [f.key]: 'yes' }, f.key)).toBe(false)
      expect(betaOn({ [f.key]: true }, f.key)).toBe(true)
    }
    expect(tellsSpeakersApart({})).toBe(false)
    expect(tellsSpeakersApart({ tellSpeakersApart: true })).toBe(true)
  })
  it('only its own switches can be set from the window', () => {
    expect(isBetaKey('tellSpeakersApart')).toBe(true)
    for (const key of ['aiApps', 'granolaKey', '__proto__', '', null, 3]) expect(isBetaKey(key)).toBe(false)
    const main = readFileSync(join(__dirname, '../src/main/preferences.ts'), 'utf8')
    expect(main).toMatch(/ipcMain\.handle\('settings:beta'[^\n]*\n\s*if \(!isBetaKey\(key\) \|\| typeof on !== 'boolean'\) return/)
  })
  it('the page draws one switch per feature, each with its own test id, under the intro line', () => {
    const page = readFileSync(join(__dirname, '../src/renderer/src/screens/Settings.tsx'), 'utf8')
    const beta = page.slice(page.indexOf("page('beta'"))
    expect(beta).toContain('data-testid="settings-beta-intro"')
    expect(beta).toContain('BETA_FEATURES.map(')
    expect(beta).toContain('data-testid={`settings-beta-${key}-toggle`}')
    // and telling speakers apart is no longer under Recording
    expect(page.slice(page.indexOf("page('recording'"), page.indexOf("page('notifications'"))).not.toContain('tell-speakers-apart')
  })
})
