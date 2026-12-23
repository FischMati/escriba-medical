import { garbageSignal } from '../main/yogurt/parakeet'

/**
 * Qwen3-ASR escribe cada recorte en un solo idioma. Cuando en el mismo recorte se hablan dos, uno sale traducido o
 * inventado. Acá se decide dónde cambia el idioma y en cuál se lee cada parte.
 *
 * El modelo dice qué idioma oye en cada tramo entre pausas. En un tramo corto o con ruido se equivoca seguido, casi
 * siempre a favor del chino. Por eso solo cuentan los idiomas ya conocidos en la reunión, que son el elegido y los que
 * se hablaron un rato, y los que en ese recorte se oyen con claridad. Lo demás se lee como sus vecinos, y si todo quedó
 * en un idioma el recorte no se corta.
 *
 * Una persona también puede pasar de un idioma a otro sin hacer una pausa. Cuando una frase empieza o termina sonando a
 * otro de los idiomas de la reunión, se busca adentro dónde cambia.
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
/** `seconds`: cuánta voz tiene */
type Piece = { heard: Heard; seconds: number }
/** `split`: salió de partir una frase que cambia de idioma sin hacer una pausa */
type Turn = Span & { language: string; split?: true }
/** un recorte de la reunión y el motor que lo lee */
export type Clip<R = Reading> = Span & {
  /** el audio, desde `start` */
  pcm: Float32Array
  /** lo que el detector tomó como voz */
  speech: Span[]
  /** el idioma elegido; ninguno: los que se oigan */
  main?: string
  spoken: Spoken
  /** la computadora va justa: no se busca un cambio de idioma dentro de cada frase */
  hurry?: boolean
  listen(start: number, end: number): Promise<Heard>
  /** `language` puede traer varios separados por coma: se escribe en el que mejor se oye */
  read(start: number, end: number, language: string): Promise<R>
}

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
/** una frase así de larga puede cambiar de idioma sin hacer una pausa */
const LONG = 2.4 * RATE
/** se la oye de a ventanas: cuánto dura cada una y cada cuánto empieza otra */
const WINDOW = 1.6 * RATE, STEP = 0.4 * RATE
/** si empieza y termina en su idioma con esta certeza, no se busca un cambio en el medio */
const EDGE_P = 0.9
/** el corte va en uno de los momentos más callados que haya así de cerca, el que mejor separe lo que se oye de cada lado */
const NEAR = 0.8 * RATE, SIDE = 1 * RATE, QUIET = 0.06 * RATE, APART = 0.12 * RATE, CUTS = 6

const sureness = (logprobs: number[] = []): number => logprobs.length ? logprobs.reduce((n, p) => n + p, 0) / logprobs.length : -Infinity
const chance = (heard: Heard, language: string): number => heard.find(h => h.language === language)?.probability ?? 0
const evidence = (heard: Heard, language: string): number => Math.log(Math.max(chance(heard, language), FLOOR))
const voiced = (speech: Span[], from: number, to: number): number =>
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
  if (pieces.length > 1 && tail!.end - tail!.start < MIN_PIECE) pieces.pop()
  return pieces.slice(1).map((piece, i) => Math.round((pieces[i].end + piece.start) / 2))
}

/** el idioma de cada tramo: cambia cuando se oye otro con claridad, no por una palabra dudosa */
export function follow(pieces: Piece[], languages: string[]): string[] {
  let paths = languages.map(language => ({ language, score: 0, path: [] as string[] }))
  for (const { heard, seconds } of pieces) {
    paths = languages.map(language => {
      const arriving = (p: typeof paths[number]) => p.score - (p.language === language ? 0 : SWITCH)
      const from = paths.reduce((a, b) => arriving(b) > arriving(a) ? b : a)
      return { language, path: [...from.path, language], score: arriving(from) + Math.min(1, seconds) * evidence(heard, language) }
    })
  }
  return paths.reduce((a, b) => b.score > a.score ? b : a).path
}

/** los momentos más callados cerca de uno, del más callado al menos */
function quietest({ start, pcm }: Clip, near: number): number[] {
  const moments: Array<{ at: number; energy: number }> = []
  for (let from = Math.max(0, near - NEAR - start); from + QUIET <= Math.min(pcm.length, near + NEAR - start); from += QUIET / 3) {
    moments.push({ at: start + from + QUIET / 2, energy: pcm.subarray(from, from + QUIET).reduce((n, x) => n + x * x, 0) })
  }
  const cuts: number[] = []
  for (const { at } of moments.sort((a, b) => a.energy - b.energy)) {
    if (cuts.length < CUTS && cuts.every(cut => Math.abs(cut - at) >= APART)) cuts.push(at)
  }
  return cuts
}

/** no se lee dos veces lo mismo. Lo pedido en varios idiomas vale también para el idioma en que salió */
function once<R extends Reading>(read: Clip<R>['read']): Clip<R>['read'] {
  const done = new Map<string, R>()
  return async (start, end, language) => {
    const at = `${start} ${end} `
    let reading = done.get(at + language)
    if (!reading) {
      reading = await read(start, end, language)
      done.set(at + language, reading)
      if (reading.language) done.set(at + reading.language, reading)
    }
    return reading
  }
}

/** qué se oye en cada tramo entre pausas */
async function hearPieces(clip: Clip, known: string[]): Promise<Array<Span & Piece>> {
  const edges = [clip.start, ...pauses(clip.speech), clip.end]
  const pieces: Array<Span & Piece> = []
  for (let i = 1; i < edges.length; i++) {
    const start = edges[i - 1], end = edges[i]
    // un recorte sin pausas se lee de una vez, y esa lectura ya dice qué se oye
    const heard = edges.length === 2 ? (await clip.read(start, end, known.join(',') || 'auto')).heard ?? [] : await clip.listen(start, end)
    pieces.push({ start, end, heard, seconds: voiced(clip.speech, start, end) })
  }
  return pieces
}

/** los idiomas que se oyen con claridad y no se conocían: así se tienen que leer bien, y mejor que en el elegido */
async function clearLanguages(clip: Clip, pieces: Array<Span & Piece>, known: string[]): Promise<Spoken> {
  const clear: Spoken = {}
  for (const { start, end, heard, seconds } of pieces) {
    const top = heard.find(h => h.language !== 'none')
    if (!top || top.probability < CLEAR_P || seconds < CLEAR_S || known.includes(top.language)) continue
    const { looped, logprobs = [] } = await clip.read(start, end, top.language)
    if (looped || garbageSignal(logprobs.map(logprob => ({ text: '', start: 0, end: 0, logprob })), seconds).flagged) continue
    if (clip.main && sureness((await clip.read(start, end, clip.main)).logprobs) >= sureness(logprobs)) continue
    clear[top.language] = (clear[top.language] ?? 0) + seconds
  }
  return clear
}

/** suma lo que se oyó. Un idioma que no se vuelve a oír se olvida: era un ruido o una cita */
function remember(before: Spoken, clear: Spoken, known: string[]): Spoken {
  const spoken = { ...before }
  for (const language in before) if (!clear[language] && !known.includes(language)) spoken[language] /= 2
  for (const language in clear) spoken[language] = (before[language] ?? 0) + clear[language]
  return spoken
}

/** dónde termina un idioma y empieza el otro, sabiendo más o menos cuándo */
async function cutAround(clip: Clip, { start, end }: Span, when: number, before: string, after: string): Promise<number> {
  let cut = when, best = -Infinity
  for (const at of quietest(clip, when)) {
    const left = await clip.listen(Math.max(start, at - SIDE), at), right = await clip.listen(at, Math.min(end, at + SIDE))
    const apart = evidence(left, before) + evidence(right, after)
    if (apart > best) { best = apart; cut = at }
  }
  return cut
}

/** los idiomas que se oyen adentro de una frase, uno atrás del otro */
async function turnsInside(clip: Clip, phrase: Turn, languages: string[]): Promise<Turn[]> {
  const window = async (at: number) => ({ at, seconds: 1, heard: await clip.listen(at, at + WINDOW) })
  const first = await window(phrase.start), last = await window(phrase.end - WINDOW)
  if ([first, last].every(edge => chance(edge.heard, phrase.language) >= EDGE_P)) return [phrase]
  const windows = [first]
  for (let at = first.at + STEP; at < last.at; at += STEP) windows.push(await window(at))
  windows.push(last)

  const path = follow(windows, languages)
  const turns: Turn[] = [{ ...phrase, language: path[0], split: true }]
  for (let i = 1; i < path.length; i++) {
    if (path[i] === path[i - 1]) continue
    const cut = await cutAround(clip, phrase, (windows[i - 1].at + windows[i].at + WINDOW) / 2, path[i - 1], path[i])
    turns.at(-1)!.end = cut
    turns.push({ start: cut, end: phrase.end, language: path[i], split: true })
  }
  return turns
}

/** una frase que cambia de idioma sin hacer una pausa, partida donde cambia. Vale si así se lee al menos con la misma seguridad */
async function splitPhrase(clip: Clip, phrase: Turn, languages: string[]): Promise<Turn[]> {
  if (clip.hurry || languages.length < 2 || phrase.end - phrase.start < LONG) return [phrase]
  const turns = await turnsInside(clip, phrase, languages)
  if (turns.length === 1 || turns.some(turn => turn.end - turn.start < MIN_PIECE)) return [phrase]
  const logprobs: number[] = []
  for (const turn of turns) logprobs.push(...(await clip.read(turn.start, turn.end, turn.language)).logprobs ?? [])
  const whole = await clip.read(phrase.start, phrase.end, phrase.language)
  return sureness(logprobs) >= sureness(whole.logprobs) ? turns : [phrase]
}

/** los tramos seguidos en un mismo idioma */
function runsOf(turns: Turn[]): Turn[][] {
  const runs: Turn[][] = []
  for (const turn of turns) {
    const run = runs.at(-1)
    if (run?.[0].language === turn.language) run.push(turn)
    else runs.push([turn])
  }
  return runs
}

async function readRun<R extends Reading>(clip: Clip<R>, run: Turn[], languages: string[]): Promise<Part<R>[]> {
  const readIn = async (language: string, { start, end }: Span): Promise<Part<R>> =>
    ({ start, end, language, reading: await clip.read(start, end, language) })
  const whole = { start: run[0].start, end: run.at(-1)!.end }
  let best = await readIn(run[0].language, whole)
  if (voiced(clip.speech, whole.start, whole.end) < SHORT_S && !run.some(turn => turn.split)) {
    for (const language of languages) {
      const other = await readIn(language, whole)
      if (sureness(other.reading.logprobs) > sureness(best.reading.logprobs)) best = other
    }
  }
  if (!best.reading.looped) return [best]
  // se quedó repitiendo: tramo por tramo aparece el resto de lo que se dijo
  const parts: Part<R>[] = []
  for (const turn of run) parts.push(await readIn(best.language, turn))
  return parts
}

export async function readByLanguage<R extends Reading>(o: Clip<R>): Promise<{ parts: Part<R>[]; spoken: Spoken }> {
  const clip = { ...o, read: once(o.read) }
  const known = knownLanguages(o.spoken, o.main)
  const pieces = await hearPieces(clip, known)
  const clear = await clearLanguages(clip, pieces, known)
  const spoken = remember(o.spoken, clear, known)

  // lo que se oyó claro acá vale para este recorte aunque sea una frase suelta: en el otro idioma saldría inventada
  const languages = [...new Set([...knownLanguages(spoken, o.main), ...Object.keys(clear)])]
  if (!languages.length) {
    const { start, end } = o, reading = await clip.read(start, end, 'auto')
    return { parts: [{ start, end, language: reading.language ?? 'auto', reading }], spoken }
  }

  const path = follow(pieces, languages)
  const turns: Turn[] = []
  for (const [i, { start, end }] of pieces.entries()) turns.push(...await splitPhrase(clip, { start, end, language: path[i] }, languages))
  const parts: Part<R>[] = []
  for (const run of runsOf(turns)) parts.push(...await readRun(clip, run, languages))
  return { parts, spoken }
}
