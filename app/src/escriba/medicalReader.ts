// Imported only by Yogurt's index in Medical. Its fast reader sends a WAV
// without a language. Qwen also needs the meeting's current language, including
// overrides for a saved recording. Keep it local to this transcriber.
import { AsyncLocalStorage } from 'node:async_hooks'
import { languageName } from '../main/yogurt/appleSpeech'
import { createTranscriber as original, type Line } from '../main/yogurt/transcribe'
import { knownLanguages, type Spoken } from './spokenLanguages'
export * from '../main/yogurt/transcribe'

/** The chunk a request belongs to. Yogurt's requests don't say, and both tracks may be read at once. */
type Current = {
  startMs: number
  partial: boolean
  /** what Qwen wrote it in */
  languages?: string[]
  /** when each part Qwen read starts, on meeting time */
  parts: Set<number>
}
/** What the local Qwen endpoint adds to the answers Yogurt knows. */
type Heard = { spoken?: Spoken; languages?: string[]; tokens?: Array<{ start: number }> }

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
    fetchFn: async (url, init) => {
      const chunk = current.getStore()
      const body = init?.body
      if (chunk && body instanceof FormData) {
        const picked = options.language?.()
        if (!body.has('response_format') && !body.has('language')) body.set('language', picked ?? 'auto')
        // Whisper reads what Qwen doubted in the language it was said in, not always the one picked.
        if (picked && chunk.languages?.length) body.set('language', chunk.languages.length === 1 ? chunk.languages[0] : 'auto')
        body.set('spoken', JSON.stringify(spoken))
        if (chunk.partial) body.set('partial', 'true')
      }
      const res = await send(url, { ...init, redirect: 'error' })
      if (!chunk || !res.ok) return res
      const heard = await res.clone().json() as Heard
      if (!heard.spoken) return res
      for (const { start } of heard.tokens ?? []) chunk.parts.add(Math.round(chunk.startMs + start * 1000))
      if (chunk.partial) return res
      chunk.languages = heard.languages
      // The other track may have learned a language meanwhile.
      const known = Object.fromEntries(knownLanguages(spoken).map(language => [language, spoken[language]]))
      spoken = { ...heard.spoken, ...known }
      return res
    },
  })
  const transcribe: ReturnType<typeof original> = (chunk, opt) => {
    const now: Current = { startMs: chunk.startMs, partial: !!opt?.partial, parts: new Set() }
    return current.run(now, async () => {
      const lines = await read(chunk, opt)
      // Apple's live words follow one language. Yogurt sets them aside once it is told of another. With no characters
      // to count, the notes stay in the language of the meeting.
      const picked = options.language?.()
      for (const language of now.languages ?? []) if (picked && language !== picked) options.onLanguage?.(chunk.track, languageName(language), 0, true)
      return lines.flatMap(line => byPart(line, now.parts))
    })
  }
  return transcribe
}
