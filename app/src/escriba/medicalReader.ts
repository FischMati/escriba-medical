// Imported only by Yogurt's index in Medical. Yogurt sends its fast reader a WAV
// without a language, and Whisper the one picked. Qwen hears the language of each
// part, so both are asked for the one that was spoken. Keep it local to this transcriber.
import { AsyncLocalStorage } from 'node:async_hooks'
import { languageName } from '../main/yogurt/appleSpeech'
import { parakeetSegments, type HeardSegment, type ParakeetToken } from '../main/yogurt/parakeet'
import { createTranscriber as original, isGarbled, type Line } from '../main/yogurt/transcribe'
import { knownLanguages, type Spoken } from './spokenLanguages'
export * from '../main/yogurt/transcribe'

/** The chunk a request belongs to. Yogurt's requests don't say, and both tracks may be read at once. */
type Current = {
  startMs: number
  partial: boolean
  /** what Qwen wrote of the finished chunk, as Whisper would answer it, and in which languages */
  own?: HeardSegment[]
  languages?: string[]
  /** the language Whisper heard, by name, where Qwen could not read */
  detected?: string
  /** when each part Qwen read starts, on meeting time */
  parts: Set<number>
}
/** What the local Qwen endpoint adds to the answers Yogurt knows, and the language Whisper heard. */
type Heard = { spoken?: Spoken; languages?: string[]; tokens?: ParakeetToken[]; detected_language?: string; language?: string }

/** Qwen gives one interval to each part it read, not one to each word. A line over two parts is two lines. */
function byPart({ words, ...line }: Line, parts: Set<number>): Line[] {
  if (!words?.length || !words.every(w => parts.has(w.startMs))) return [words ? { ...line, words } : line]
  const lines: Line[] = []
  for (const { text, startMs, endMs } of words) {
    const last = lines.at(-1)
    if (last?.startMs === startMs) last.text += text
    else lines.push({ ...line, text: text.trimStart(), startMs, endMs })
  }
  return lines
}

/** Whether Whisper lost its way in a chunk. That it wrote nothing is an answer: it heard no speech. */
const lost = async (res: Response): Promise<boolean> => {
  const text = ((await res.clone().json()) as { segments?: HeardSegment[] }).segments?.map(s => s.text).join('') ?? ''
  return !!text.trim() && isGarbled(text)
}

export function createTranscriber(options: Parameters<typeof original>[0]) {
  const send = options.fetchFn ?? fetch
  const current = new AsyncLocalStorage<Current>()
  /** the languages of this meeting besides the one picked, on either track (spokenLanguages.ts) */
  let spoken: Spoken = {}
  const read = original({
    ...options,
    // Do not plant the names of attendees in the acoustic model, nor drop a line that only says one as if it were an
    // echo of the prompt. Attribution and spelling still have the participant list after recognition.
    prompt: undefined,
    // With no language picked, Yogurt has its smallest Whisper hear it first and write the first lines. Qwen hears it
    // better: given any language of its fast reader, Yogurt goes straight to Qwen, which is asked for the real one below.
    language: () => options.language?.() ?? current.getStore()?.languages?.[0] ?? 'es',
    // The notes are written in the language picked or, with none, in the one most was said in. Apple's live words follow
    // one language, and Yogurt sets them aside once it is told of another.
    onLanguage: (track, given, chars, locked) => {
      const chunk = current.getStore(), picked = options.language?.()
      if (picked) {
        options.onLanguage?.(track, given, chars, locked)
        for (const language of knownLanguages(spoken)) if (language !== picked) options.onLanguage?.(track, languageName(language), 0, locked)
        return
      }
      const heard = chunk?.languages?.map(languageName) ?? [chunk?.detected ?? given]
      for (const language of heard) options.onLanguage?.(track, language, chars / heard.length, locked)
    },
    // Whisper reads again what Qwen doubted. If it can't start, the meeting is not paused over it: the empty address
    // fails below, where Qwen's own reading stays.
    url: () => options.url().catch(error => { if (current.getStore()?.own) return ''; throw error }),
    fetchFn: async (url, init) => {
      const chunk = current.getStore()
      const body = init?.body
      if (!chunk || !(body instanceof FormData)) return send(url, { ...init, redirect: 'error' })
      const picked = options.language?.()
      let languages = picked ? [picked] : []
      let own: Response | undefined
      if (options.parakeet && body.has('response_format')) {
        own = chunk.own && Response.json({ segments: chunk.own })
        // Without speech there is nothing to read again. Whisper writes in one language: of two, each stays as Qwen wrote it.
        if (own && chunk.languages?.length !== 1) return own
        languages = chunk.languages ?? knownLanguages(spoken, picked)
      }
      body.set('language', languages.length === 1 ? languages[0] : 'auto')
      body.set('spoken', JSON.stringify(spoken))
      if (chunk.partial) body.set('partial', 'true')
      let res: Response
      try {
        res = await send(url, { ...init, redirect: 'error' })
      } catch (error) {
        if (!own || options.signal?.aborted) throw error
        // Hung: Yogurt starts it again meanwhile, for the next doubt.
        if (error instanceof Error && error.name === 'TimeoutError') void options.recover?.('timeout', String(url).replace(/\/inference$/, ''))
        return own
      }
      if (own) return !res.ok || await lost(res) ? own : res
      if (!res.ok) return res
      const heard = await res.clone().json() as Heard
      if (!heard.spoken) { chunk.detected = heard.detected_language ?? heard.language; return res }
      for (const { start } of heard.tokens ?? []) chunk.parts.add(Math.round(chunk.startMs + start * 1000))
      if (chunk.partial) return res
      chunk.own = parakeetSegments(heard.tokens ?? [])
      chunk.languages = heard.languages
      // The other track may have learned a language meanwhile.
      const known = Object.fromEntries(knownLanguages(spoken).map(language => [language, spoken[language]]))
      spoken = { ...heard.spoken, ...known }
      return res
    },
  })
  const transcribe: ReturnType<typeof original> = (chunk, opt) => {
    const now: Current = { startMs: chunk.startMs, partial: !!opt?.partial, parts: new Set() }
    return current.run(now, async () => (await read(chunk, opt)).flatMap(line => byPart(line, now.parts)))
  }
  return transcribe
}
