import { casual as en, GB, type Chrono } from 'chrono-node/en'
import { casual as de } from 'chrono-node/de'
import { casual as fr } from 'chrono-node/fr'
import { casual as ja } from 'chrono-node/ja'
import { casual as pt } from 'chrono-node/pt'
import { casual as nl } from 'chrono-node/nl'
import { casual as ru } from 'chrono-node/ru'
import { casual as es } from 'chrono-node/es'
import { casual as uk } from 'chrono-node/uk'
import { casual as it } from 'chrono-node/it'
import { casual as sv } from 'chrono-node/sv'
import { casual as fi } from 'chrono-node/fi'
import { casual as vi } from 'chrono-node/vi'
import { casual as id } from 'chrono-node/id'
import { casual as ar } from 'chrono-node/ar'
import { casual as hans } from 'chrono-node/zh/hans'
import { casual as hant } from 'chrono-node/zh/hant'
import type { ParsedComponents } from 'chrono-node'
import type { Person } from './types'
export type SearchDate = { start: number; end: number }
export const PALETTE_MEETINGS = 5
export const SEARCH_PAGE_SIZE = 50
export const SEARCH_FILTER_LIMIT = 20
export type SearchOptions = { now?: Date; locale?: string; language?: string; people?: Person[]; since?: boolean }
const stopWords = new Set(['with', 'about', 'from', 'on', 'the', 'a', 'and', 'meeting'])
export const searchWords = (text: string) => text.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w && !stopWords.has(w))
// Function words should not make a label relevant in the active UI language.
const joiningWords: Record<string, string> = {
  en: 'at a an and as by for in of off on or the to with',
  ar: 'في من إلى على عن مع و أو عند',
  bn: 'ও এবং বা এর জন্য সঙ্গে সাথে থেকে তে',
  zh: '的 和 与 與 在 为 為 或 及 从 從 到',
  cs: 'a i nebo v ve na do z ze s se pro od u',
  da: 'og eller i på af til fra med for en et',
  nl: 'de het een en of in op bij van voor naar met uit',
  fil: 'ang ng sa at o para mula kasama',
  fi: 'ja tai sekä kanssa varten',
  fr: 'le la les un une des du de d l à au aux et ou en par pour avec sur dans',
  de: 'der die das ein eine und oder an am im in auf aus bei beim für mit von zu zum zur',
  el: 'ο η το οι τα του της των ένα μια και ή σε με για από',
  he: 'של עם או על אל את מן',
  hi: 'और या का की के में पर से को लिए साथ',
  hu: 'a az egy és vagy is be ki fel le meg el át rá oda ide szét össze vissza',
  id: 'dan atau di ke dari untuk dengan pada',
  it: 'il lo la i gli le un uno una e o di del della dei delle da a al alla in su per con',
  ja: 'の と に で を は が へ から まで や',
  ko: '및 와 과 에 의 로 으로',
  ms: 'dan atau di ke dari untuk dengan pada',
  nb: 'og eller i på av til fra med for en et',
  pl: 'i lub albo w we na do z ze od dla przy',
  pt: 'o a os as um uma uns umas e ou de do da dos das em no na nos nas por para com ao',
  ro: 'și sau în pe la de din cu pentru un o',
  ru: 'и или в во на с со к ко от до из у для по при',
  es: 'el la los las un una unos unas y o de del a al en por para con',
  sv: 'och eller i på av till från med för en ett',
  th: 'และ หรือ ใน ที่ ของ กับ จาก เพื่อ',
  tr: 've veya ile için bir de da',
  uk: 'і й та або в у на з із зі до від для по при',
  vi: 'và hoặc với của cho từ ở tại',
}
export function labelWords(text: string, language = 'en'): string[] {
  const excluded = new Set((joiningWords[language.toLowerCase().split('-')[0]] ?? joiningWords.en).split(' '))
  return [...new Intl.Segmenter(language, { granularity: 'word' }).segment(text.toLocaleLowerCase(language))]
    .filter(part => part.isWordLike).flatMap(part => part.segment.split(/[^\p{L}\p{N}\p{M}]+/u))
    .filter(word => word && !excluded.has(word))
}

export const shortTitleQuery = (query: string) => !!query.trim() && [...query.trim()].length <= 2
const parsers: Record<string, Chrono> = { en, de, fr, ja, pt, nl, ru, es, uk, it, sv, fi, vi, id, ar, 'zh-cn': hans, 'zh-tw': hant }
// English in a day-first region (en-GB, nl-BE). Chrono's GB reads 10/11 as 10 November, but also takes the two digits after
// a month name for a year, so "nov 10" had no day. Only its numeric parsers are used; month names are read as in US English.
const dayFirstEn = en.clone()
dayFirstEn.parsers = en.parsers.map((p, i) => 'shouldSkipYearLikeDate' in p ? p : GB.parsers[i])

/** Calendar boundaries use local dates, including days that are not 24 hours long. */
export function parseSearchQuery(query: string, { now = new Date(), locale = new Intl.DateTimeFormat().resolvedOptions().locale, language = locale, since: allowSince = false }: SearchOptions = {}) {
  let jumpAt: number | undefined
  let date: SearchDate | undefined
  let dateSpan: { start: number; end: number } | undefined
  let text = query
  if (!query.trim()) return { text, words: [], date, jumpAt }
  const day = (offset = 0) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset)
  const consume = (span: { start: number; end: number }, start: Date, end: Date, calendarStart = start.getTime()) => {
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) return
    date = { start: start.getTime(), end: end.getTime() }
    if (new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1).getTime() === date.end) jumpAt = calendarStart
    dateSpan = span
    text = (query.slice(0, span.start) + ' ' + query.slice(span.end)).replace(/\s+/g, ' ').trim()
  }
  const period = /\b(?:(this|last) (week|month)|(past|last) (\d+) (days?|weeks?))\b/i.exec(query)
  if (period) {
    let start: Date, end: Date
    if (period[4]) {
      // Rolling ranges include today: the past seven days are seven local calendar days.
      const count = Number(period[4]) * (period[5].toLowerCase().startsWith('week') ? 7 : 1)
      start = day(1 - count); end = day(1)
    } else if (period[2].toLowerCase() === 'month') {
      const offset = period[1].toLowerCase() === 'last' ? -1 : 0
      start = new Date(now.getFullYear(), now.getMonth() + offset, 1)
      end = new Date(now.getFullYear(), now.getMonth() + offset + 1, 1)
    } else {
      const info = new Intl.Locale(locale) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } }
      const first = info.getWeekInfo?.().firstDay ?? info.weekInfo?.firstDay ?? 1
      const offset = -((now.getDay() - first + 7) % 7) - (period[1].toLowerCase() === 'last' ? 7 : 0)
      start = day(offset); end = day(offset + 7)
    }
    consume({ start: period.index, end: period.index + period[0].length }, start, end)
  } else {
    const fields = new Intl.DateTimeFormat(locale).formatToParts(new Date(2001, 10, 22)).map(p => p.type)
    const dayFirst = fields.indexOf('day') < fields.indexOf('month')
    const lang = language.toLowerCase()
    let parser = parsers[lang] ?? parsers[lang.split('-')[0]] ?? en
    if (parser === en && dayFirst) parser = dayFirstEn
    const midnight = (c: ParsedComponents) => new Date(c.get('year')!, c.get('month')! - 1, c.get('day')!)
    for (const result of parser.parse(query, now)) {
      const start = midnight(result.start), last = midnight(result.end ?? result.start)
      const span = { start: result.index, end: result.index + result.text.trimEnd().length }
      const before = query.slice(0, span.start)
      const since = allowSince ? /\bsince\s+$/i.exec(before) : null
      const monthOnly = result.start.isCertain('month') && !result.start.isCertain('day')
      const weekdayOnly = result.start.isCertain('weekday') && !result.start.isCertain('day')
      const inMonth = /\bin\s+$/i.exec(before)
      if (monthOnly) {
        if ((!inMonth && !since) || result.end) continue
        span.start = (inMonth ?? since)!.index
      } else if (weekdayOnly) {
        // A bare weekday within other words may be a title; standalone weekdays and explicit modifiers are dates.
        const on = /\bon\s+$/i.exec(before)
        if (since) span.start = since.index
        else if (on) span.start = on.index
        else if (/^\p{L}+\.?$/u.test(result.text.trim()) && query.trim() !== result.text.trim()) continue
        if (start > day() && !/\b(next|this)\b/i.test(result.text)) {
          start.setDate(start.getDate() - 7); last.setDate(last.getDate() - 7)
        }
      } else if (!result.start.isCertain('day')) continue
      if (parser === en || parser === dayFirstEn) {
        // Chrono accepts swapped numeric fields; keep the user's regional month/day order unambiguous.
        const numeric = [...result.text.matchAll(/\b(\d{1,2})\/(\d{1,2})(?:\/\d{4})?\b/g)]
        if (numeric.some(m => Number(m[dayFirst ? 2 : 1]) > 12)) continue
      }
      // Go to uses the parsed calendar day. Meeting history searches the most recent occurrence.
      const calendarStart = start.getTime()
      if (result.start.isCertain('month') && !result.start.isCertain('year') && !result.end?.isCertain('year') && start > day()) {
        const month = start.getMonth(), lastMonth = last.getMonth()
        start.setFullYear(start.getFullYear() - 1); last.setFullYear(last.getFullYear() - 1)
        if (start.getMonth() !== month || last.getMonth() !== lastMonth) continue
      }
      if (result.end) {
        const from = /\bfrom\s+$/i.exec(before)
        if (from) span.start = from.index
      }
      if (since) span.start = since.index
      const end = since ? day(1) : monthOnly ? new Date(start.getFullYear(), start.getMonth() + 1, 1)
        : new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1)
      consume(span, start, end, calendarStart)
      if (date) break
    }
  }
  return { text, words: searchWords(text), date, jumpAt, ...(dateSpan ? { dateSpan } : {}) }
}

/** A single insertion, deletion or substitution; short words stay exact. */
export function oneEdit(a: string, b: string): boolean {
  if (a.length < 5 || Math.abs(a.length - b.length) > 1) return false
  let i = 0, j = 0, edits = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue }
    if (++edits > 1) return false
    if (a.length >= b.length) i++
    if (b.length >= a.length) j++
  }
  return edits + Number(i < a.length || j < b.length) <= 1
}
