import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { hookPreferences } from '../src/main/preferences'
import { WHISPER_LANGUAGES, pickableLanguages, spokenLanguageName, spokenOf, whisperLanguage, type Spoken } from '../src/shared/spoken'
import { loadSettings, spokenSetting } from '../src/main/settings'

const { handlers } = vi.hoisted(() => ({ handlers: new Map<string, (event: unknown, arg?: unknown) => any>() }))
vi.mock('electron', () => ({ app: { getPreferredSystemLanguages: () => ['es-AR'] }, BrowserWindow: {}, nativeTheme: {},
  ipcMain: { handle: (name: string, fn: (event: unknown, arg?: unknown) => any) => handlers.set(name, fn) } }))

describe('the spoken language setting', () => {
  it('is Spanish unless Multi-language was picked', () => {
    expect(spokenOf(undefined)).toBe('en')
    expect(spokenOf('en')).toBe('en')
    expect(spokenOf('multi')).toBe('multi')
    expect(spokenOf('klingon')).toBe('en')
    expect(spokenSetting({})).toBe('es')
    expect(spokenSetting({ spoken: 'klingon' as Spoken })).toBe('es')
    expect(spokenSetting({ spoken: 'multi' })).toBe('multi')
  })
  it('can be one other language whisper knows', () => {
    expect(spokenOf('es')).toBe('es')
    expect(spokenOf('haw')).toBe('haw')
    expect(spokenOf('es-ES')).toBe('en')
    expect(spokenSetting({ spoken: 'es' })).toBe('es')
    expect(spokenSetting({ spoken: 'en' })).toBe('en')
    expect(WHISPER_LANGUAGES).toBe(99)
  })
  it('names the languages in the interface\'s language, its own first and the rest sorted, English left to English only', () => {
    expect(spokenLanguageName('es', 'es')).toBe('Español')
    expect(spokenLanguageName('de', 'es')).toBe('Alemán')
    expect(spokenLanguageName('es', 'en')).toBe('Spanish')
    const list = pickableLanguages('es')
    expect(list).toHaveLength(98)
    expect(list.map((l) => l.code)).not.toContain('en')
    expect(list[0]).toEqual({ code: 'es', name: 'Español' })
    const rest = list.slice(1).map((l) => l.name)
    expect(rest).toEqual([...rest].sort((a, b) => a.localeCompare(b, 'es')))
    // an English interface has no language of its own to put first; Norwegian and Filipino go by whisper's codes
    expect(pickableLanguages('en')[0].name).toBe('Afrikaans')
    expect(pickableLanguages('nb')[0].code).toBe('no')
    expect(pickableLanguages('fil')[0].code).toBe('tl')
    expect(pickableLanguages('pt-BR')[0].code).toBe('pt')
  })
  it('a value kept is one whisper knows, so nothing else reaches the transcriber', () => {
    const known: Spoken[] = ['en', 'multi', 'es', 'haw']
    // @ts-expect-error not a language whisper knows
    const unknown: Spoken = 'klingon'
    expect(known.map(spokenOf)).toEqual(known)
    expect(spokenOf(unknown)).toBe('en')
  })
  it('writes down every language picked, English too, so the screen and the engine read the same', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'yogurt-spoken-')), 'settings.json')
    hookPreferences({ file, permissions: {} as Parameters<typeof hookPreferences>[0]['permissions'], ask: false,
      setLogin() {}, setTrayVisible() {}, setShowNextMeeting() {}, setDockVisible() {}, loginOn: () => false, macName: () => '', relaunch: () => false })
    const screen = () => handlers.get('settings:get')!({}).spoken
    expect(screen()).toBe('es')
    for (const picked of ['en', 'es', 'multi', 'pt'] satisfies Spoken[]) {
      handlers.get('settings:spoken')!({}, picked)
      expect(loadSettings(file).spoken).toBe(picked)
      expect(screen()).toBe(picked)
    }
    // the engine's side, in a file no test can load
    expect(readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8')).toContain('spoken: () => spokenSetting(loadSettings(settingsFile)),')
  })
  it('whisper is told English for English only, and left to detect for Multi-language', () => {
    expect(whisperLanguage('en')).toBe('en')
    expect(whisperLanguage('multi')).toBeUndefined()
    expect(whisperLanguage('es')).toBe('es')
  })
})
