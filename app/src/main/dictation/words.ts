/**
 * The person's own words (Settings → Language: names, products, acronyms) spelled as they typed them in a dictation.
 * Parakeet takes no prompt, so they are put right afterwards: any case, a word heard as two ("post hog", "open-ai"),
 * and for longer words one letter off ("post hoc", "Frigate"), as long as it starts with the same letter.
 */
const escape = (c: string) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
/** a word this long may be heard one letter off; a shorter one ("Sam", "AI") must match exactly */
const FUZZY_FROM = 6

/** at most one letter added, dropped or changed */
function oneOff(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  const rest = (x: string, y: string) => x.slice(i + 1) === y.slice(i + 1) || x.slice(i + 1) === y.slice(i) || x.slice(i) === y.slice(i + 1)
  return rest(a, b)
}

export function spellWords(text: string, words: string[]): string {
  let out = text
  for (const word of words) {
    const letters = [...word.replace(/[\s-]+/g, '')]
    if (!letters.length) continue
    // a space or hyphen may split the word anywhere; the edges must be whole words, so "AI" never matches inside "said"
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${letters.map(escape).join('[ -]?')}(?![\\p{L}\\p{N}])`, 'giu')
    out = out.replace(re, word)
  }
  const fuzzy = words.map((w) => ({ w, p: plain(w) })).filter(({ p }) => p.length >= FUZZY_FROM)
  if (!fuzzy.length) return out
  // one word, or two heard apart, against each long word of the person's
  const spans = [...out.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({ at: m.index!, end: m.index! + m[0].length, p: m[0].toLowerCase() }))
  const edits: Array<{ at: number; end: number; w: string }> = []
  for (let i = 0; i < spans.length; i++) {
    for (const n of [2, 1]) {
      const last = spans[i + n - 1]
      if (!last || (n === 2 && !/^[ -]$/.test(out.slice(spans[i].end, last.at)))) continue
      const heard = spans.slice(i, i + n).map((s) => s.p).join('')
      const hit = fuzzy.find(({ p }) => heard !== p && heard[0] === p[0] && oneOff(heard, p))
      if (hit) { edits.push({ at: spans[i].at, end: last.end, w: hit.w }); i += n - 1; break }
    }
  }
  for (const e of edits.reverse()) out = out.slice(0, e.at) + e.w + out.slice(e.end)
  return out
}
