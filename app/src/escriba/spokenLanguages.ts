import { garbageSignal } from '../main/yogurt/parakeet'

/**
 * Qwen3-ASR escribe cada recorte en un solo idioma. Cuando en el mismo recorte se hablan dos, uno sale traducido o
 * inventado. Acá se decide dónde cambia el idioma y en cuál se lee cada parte.
 *
 * El modelo dice qué idioma oye en cada tramo entre pausas. En un tramo corto o con ruido se equivoca seguido, casi
 * siempre a favor del chino. Por eso solo cuentan los idiomas ya conocidos en la reunión, que son el elegido y los que
 * se hablaron un rato, y los que en ese recorte se oyen con claridad. Lo demás se lee como sus vecinos, y si todo quedó
 * en un idioma el recorte no se corta.
 */

/** muestras a 16 kHz */
export type Span = { start: number; end: number }
/** idioma (`none`: sin voz) y probabilidad, de mayor a menor */
export type Heard = Array<{ language: string; probability: number }>
export type Reading = {
  text: string; logprobs?: number[]; language?: string; heard?: Heard
  /** se quedó repitiendo lo mismo */
  looped?: boolean
}
/** segundos de voz clara en cada idioma que no es el elegido */
export type Spoken = Record<string, number>
export type Part<R> = Span & { language: string; reading: R }

const RATE = 16_000
/** un tramo más corto se junta con el anterior: es una palabra suelta o un ruido */
const MIN_PIECE = 0.8 * RATE
/** una pausa más corta está dentro de una frase */
const MIN_PAUSE = 0.1 * RATE
/** con esto se da por conocido un idioma que no es el elegido. En una hora y cuarto real ningún ruido llegó a 2 */
const KNOWN_S = 3
/** un tramo así de largo y así de seguro cuenta para conocer un idioma. En inglés real siempre pasó 0,998 */
const CLEAR_S = 2, CLEAR_P = 0.98
/** cambiar de idioma pide esta ventaja, en logaritmo de probabilidad */
const SWITCH = 2
/** lo mínimo que se le cree al modelo cuando descarta un idioma */
const FLOOR = 0.002
/** con menos voz que esto se lee en cada idioma conocido y queda la lectura más segura */
const SHORT_S = 2

const sureness = (r: Reading): number => r.logprobs?.length ? r.logprobs.reduce((n, p) => n + p, 0) / r.logprobs.length : -Infinity
const reads = (r: Reading, seconds: number): boolean =>
  !r.looped && !garbageSignal((r.logprobs ?? []).map(logprob => ({ text: '', start: 0, end: 0, logprob })), seconds).flagged
const seconds = (speech: Span[], from: number, to: number): number =>
  speech.reduce((n, s) => n + Math.max(0, Math.min(to, s.end) - Math.max(from, s.start)), 0) / RATE

export const knownLanguages = (spoken: Spoken, main?: string): string[] =>
  [...new Set([...(main ? [main] : []), ...Object.keys(spoken).filter(language => spoken[language] >= KNOWN_S)])]

/** dónde se puede cortar: en la mitad de cada pausa que separa dos tramos */
export function pauses(speech: Span[]): number[] {
  const pieces: Span[] = []
  for (const s of speech) {
    const last = pieces.at(-1)
    if (last && (last.end - last.start < MIN_PIECE || s.start - last.end < MIN_PAUSE)) last.end = s.end
    else pieces.push({ ...s })
  }
  const tail = pieces.at(-1)
  if (pieces.length > 1 && tail!.end - tail!.start < MIN_PIECE) { pieces.pop(); pieces.at(-1)!.end = tail!.end }
  return pieces.slice(1).map((piece, i) => Math.round((pieces[i].end + piece.start) / 2))
}

/** el idioma de cada tramo: cambia cuando se oye otro con claridad, no por una palabra dudosa */
export function follow(pieces: Array<{ heard: Heard; seconds: number }>, languages: string[]): string[] {
  let paths = languages.map(language => ({ language, score: 0, path: [] as string[] }))
  for (const { heard, seconds } of pieces) {
    paths = languages.map(language => {
      const arriving = (p: typeof paths[number]) => p.score - (p.language === language ? 0 : SWITCH)
      const from = paths.reduce((a, b) => arriving(b) > arriving(a) ? b : a)
      const probability = heard.find(h => h.language === language)?.probability ?? 0
      return { language, path: [...from.path, language],
        score: arriving(from) + Math.min(1, seconds) * Math.log(Math.max(probability, FLOOR)) }
    })
  }
  return paths.reduce((a, b) => b.score > a.score ? b : a).path
}

export async function readByLanguage<R extends Reading>(o: Span & {
  /** lo que el detector tomó como voz */
  speech: Span[]
  /** el idioma elegido; ninguno: los que se oigan */
  main?: string
  spoken: Spoken
  listen(start: number, end: number): Promise<Heard>
  /** `language` puede traer varios separados por coma: se escribe en el que mejor se oye */
  read(start: number, end: number, language: string): Promise<R>
}): Promise<{ parts: Part<R>[]; spoken: Spoken }> {
  const done = new Map<string, R>()
  const read = async (start: number, end: number, language: string) => {
    const at = `${start} ${end} `
    let reading = done.get(at + language)
    if (!reading) {
      reading = await o.read(start, end, language)
      done.set(at + language, reading)
      if (reading.language) done.set(at + reading.language, reading)
    }
    return reading
  }

  const before = knownLanguages(o.spoken, o.main)
  const edges = [o.start, ...pauses(o.speech), o.end]
  const pieces: Array<Span & { heard: Heard; seconds: number }> = []
  for (let i = 1; i < edges.length; i++) {
    const start = edges[i - 1], end = edges[i]
    // un recorte sin pausas se lee de una vez, y esa lectura ya dice qué se oye
    const heard = edges.length === 2 ? (await read(start, end, before.join(',') || 'auto')).heard ?? [] : await o.listen(start, end)
    pieces.push({ start, end, heard, seconds: seconds(o.speech, start, end) })
  }

  const clear: Spoken = {}
  for (const { start, end, heard, seconds } of pieces) {
    const top = heard.find(h => h.language !== 'none')
    if (!top || top.probability < CLEAR_P || seconds < CLEAR_S || before.includes(top.language)) continue
    const reading = await read(start, end, top.language)
    if (!reads(reading, seconds) || (o.main && sureness(await read(start, end, o.main)) >= sureness(reading))) continue
    clear[top.language] = (clear[top.language] ?? 0) + seconds
  }
  const spoken = { ...o.spoken }
  for (const language of new Set([...Object.keys(spoken), ...Object.keys(clear)])) {
    // un idioma que no se vuelve a oír se olvida: era un ruido o una cita
    if (!before.includes(language)) spoken[language] = clear[language] ? (spoken[language] ?? 0) + clear[language] : spoken[language] / 2
  }

  // lo que se oyó claro acá vale para este recorte aunque sea una frase suelta: en el otro idioma saldría inventada
  const languages = [...new Set([...knownLanguages(spoken, o.main), ...Object.keys(clear)])]
  if (!languages.length) {
    const reading = await read(o.start, o.end, 'auto')
    return { parts: [{ start: o.start, end: o.end, language: reading.language ?? 'auto', reading }], spoken }
  }
  const parts: Part<R>[] = []
  const path = follow(pieces, languages)
  for (let i = 0, last = 0; i < pieces.length; i = last + 1) {
    last = i
    while (path[last + 1] === path[i]) last++
    const { start } = pieces[i], { end } = pieces[last]
    let best: Part<R> = { start, end, language: path[i], reading: await read(start, end, path[i]) }
    if (seconds(o.speech, start, end) < SHORT_S) {
      for (const language of languages) {
        const reading = await read(start, end, language)
        if (sureness(reading) > sureness(best.reading)) best = { start, end, language, reading }
      }
    }
    // se quedó repitiendo: tramo por tramo aparece el resto de lo que se dijo
    if (!best.reading.looped || last === i) parts.push(best)
    else for (const p of pieces.slice(i, last + 1)) parts.push({ start: p.start, end: p.end, language: best.language, reading: await read(p.start, p.end, best.language) })
  }
  return { parts, spoken }
}
