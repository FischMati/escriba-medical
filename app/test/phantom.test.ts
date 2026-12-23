import { describe, expect, it } from 'vitest'
import { isPhantom, lineLevel, offScript } from '../src/main/asr/phantom'

describe('made-up lines on the other side', () => {
  it('drops a near-silent "Thank you."', () => {
    expect(isPhantom({ text: 'Thank you.', level: 0.1, language: 'en' })).toBe(true)
    expect(isPhantom({ text: 'Thank you.', level: 0.5, language: 'en' })).toBe(true)
  })
  it('drops a Cyrillic word in an English meeting over a sound that is not clearly speech', () => {
    expect(isPhantom({ text: 'Привет', level: 0.4, language: 'english' })).toBe(true)
    expect(isPhantom({ text: 'Привет', level: 0.4, language: 'en' })).toBe(true)
  })
  it('keeps a quiet but real "Yes." answering a question', () => {
    expect(isPhantom({ text: 'Yes.', level: 0.5, language: 'en' })).toBe(false)
    expect(isPhantom({ text: 'Yes.', level: 0.5, language: 'en', otherReading: 'Yeah.' })).toBe(false)
  })
  it('keeps a loud short denial, and drops it where nobody is talking', () => {
    expect(isPhantom({ text: 'I never said that.', level: 4, language: 'en' })).toBe(false)
    expect(isPhantom({ text: 'I never said that.', level: 4, language: 'en', otherReading: 'Mm.' })).toBe(false)
    expect(isPhantom({ text: 'I never said that.', level: 0.05, language: 'en' })).toBe(true)
  })
  it('keeps a stock line or another alphabet over clear speech', () => {
    expect(isPhantom({ text: 'Thank you.', level: 1.5, language: 'en' })).toBe(false)
    expect(isPhantom({ text: 'Привет', level: 2, language: 'en' })).toBe(false)
  })
  it('drops a stock line or a laugh as words that the other reader did not hear, however loud', () => {
    expect(isPhantom({ text: 'Thank you.', level: 20, language: 'en', otherReading: 'Hmm.' })).toBe(true)
    expect(isPhantom({ text: 'Good morning.', level: 20, language: 'en', otherReading: 'So' })).toBe(true)
    expect(isPhantom({ text: 'Ha ha ha.', level: 20, language: 'en', otherReading: 'Yeah.' })).toBe(true)
    expect(isPhantom({ text: 'Thank you.', level: 20, language: 'en', otherReading: 'Thank you.' })).toBe(false)
    expect(isPhantom({ text: 'Okay.', level: 20, language: 'en', otherReading: 'Sure.' })).toBe(false)
  })
  it('keeps long lines, whatever their audio', () => {
    expect(isPhantom({ text: 'so that is where the numbers came from', level: 0.05, language: 'en' })).toBe(false)
  })
  it('keeps another alphabet when the session is in it, or its language is not known', () => {
    expect(isPhantom({ text: 'Да', level: 0.4, language: 'ru' })).toBe(false)
    expect(isPhantom({ text: 'Да', level: 0.4 })).toBe(false)
    expect(offScript('Café crème', 'fr')).toBe(false)
    expect(offScript('はい', 'german')).toBe(true)
    expect(offScript('はい', 'de-AT')).toBe(true)
  })
})

describe('the level under a line', () => {
  it('is the loudest window under it, a little either side included, within the chunk', () => {
    const levels = [0.1, 0.1, 0.1, 3, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1]
    // the chunk starts at 10 s; window 3 is 10.3-10.4 s
    expect(lineLevel(levels, 10_000, 10_500, 10_600)).toBe(3)
    expect(lineLevel(levels, 10_000, 10_800, 10_900)).toBe(0.1)
    expect(lineLevel(levels, 10_000, 9_000, 20_000)).toBe(3)
  })
})

describe('two readings of one sound', () => {
  it('heard alike when they start with the same sound: a real word read two ways stays', () => {
    expect(isPhantom({ text: 'Thank you.', level: 20, language: 'en', otherReading: 'Tank.' })).toBe(false)
    expect(isPhantom({ text: 'Thank you.', level: 20, language: 'en', otherReading: 'Uh' })).toBe(true)
  })
})
