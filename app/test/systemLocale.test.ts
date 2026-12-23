import { expect, it } from 'vitest'
import { localeTag } from '../src/shared/dates'
import { parseSearchQuery } from '../src/shared/searchQuery'

// #270: English with Hungarian regional settings is "en-US@rg=huzzzz" on macOS, which Intl refuses, so Ask failed
it('turns what macOS reports as the locale into a tag Intl takes', () => {
  expect(localeTag('en-US@rg=huzzzz')).toBe('en-US')
  expect(localeTag('de_DE')).toBe('de-DE')
  expect(localeTag('hu-HU')).toBe('hu-HU')
  expect(localeTag('')).toBeUndefined()
  expect(localeTag('@@@')).toBeUndefined()
  expect(() => parseSearchQuery('what did we decide last week', { locale: localeTag('en-US@rg=huzzzz') })).not.toThrow()
})
