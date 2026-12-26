import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTranscriber } from '../../src/escriba/medicalReader'
import { qwenServer } from '../../src/escriba/qwenServer'
import { follow, pauses, readByLanguage, type Span, type Spoken } from '../../src/escriba/spokenLanguages'
import type { Qwen3TranscribeOpts, Qwen3TranscriptResult } from '../../src/escriba/bridge'

const S = 16_000
const dispose: Array<() => void> = []
afterEach(() => { for (const fn of dispose.splice(0)) fn() })

/** Un audio inventado: cada tramo dice en qué idioma está y con cuánta certeza lo oye el modelo. */
type Piece = { to: number; language: string; sure?: number }
/** El modelo lee bien en el idioma del tramo, y duda en cualquier otro. */
function model(pieces: Piece[]) {
  const at = (second: number) => pieces.find(p => second < p.to) ?? pieces.at(-1)!
  const calls: string[] = []
  const heard = (from: number, to: number) => {
    const { language, sure = 1 } = at((from + to) / 2 / S)
    return [{ language, probability: sure }]
  }
  return {
    calls, heard,
    listen: async (from: number, to: number) => heard(from, to),
    read: async (from: number, to: number, asked: string) => {
      calls.push(`${from / S}-${to / S} ${asked}`)
      const said = at((from + to) / 2 / S), options = asked.split(',')
      const language = options.includes(said.language) || asked === 'auto' ? said.language : options[0]
      const logprob = language !== said.language ? -.6 : (said.sure ?? 1) >= .98 ? -.03 : -.4
      return { text: `${language} ${from / S}-${to / S}`, language, heard: heard(from, to), logprobs: Array(Math.ceil((to - from) / S * 3)).fill(logprob), looped: false, pieces: [] as string[], elapsedMs: 1, audioMs: 1 }
    },
  }
}
const speech = (...spans: Array<[number, number]>): Span[] => spans.map(([start, end]) => ({ start: start * S, end: end * S }))

describe('dónde se corta un recorte', () => {
  it('solo en las pausas que separan dos tramos con algo dicho', () => {
    expect(pauses(speech([0, 3], [3.5, 6]))).toEqual([3.25 * S])
    // una palabra suelta al principio o al final, y una pausa dentro de la frase
    expect(pauses(speech([0, .4], [1, 4], [4.05, 6], [7, 7.3]))).toEqual([])
    expect(pauses([])).toEqual([])
  })

  it('cambia de idioma cuando se oye otro, no por una palabra dudosa', () => {
    const piece = (language: string, probability: number, seconds = 2) => ({ heard: [{ language, probability }], seconds })
    expect(follow([piece('es', 1), piece('en', 1), piece('es', 1)], ['es', 'en'])).toEqual(['es', 'en', 'es'])
    expect(follow([piece('es', 1), piece('en', .9, .4), piece('es', 1)], ['es', 'en'])).toEqual(['es', 'es', 'es'])
    expect(follow([piece('zh', 1), piece('none', 1)], ['es', 'en'])).toEqual(['es', 'es'])
  })
})

describe('en qué idioma se lee', () => {
  const meeting = (m: ReturnType<typeof model>, spans: Span[], spoken: Spoken = {}, main: string | undefined = 'es', more: { pcm?: Float32Array; hurry?: boolean } = {}) =>
    readByLanguage({ start: 0, end: spans.at(-1)!.end, pcm: new Float32Array(spans.at(-1)!.end), speech: spans, main, spoken, listen: m.listen, read: m.read, ...more })

  it('un ruido que suena a otro idioma no corta ni cambia una reunión en español', async () => {
    const m = model([{ to: 5, language: 'es' }, { to: 8, language: 'zh', sure: .95 }, { to: 14, language: 'es' }])
    const { parts, spoken } = await meeting(m, speech([0, 4.8], [5.2, 7.8], [8.2, 14]))
    expect(parts.map(p => p.reading.text)).toEqual(['es 0-14'])
    expect(m.calls).toEqual(['0-14 es'])
    expect(spoken).toEqual({})
  })

  it('aprende el segundo idioma en el mismo recorte y lee cada parte en el suyo', async () => {
    const m = model([{ to: 4, language: 'es' }, { to: 10, language: 'en' }, { to: 14, language: 'es' }])
    const { parts, spoken } = await meeting(m, speech([0, 3.8], [4.2, 9.8], [10.2, 14]))
    expect(parts.map(p => p.reading.text)).toEqual(['es 0-4', 'en 4-10', 'es 10-14'])
    expect(spoken.en).toBeCloseTo(5.6)
  })

  it('una frase suelta queda en el idioma en que se dijo, y ese idioma se olvida si no se repite', async () => {
    const m = model([{ to: 6, language: 'es' }, { to: 8.6, language: 'en' }, { to: 14, language: 'es' }])
    const first = await meeting(m, speech([0, 5.8], [6.2, 8.4], [8.8, 14]))
    expect(first.parts.map(p => p.reading.text)).toEqual(['es 0-6', 'en 6-8.6', 'es 8.6-14'])
    expect(first.spoken.en).toBeCloseTo(2.2)
    // un tramo sin otro idioma claro se lee como siempre
    const later = await meeting(model([{ to: 9, language: 'es' }]), speech([0, 9]), first.spoken)
    expect(later.parts.map(p => p.reading.language)).toEqual(['es'])
    expect(later.spoken.en).toBeCloseTo(1.1)
    const again = await meeting(model([{ to: 2.5, language: 'en' }]), speech([0, 2.5]), first.spoken)
    expect(again.spoken.en).toBeCloseTo(4.7)
  })

  it('un recorte sin pausas se lee una sola vez, en el idioma conocido que mejor se oye', async () => {
    const m = model([{ to: 9, language: 'en' }])
    const { parts } = await meeting(m, speech([0, 9]), { en: 30 })
    expect(parts.map(p => p.reading.language)).toEqual(['en'])
    expect(m.calls).toEqual(['0-9 es,en'])
  })

  it('una respuesta corta se lee en cada idioma conocido y queda la más segura', async () => {
    const m = model([{ to: 1, language: 'es' }])
    m.read = vi.fn(async (_from, _to, language) => ({ text: language, language: language === 'es' ? 'es' : 'en', heard: [{ language: 'en', probability: .9 }], logprobs: [language === 'es' ? -.05 : -.5], looped: false, pieces: [], elapsedMs: 1, audioMs: 1 }))
    const { parts } = await meeting(m, speech([0, 1]), { en: 30 })
    expect(parts.map(p => p.reading.text)).toEqual(['es'])
  })

  it('una frase que cambia de idioma sin hacer una pausa se parte donde cambia', async () => {
    const m = model([{ to: 2.6, language: 'es' }, { to: 7, language: 'en' }])
    // el momento más callado de alrededor es el que separa las dos partes
    const pcm = new Float32Array(7 * S).fill(.1).fill(0, 2.57 * S, 2.63 * S)
    const { parts } = await meeting(m, speech([0, 7]), { en: 30 }, 'es', { pcm })
    expect(parts.map(p => [p.reading.language, +(p.start / S).toFixed(1), +(p.end / S).toFixed(1)])).toEqual([['es', 0, 2.6], ['en', 2.6, 7]])
    // sin tiempo de sobra, o si en la reunión se habla un solo idioma, la frase queda entera
    for (const [spoken, hurry] of [[{ en: 30 }, true], [{}, false]] as const) {
      expect((await meeting(model([{ to: 2.6, language: 'es' }, { to: 7, language: 'en', sure: .9 }]), speech([0, 7]), spoken, 'es', { pcm, hurry })).parts).toHaveLength(1)
    }
  })

  it('no parte una frase por un final dudoso, y si empieza y termina en su idioma no busca más', async () => {
    const doubtful = await meeting(model([{ to: 6, language: 'es' }, { to: 8, language: 'en', sure: .95 }]), speech([0, 8]), { en: 30 })
    expect(doubtful.parts.map(p => p.reading.text)).toEqual(['es 0-8'])
    const m = model([{ to: 8, language: 'es' }]), listen = vi.fn(m.listen)
    await meeting({ ...m, listen }, speech([0, 8]), { en: 30 })
    expect(listen.mock.calls).toEqual([[0, 1.6 * S], [6.4 * S, 8 * S]])
  })

  it('si el modelo se queda repitiendo, lee tramo por tramo', async () => {
    const m = model([{ to: 9, language: 'es' }])
    const read = m.read
    m.read = async (from, to, language) => ({ ...await read(from, to, language), looped: to - from > 6 * S })
    const { parts } = await meeting(m, speech([0, 4], [5, 9]))
    expect(parts.map(p => p.reading.text)).toEqual(['es 0-4.5', 'es 4.5-9'])
  })

  it('sin idioma elegido sigue al que se oye', async () => {
    const m = model([{ to: 7, language: 'pt' }])
    const { parts, spoken } = await meeting(m, speech([0, 7]), {}, '')
    expect(parts.map(p => p.reading.language)).toEqual(['pt'])
    expect(spoken).toEqual({ pt: 7 })
  })
})

describe('durante una reunión', () => {
  /** Qwen por la conexión local de siempre, con el lector que usa Medical y un Whisper de respaldo inventado. */
  function connect(pieces: Piece[], spans: Span[]) {
    const m = model(pieces)
    let offset = 0
    const infer = vi.fn(async ({ pcm, language, maxTokens }: Qwen3TranscribeOpts): Promise<Qwen3TranscriptResult> => {
      // el valor de cada muestra es el segundo al que pertenece
      const from = Math.round(pcm[0] * 100) * S, to = from + pcm.length
      if (!maxTokens) return { text: '', pieces: [], logprobs: [], language: '', heard: m.heard(from, to), looped: false, elapsedMs: 1, audioMs: 1 }
      const r = await m.read(from, to, language)
      return { ...r, text: r.language, pieces: [r.language, ...r.logprobs.slice(1).map(() => '')] }
    })
    const server = qwenServer(infer, async () => spans)
    dispose.push(server.kill)
    const whisper = vi.fn(async (_: FormData) => Response.json({ segments: [{ start: 0, end: 1, text: ' Otra lectura.', avg_logprob: -.1 }] }))
    const onLanguage = vi.fn()
    const meeting = () => createTranscriber({
      url: async () => 'http://127.0.0.1:1', parakeet: { url: server.url }, language: () => 'es', onLanguage,
      fetchFn: async (url, init) => String(url).startsWith('http://127.0.0.1:1/') ? whisper(init!.body as FormData) : fetch(url, init),
    })
    const chunk = (track: 'me' | 'them') => {
      const seconds = pieces.at(-1)!.to
      return { track, startMs: offset += 20_000, clearMs: seconds * 900, samples: Float32Array.from({ length: seconds * S }, (_, i) => Math.floor(i / S) / 100) }
    }
    return { meeting, chunk, infer, whisper, onLanguage }
  }

  it('cada parte lleva sus tiempos, lo aprendido vale para los dos lados y otra reunión empieza de cero', async () => {
    const { meeting, chunk, infer, onLanguage } = connect([{ to: 6, language: 'en' }, { to: 12, language: 'es' }], speech([0, 5], [7, 12]))
    const read = meeting()
    const lines = await read(chunk('them'))
    expect(lines).toEqual([
      { track: 'them', startMs: 20_000, endMs: 25_000, text: 'en' },
      { track: 'them', startMs: 27_000, endMs: 32_000, text: 'es' },
    ])
    expect(onLanguage).toHaveBeenCalledWith('them', 'english', 0, true)
    infer.mockClear()
    await read(chunk('me'), { partial: true })
    expect(infer.mock.calls.map(([c]) => [c.language, c.maxTokens])).toEqual([['es,en', 192]])
    infer.mockClear()
    await meeting()(chunk('me'), { partial: true })
    expect(infer.mock.calls.map(([c]) => c.language)).toEqual(['es'])
  })

  /** Un Qwen que contesta cuando se le dice, para cruzar las lecturas de los dos lados. */
  function crossed() {
    const waiting: Array<{ sent: Spoken; answer: (spoken: Spoken) => void }> = []
    const read = createTranscriber({
      url: async () => 'http://127.0.0.1:1', parakeet: { url: async () => 'http://127.0.0.1:2' }, language: () => 'es',
      fetchFn: (_url, init) => new Promise(resolve => waiting.push({
        sent: JSON.parse(String((init!.body as FormData).get('spoken'))),
        answer: spoken => resolve(Response.json({ text: '', tokens: [], spoken, languages: ['es', 'en'] })),
      })),
    })
    const ask = async (track: 'me' | 'them') => {
      const at = waiting.length
      const done = read({ track, startMs: at * 20_000, clearMs: 8000, samples: new Float32Array(9 * S) })
      await vi.waitFor(() => expect(waiting).toHaveLength(at + 1))
      return { sent: waiting[at].sent, answer: async (spoken: Spoken) => { waiting[at].answer(spoken); await done } }
    }
    /** las dos lecturas salen sabiendo lo mismo y contestan una después de la otra */
    return async (before: Spoken, first: Spoken, second: Spoken) => {
      await (await ask('me')).answer(before)
      const me = await ask('me'), them = await ask('them')
      expect([me.sent, them.sent]).toEqual([before, before])
      await me.answer(first)
      await them.answer(second)
      return (await ask('me')).sent
    }
  }

  it('suma lo que oyó cada lado aunque se lean a la vez', async () => {
    expect(await crossed()({}, { en: 2 }, { en: 2 })).toEqual({ en: 4 })
    expect(await crossed()({}, { en: 2 }, {})).toEqual({ en: 2 })
    expect(await crossed()({}, {}, { en: 2 })).toEqual({ en: 2 })
    expect(await crossed()({}, { en: 2 }, { pt: 2.5 })).toEqual({ en: 2, pt: 2.5 })
  })

  it('un idioma que no vuelve a oír ninguno de los dos lados se sigue olvidando, y uno conocido no', async () => {
    expect(await crossed()({ en: 2 }, { en: 1 }, { en: 1 })).toEqual({ en: .5 })
    // uno lo oye de nuevo y el otro no: da lo mismo cuál contesta primero, ya se lo conoce
    expect((await crossed()({ en: 2 }, { en: 4 }, { en: 1 })).en).toBe(4)
    expect((await crossed()({ en: 2 }, { en: 1 }, { en: 4 })).en).toBe(3)
    expect(await crossed()({ en: 8 }, { en: 8 }, { en: 8 })).toEqual({ en: 8 })
  })

  it('las dos partes de una frase sin pausa no comparten el mismo tiempo', async () => {
    const { meeting, chunk } = connect([{ to: 4, language: 'es' }, { to: 9, language: 'en' }], speech([0, 9]))
    const read = meeting()
    // todo el audio es del segundo 5: una frase entera en inglés, para que la reunión lo conozca
    await read({ ...chunk('them'), samples: new Float32Array(9 * S).fill(.05) })
    const lines = await read(chunk('them'))
    expect(lines.map(line => line.text)).toEqual(['es', 'en'])
    expect(lines[0].endMs).toBe(lines[1].startMs)
    expect([lines[0].startMs, lines[1].endMs]).toEqual([40_000, 49_000])
  })

  it('lo que suena a otro idioma en una pausa no hace perder lo que se dijo alrededor', async () => {
    const spans = speech([0, 5])
    const { meeting, chunk, whisper } = connect([{ to: 5, language: 'es' }, { to: 8.5, language: 'en' }, { to: 14, language: 'es' }], spans)
    const read = meeting()
    // todo el audio es del segundo 5: una frase en inglés, para que la reunión lo conozca
    await read({ ...chunk('them'), clearMs: 4500, samples: new Float32Array(5 * S).fill(.05) })
    spans.splice(0, 1, ...speech([0, 4], [9, 14]))
    expect((await read(chunk('them'))).map(line => line.text)).toEqual(['es', 'es'])
    expect(whisper).not.toHaveBeenCalled()
  })

  it('no guarda nada donde el modelo no oye voz, ni en vivo ni al final', async () => {
    const { meeting, chunk, whisper } = connect([{ to: 3, language: 'none' }], speech([0, 1]))
    const read = meeting()
    expect(await read(chunk('me'), { partial: true })).toEqual([])
    expect(await read(chunk('me'))).toEqual([])
    expect(whisper).not.toHaveBeenCalled()
  })

  it('conserva los tiempos por palabra que da Whisper', async () => {
    const { meeting, chunk, infer, whisper } = connect([{ to: 9, language: 'es' }], speech([0, 9]))
    const words = [{ word: ' Otra', start: 0, end: .5 }, { word: ' lectura.', start: .5, end: 1 }]
    whisper.mockResolvedValue(Response.json({ segments: [{ start: 0, end: 1, text: ' Otra lectura.', words }] }))
    infer.mockRejectedValue(Error('sin motor'))
    const [line, ...rest] = await meeting()(chunk('them'))
    expect(rest).toEqual([])
    expect(line).toMatchObject({ text: 'Otra lectura.', words: [{ text: ' Otra' }, { text: ' lectura.' }] })
  })

  it('Whisper relee lo dudoso en el idioma en que se dijo', async () => {
    const { meeting, chunk, infer, whisper } = connect([{ to: 9, language: 'en' }], speech([0, 9]))
    const read = meeting()
    await read(chunk('them'))
    expect(whisper).not.toHaveBeenCalled()
    const sure = infer.getMockImplementation()!
    infer.mockImplementation(async input => { const r = await sure(input); return { ...r, logprobs: r.logprobs?.map(() => -.5) } })
    await read(chunk('them'))
    expect(whisper.mock.calls.map(([body]) => body.get('language'))).toEqual(['en'])
  })
})
