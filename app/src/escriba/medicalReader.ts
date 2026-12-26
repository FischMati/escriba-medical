// Imported only by Yogurt's index in Medical. Yogurt sends its fast reader a WAV
// without a language, and Whisper the one picked. Qwen hears the language of each
// part, so both are asked for the one that was spoken. Keep it local to this transcriber.
import { AsyncLocalStorage } from 'node:async_hooks'
import { languageName } from '../main/yogurt/appleSpeech'
import { isSilenceGuess, isSubtitleCredit } from '../main/yogurt/hallucination'
import { createTranscriber as original, isGarbled, type Transcribe } from '../main/yogurt/transcribe'
import { GARBAGE_MIN_MS, parakeetSegments, type HeardSegment, type ParakeetToken } from './qwenLines'
import { knownLanguages, type Spoken } from './spokenLanguages'
export * from '../main/yogurt/transcribe'

/** The chunk a request belongs to. Yogurt's requests don't say, and both tracks may be read at once. */
type Current = {
  partial: boolean
  /** Yogurt doubts what was read in it. In a shorter one, it doubts that anyone spoke. */
  long: boolean
  /** what Qwen wrote of the finished chunk, as Whisper would answer it */
  own?: { segments: HeardSegment[]; languages: string[] }
  /** the language Whisper heard, by name, where Qwen could not read */
  detected?: string
}
/** What the local Qwen endpoint adds to the answers Yogurt knows, and the language Whisper heard. */
type Heard = { spoken?: Spoken; languages?: string[]; tokens?: ParakeetToken[]; detected_language?: string; language?: string }

export function createTranscriber(options: Parameters<typeof original>[0]): Transcribe {
  const send = options.fetchFn ?? fetch
  const current = new AsyncLocalStorage<Current>()
  /** the languages of this meeting besides the one picked, on either track (spokenLanguages.ts) */
  let spoken: Spoken = {}

  /** what an answer says of its chunk, and of the languages of the meeting. `sent`: what was known of them when it was asked */
  function learn(chunk: Current, heard: Heard, sent: Spoken): void {
    if (!heard.spoken) {
      chunk.detected = heard.detected_language ?? heard.language
      return
    }
    if (chunk.partial) return
    const { tokens = [], languages = [] } = heard
    chunk.own = { segments: parakeetSegments(tokens), languages }
    // El otro lado pudo contestar mientras tanto: a lo que hay ahora se le aplica lo que cambió esta respuesta, que es
    // sumar lo que oyó u olvidar a medias. Un idioma ya conocido queda como está.
    const known = knownLanguages(spoken), learned = { ...spoken }
    for (const [language, seconds] of Object.entries(heard.spoken)) {
      const before = sent[language] ?? 0, now = spoken[language] ?? 0
      if (!known.includes(language)) learned[language] = seconds < before ? now * (seconds / before) : seconds + (now - before)
    }
    spoken = learned
  }

  /** What Whisper makes of a chunk Qwen doubted. Nothing if it can't read it, or loses its way. */
  async function secondReading(chunk: Current, url: string, asked: Promise<Response>): Promise<Response | undefined> {
    const res = await asked.catch((error): undefined => {
      if (options.signal?.aborted) throw error
      // Hung: Yogurt starts it again meanwhile, for the next doubt.
      if (error instanceof Error && error.name === 'TimeoutError') void options.recover?.('timeout', url.replace(/\/inference$/, ''))
    })
    if (!res?.ok) return undefined
    const { segments = [] } = await res.clone().json() as { segments?: HeardSegment[] }
    const said = segments.map(s => s.text.trim()).filter(Boolean)
    // That it wrote nothing is an answer: it heard no speech. Not in a short chunk, where its detector misses words
    // right at the edges. Qwen's is the same one, with some silence around.
    if (!said.length) return chunk.long ? res : undefined
    // Over someone talking, a line from the subtitles it learned from is no reading.
    const madeUp = chunk.long && said.every(text => isSubtitleCredit(text) || isSilenceGuess(text))
    return madeUp || isGarbled(said.join(' ')) ? undefined : res
  }

  const read = original({
    ...options,
    // Do not plant the names of attendees in the acoustic model, nor drop a line that only says one as if it were an
    // echo of the prompt. Attribution and spelling still have the participant list after recognition.
    prompt: undefined,
    // With no language picked, Yogurt has its smallest Whisper hear it first and write the first lines. Qwen hears it
    // better: given any language of its fast reader, Yogurt goes straight to Qwen, which is asked for the real one below.
    language: () => options.language?.() ?? current.getStore()!.own?.languages[0] ?? 'es',
    // The notes are written in the language picked or, with none, in the one most was said in. Apple's live words follow
    // one language, and Yogurt sets them aside once it is told of another.
    onLanguage: (track, given, chars, locked) => {
      const { own, detected = given } = current.getStore()!, picked = options.language?.()
      if (picked) {
        options.onLanguage?.(track, given, chars, locked)
        for (const language of knownLanguages(spoken)) if (language !== picked) options.onLanguage?.(track, languageName(language), 0, locked)
        return
      }
      const heard = own ? own.languages.map(languageName) : [detected]
      for (const language of heard) options.onLanguage?.(track, language, chars / heard.length, locked)
    },
    // Whisper reads again what Qwen doubted. If it can't start, the meeting is not paused over it: the empty address
    // fails below, where Qwen's own reading stays.
    url: () => options.url().catch(error => { if (current.getStore()!.own) return ''; throw error }),
    fetchFn: async (url, init) => {
      const chunk = current.getStore()!, body = init!.body as FormData, picked = options.language?.()
      const toWhisper = options.parakeet && body.has('response_format'), own = toWhisper ? chunk.own : undefined
      // Without speech there is nothing to read again. Whisper writes in one language: of two, each stays as Qwen wrote it.
      if (own && own.languages.length !== 1) return Response.json(own)
      const languages = own?.languages ?? knownLanguages(toWhisper ? spoken : {}, picked)
      body.set('language', languages.length === 1 ? languages[0] : 'auto')
      const sent = spoken
      body.set('spoken', JSON.stringify(sent))
      if (chunk.partial) body.set('partial', 'true')
      const asked = send(url, { ...init, redirect: 'error' })
      if (own) return await secondReading(chunk, String(url), asked) ?? Response.json(own)
      const res = await asked
      if (res.ok) learn(chunk, await res.clone().json(), sent)
      return res
    },
  })
  return (chunk, opt) => current.run(
    { partial: !!opt?.partial, long: chunk.samples.length / 16 >= GARBAGE_MIN_MS }, () => read(chunk, opt))
}
