/**
 * Clean read: speech without its clutter (um, uh, "I I think", the other side's "mm-hmm" cutting a sentence in two).
 * One set of rules for everything transcribed: a meeting's transcript as it is shown, copied and exported (what is
 * saved stays word for word), and dictation before it is typed. Kept free of imports, so it is pure and runs anywhere.
 *
 * It is careful on purpose: a word goes only when it is a filler or the same word said again straight after. Numbers,
 * names, negations and quoted text are never touched, and anything that could be grammar ("that that", "had had") stays.
 */

/** sounds that are only thinking aloud */
const FILLERS = new Set(['um', 'umm', 'uhm', 'uh', 'uhh', 'uhhh', 'erm', 'er', 'ehh', 'hmm', 'hm', 'hmmm', 'mm', 'mmm', 'mh'])
/** a listener's yes: clutter inside a sentence, but the whole line can be an answer (cleanLines decides) */
const SOFT = new Set(['mm-hmm', 'mhm', 'uh-huh'])
/** words people stutter on: small words that carry no weight said twice. "that", "had", "is", "do" and "to" are left out, since doubling them can be grammar */
const STUTTER = new Set(('i i\'m i\'ve i\'ll i\'d me my we we\'re we\'ve we\'ll us our you you\'re you\'ve your he he\'s she she\'s it it\'s its they they\'re ' +
  'their them this these those there there\'s here the a an and but or so if then because cause of in on at for with from by about as into ' +
  'was were are be been have has can could will would should just like what what\'s which who when where why how yeah yes no okay ok well oh ' +
  'all any some that\'s don\'t didn\'t doesn\'t can\'t won\'t isn\'t wasn\'t also maybe').split(' '))
const NUMBER_WORDS = new Set(('zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen ' +
  'eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million billion').split(' '))
/** said twice across a comma, these are still a stutter ("No, no", "I, I think"); others can be grammar there ("paint it, it dries") */
const COMMA_STUTTER = new Set("yeah yes no okay ok oh well i i'm i've we we're they they're he she my our your their and but or of in on at for with from the a an".split(' '))
/** "was, like, wow" quotes someone: that like stays */
const BE = new Set("be been being is was were are am i'm he's she's it's we're they're you're".split(' '))
/** a phrase ending on these is a list said aloud ("this and this and this"), not a stutter */
const LISTING = new Set(['and', 'or'])
/** before an aside, these keep their comma: "Sure, um, the plan" */
const INTERJECTIONS = new Set(['yeah', 'yes', 'no', 'okay', 'ok', 'so', 'well', 'oh', 'right', 'sure', 'alright', 'cool', 'hey', 'hi', 'now'])
/** after an aside, these start a new part of the sentence, so the comma before the aside stays */
const STARTS_CLAUSE = new Set("i i'm i've i'll i'd we we're we'll you you're it it's they they're he he's she she's this that that's there there's so and but or because if when then yeah yes no okay".split(' '))
/** a short line of only these is a listener's acknowledgment */
const BACKCHANNEL = new Set(['yeah', 'yep', 'yup', 'yes', 'ya', 'mm-hmm', 'mhm', 'uh-huh', 'mm', 'mmm', 'hmm', 'um', 'uh', 'right', 'okay', 'ok', 'sure', 'cool',
  'nice', 'great', 'totally', 'exactly', 'wow', 'oh', 'ah', 'true', 'gotcha', 'interesting', 'perfect', 'awesome', 'alright', 'absolutely', 'definitely', 'good'])
const BACKCHANNEL_PHRASES = /\b(got it|i see|makes sense|sounds good|all right|for sure|fair enough)\b/g
/** common English words other languages rarely write */
const ENGLISH = new Set(('the and to of you i it that is was we this for with but they what have be are not just like yeah there can do don\'t it\'s ' +
  'i\'m my your about know think').split(' '))

type Token = { lead: string; core: string; trail: string; quoted: boolean }

const SENTENCE_END = /[.?!…]/
const wordOf = (core: string) => core.toLowerCase().replace(/[’‘]/g, "'")
const isNumber = (core: string) => /\p{N}/u.test(core) || NUMBER_WORDS.has(wordOf(core))
const capitalized = (core: string) => /^\p{Lu}/u.test(core)
/** I, I'm, I've: capitalized but not a name */
const isI = (core: string) => /^i(['’](m|ve|ll|d))?$/i.test(core)
const capitalize = (t: Token) => { t.core = t.core.charAt(0).toLocaleUpperCase() + t.core.slice(1) }

function tokenize(text: string): Token[] {
  let inQuote = false
  return text.trim().split(/\s+/).filter(Boolean).map((raw) => {
    const [, lead, core, trail] = raw.match(/^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/u)!
    const opens = /["“]/.test(lead), closes = /["”]/.test(trail) || (/["”]/.test(lead) && inQuote && !core)
    const quoted = inQuote || opens
    if (opens && !closes) inQuote = true
    else if (closes) inQuote = false
    return { lead, core, trail, quoted }
  })
}
const untokenize = (tokens: Token[]) => tokens.map((t) => t.lead + t.core + t.trail).join(' ')

/** How long a filler is at `i` (0: not one). "you know" and "like" count only where they are set off as an aside. */
function fillerAt(tokens: Token[], i: number, keepSoft: boolean): number {
  const t = tokens[i], w = wordOf(t.core), prev = tokens[i - 1]
  if (t.quoted || t.lead) return 0
  // "uh oh" is alarm, not a filler
  if (FILLERS.has(w)) return w === 'uh' && wordOf(tokens[i + 1]?.core ?? '') === 'oh' ? 0 : 1
  // after a question, or a dash that hands over to another voice ("right? - Mm-hmm."), it is an answer
  const answers = !!prev && (/\?$/.test(prev.trail) || /^[-–—]$/.test(prev.lead + prev.trail))
  if (SOFT.has(w)) return keepSoft || answers ? 0 : 1
  const setOff = !prev || /[,.?!…]$/.test(prev.trail)
  if (w === 'you' && !t.trail && wordOf(tokens[i + 1]?.core ?? '') === 'know' && !tokens[i + 1].quoted && /^[,.?!…]/.test(tokens[i + 1].trail) && setOff) return 2
  // "like, five of them" means about five, and "was, like, wow" quotes: those stay. A line can start mid-sentence, so only a capital Like opens one.
  if (w === 'like' && t.trail === ',' && (prev ? setOff && !BE.has(wordOf(prev.core)) : capitalized(t.core)) && tokens[i + 1] && !isNumber(tokens[i + 1].core)) return 1
  return 0
}

function dropFillers(tokens: Token[]): Token[] {
  // a line of only mm-hmm (and fillers) is someone saying yes: it stays for the turn merge to decide
  const keepSoft = tokens.every((t) => FILLERS.has(wordOf(t.core)) || SOFT.has(wordOf(t.core)))
  const out: Token[] = []
  let capNext = false
  for (let i = 0; i < tokens.length;) {
    const n = fillerAt(tokens, i, keepSoft)
    if (!n) {
      const t = { ...tokens[i] }
      if (capNext && /^\p{Ll}/u.test(t.core)) capitalize(t)
      capNext = false
      out.push(t); i++; continue
    }
    // "…the garden, you know?" asks nothing: the sentence ends plainly
    const first = tokens[i], end = n === 2 ? tokens[i + 1].trail.replace('?', '.') : tokens[i].trail, prev = out.at(-1)
    const startsSentence = !prev || SENTENCE_END.test(prev.trail)
    if (SENTENCE_END.test(end)) {
      // the filler held the end of the sentence: it moves to the word before
      if (prev && !SENTENCE_END.test(prev.trail)) prev.trail = prev.trail.replace(/,$/, '') + end.replace(/,/g, '')
    } else if (prev?.trail.endsWith(',') && end.includes(',') && !INTERJECTIONS.has(wordOf(prev.core)) && !STARTS_CLAUSE.has(wordOf(tokens[i + n]?.core ?? ''))) {
      // the commas were only the aside's ("The cake was, you know, fine" → "The cake was fine"); one between two parts stays ("Sure, um, we can", "After lunch, you know, we left")
      prev.trail = prev.trail.slice(0, -1)
    }
    if (startsSentence && capitalized(first.core)) capNext = true
    i += n
  }
  return out
}

/** the same `n` words twice from `i`, and saying them once loses nothing */
function repeatAt(tokens: Token[], i: number, n: number, english: boolean): boolean {
  if (i + 2 * n > tokens.length) return false
  const a = tokens.slice(i, i + n), b = tokens.slice(i + n, i + 2 * n)
  if (a.some((t, k) => wordOf(t.core) !== wordOf(b[k].core) || !t.core)) return false
  if ([...a, ...b].some((t) => t.quoted || isNumber(t.core))) return false
  // only the copies' last words may carry punctuation, and a sentence end between them means it was said twice on purpose
  if ([...a.slice(0, -1), ...b.slice(0, -1)].some((t) => t.trail) || b.some((t) => t.lead)) return false
  // a capital after the first copy is a name or a new sentence
  if (capitalized(b[0].core) && !isI(b[0].core)) return false
  const gap = a[n - 1].trail
  if (english) {
    const words = a.map((t) => wordOf(t.core))
    if (gap && (gap !== ',' || !COMMA_STUTTER.has(words[n - 1]))) return false
    // a phrase counts when it opens on a small word ("in the in the"); "over and over" is said on purpose
    // …and the run didn't start a word earlier, nor is it a list: "round and round and round" is said on purpose
    return STUTTER.has(words[0]) && (n === 1 || (wordOf(tokens[i - 1]?.core ?? '') !== words[n - 1] && !LISTING.has(words[n - 1])))
  }
  // other languages: no word list to lean on, so only plain stutters ("ich ich ich", "in der in der") with nothing between
  if (gap) return false
  return n > 1 || (i + 2 < tokens.length && wordOf(tokens[i + 2].core) === wordOf(a[0].core) && !tokens[i + 1].trail && !tokens[i + 2].lead)
}

/** the word at `k` is said once more straight after it */
function againAfter(tokens: Token[], k: number, english: boolean): boolean {
  const t = tokens[k], next = tokens[k + 1]
  return !!next && wordOf(next.core) === wordOf(t.core) && (!t.trail || (english && t.trail === ',' && COMMA_STUTTER.has(wordOf(t.core)))) && !next.lead && !next.quoted && !(capitalized(next.core) && !isI(next.core))
}

function collapseRepeats(tokens: Token[], english: boolean): Token[] {
  const out = [...tokens]
  for (let i = 0; i < out.length;) {
    const n = [3, 2, 1].find((n) => repeatAt(out, i, n, english))
    if (!n) { i++; continue }
    // a run of three or more goes down to one in one step (other languages collapse only such runs)
    let copies = n
    if (n === 1) while (againAfter(out, i + copies, english)) copies++
    const [gone] = out.splice(i, copies), kept = out[i]
    kept.lead = gone.lead + kept.lead
    if (capitalized(gone.core) && /^\p{Ll}/u.test(kept.core)) capitalize(kept)
  }
  return out
}

/** One line read clean: fillers out (English only), stutters said once. Empty when it was all filler. */
export function cleanLine(text: string, english: boolean): string {
  const tokens = tokenize(text)
  if (!tokens.length) return text
  const out = collapseRepeats(english ? dropFillers(tokens) : tokens, english)
  return untokenize(out)
}

/**
 * One piece of speech read clean (a dictation). English fillers only for English ("um" is German too): as the spoken
 * language says when it is English only, else where the words read as English.
 */
export function cleanSpoken(text: string, saidEnglish = false): string {
  const english = saidEnglish || looksEnglish([text])
  // line by line, and a line with nothing to take out stays exactly as typed: its spacing and line breaks are the person's
  return text.split('\n').map((line) => {
    const clean = cleanLine(line, english)
    return clean === line.trim().split(/\s+/).join(' ') ? line : clean
  }).join('\n')
}

/** A short line that only acknowledges ("Mm-hmm.", "Yeah, yeah.", "Got it."): never one with a question or content */
export function isBackchannel(text: string): boolean {
  if (/\?\s*$/.test(text) || /\p{N}/u.test(text)) return false
  const words = text.toLowerCase().replace(/[’‘]/g, "'").replace(/[^\p{L}\s'-]/gu, ' ').replace(BACKCHANNEL_PHRASES, 'yeah').split(/\s+/).filter(Boolean)
  return words.length > 0 && words.length <= 4 && words.every((w) => BACKCHANNEL.has(w))
}

/** whether the lines read as English, so its filler list applies: a fifth of the words are its most common ones */
export function looksEnglish(texts: string[]): boolean {
  let words = 0, common = 0
  for (const text of texts) {
    for (const w of text.toLowerCase().replace(/[’‘]/g, "'").split(/[^\p{L}']+/u)) {
      if (!w) continue
      words++
      if (ENGLISH.has(w)) common++
    }
    if (words > 3000) break
  }
  return words > 0 && common / words >= 0.2
}

type Said = { track: string; speaker?: string | null; startMs: number; endMs: number; text: string }
/** a pause this long ends a turn anyway (shared/transcript.ts NEW_TURN_AFTER_MS) */
const TURN_GAP_MS = 30_000
const voice = (l: Said) => `${l.track}:${l.speaker ?? ''}`

/**
 * The lines as Clean shows them: each line read clean (the same line back when nothing changed), lines left empty
 * gone, and the other side's backchannel inside someone's turn left out, so the turn reads as one with its first
 * time. A backchannel that answers a question, or ends the turn, stays. Lines must be in time order.
 */
export function cleanLines<L extends Said>(lines: L[], english: boolean): L[] {
  const cleaned: L[] = []
  for (const l of lines) {
    const text = cleanLine(l.text, english)
    if (text) cleaned.push(text === l.text ? l : { ...l, text })
  }
  const out: L[] = []
  for (let i = 0; i < cleaned.length;) {
    const prev = out.at(-1)
    let j = i
    while (prev && j < cleaned.length && voice(cleaned[j]) !== voice(prev) && isBackchannel(cleaned[j].text)) j++
    const next = cleaned[j]
    if (prev && j > i && next && voice(next) === voice(prev) && !/\?\s*$/.test(prev.text) && next.startMs - prev.endMs < TURN_GAP_MS) { i = j; continue }
    out.push(cleaned[i]); i++
  }
  return out
}

/** A meeting's lines as Clean shows them, in time order; English fillers only where the meeting reads as English */
export function readClean<L extends Said>(lines: L[]): L[] {
  return cleanLines([...lines].sort((a, b) => a.startMs - b.startMs), looksEnglish(lines.map((l) => l.text)))
}
