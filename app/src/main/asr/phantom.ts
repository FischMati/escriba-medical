import { tokens } from './echo'
import { isSilenceGuess } from './hallucination'

/**
 * A short line on the other side that nobody said. The speech models make words up where there is no speech: whisper's
 * stock lines, a laugh or a cough written as words, a word in another alphabet. Such a line puts words in someone's
 * mouth, so it goes, but only on evidence: no speech under it at all, or a made-up kind of line where the audio does not
 * back it up. A line with clear speech under it that both readers agree on always stays.
 */

/** lines this short or shorter are judged; anything longer is someone talking */
const PHANTOM_MAX_WORDS = 4
/** a line whose loudest window reaches this share of the track's clear-speech level has real speech under it */
const SPEECH_LEVEL = 1
/** under this share nobody is talking at all: about the track's noise floor (the chunker's speech gate is 1.5x the floor, clear speech 9x) */
const SILENT_LEVEL = 0.2
/** a little either side of the line: the models' times for a short word are rough */
const AROUND_MS = 300

/** the loudest window under a line, as a share of the track's clear-speech level (the chunker's levels, 100 ms each) */
export function lineLevel(levels: number[], chunkStartMs: number, startMs: number, endMs: number): number {
  const from = Math.max(0, Math.floor((startMs - AROUND_MS - chunkStartMs) / 100))
  const to = Math.min(levels.length, Math.ceil((endMs + AROUND_MS - chunkStartMs) / 100))
  let max = 0
  for (let i = from; i < to; i++) max = Math.max(max, levels[i])
  return max
}

/** whisper's stock lines beyond the subtitle ones it writes over silence anywhere (hallucination.ts) */
const STOCK = new Set(['good morning', 'good evening', 'good night', 'thank you so much', 'thanks for listening', 'see you next time'].map((x) => tokens(x).join(' ')))
/** a laugh written as words */
const LAUGH = /^(?:ha|he|hah|heh)(?:\s+(?:ha|he|hah|heh))+$/

/** whisper's codes for the languages written in the Latin alphabet, and its names for them ("english") */
const LATIN = ['en', 'de', 'es', 'fr', 'it', 'pt', 'nl', 'pl', 'sv', 'da', 'no', 'fi', 'cs', 'sk', 'sl', 'hr', 'ro', 'hu', 'et', 'lv', 'lt', 'mt', 'tr', 'id', 'ms', 'vi', 'ca', 'eu', 'gl', 'cy', 'is', 'sq', 'af', 'sw', 'tl', 'az', 'uz', 'bs', 'lb', 'haw', 'mi', 'la', 'oc', 'br', 'ht', 'ln', 'ha', 'yo', 'so', 'sn', 'mg', 'su', 'jw', 'tk', 'fo', 'nn']
const englishName = new Intl.DisplayNames(['en'], { type: 'language' })
const LATIN_NAMES = new Set(LATIN.map((c) => englishName.of(c === 'jw' ? 'jv' : c)!.toLowerCase()))
/** written in the Latin alphabet ("english", "en", "de-AT"); not known: false */
const latinLanguage = (language: string | undefined): boolean => {
  const l = language?.trim().toLowerCase() ?? ''
  return LATIN_NAMES.has(l) || LATIN.includes(l.split(/[-_]/)[0])
}

/** letters of another alphabet than the session's Latin one (a Cyrillic or Japanese word in an English meeting) */
export const offScript = (text: string, language: string | undefined): boolean => latinLanguage(language) && /(?![\p{Script=Latin}])\p{L}/u.test(text)

/** the kinds of line the models make up where nobody speaks */
const madeUpKind = (text: string, language: string | undefined): boolean => {
  const t = tokens(text).join(' ')
  return isSilenceGuess(text) || STOCK.has(t) || LAUGH.test(t) || offScript(text, language)
}

/**
 * Is a line on the other side made up? Only short ones are judged:
 * - nobody is talking under it (its audio at the noise floor);
 * - or it is a made-up kind of line (a stock line, a laugh as words, another alphabet), and either its audio is not
 *   clearly speech, or the other reader heard something else in the same sound (whisper reads short sounds Parakeet
 *   is unsure of: where the two readings are nothing alike, nobody said that line).
 * language: the track's (picked, or heard), none: not known yet. otherReading: Parakeet's words, when whisper's replaced them.
 */
export function isPhantom(l: { text: string; level: number; language?: string; otherReading?: string }): boolean {
  if (tokens(l.text).length > PHANTOM_MAX_WORDS) return false
  if (l.level < SILENT_LEVEL) return true
  if (!madeUpKind(l.text, l.language)) return false
  if (l.level < SPEECH_LEVEL) return true
  if (l.otherReading === undefined) return false
  return !alike(tokens(l.text), tokens(l.otherReading))
}

/** two readings of one short sound heard alike: a word in common, or the same first sound ("Thank you." and "Tank.") */
const alike = (a: string[], b: string[]): boolean => !!a[0] && !!b[0] && (a[0][0] === b[0][0] || a.some((w) => b.includes(w)))
