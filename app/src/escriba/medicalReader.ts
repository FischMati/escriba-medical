// Imported only by Yogurt's index in Medical. Its fast reader sends a WAV
// without a language. Qwen also needs the meeting's current language, including
// overrides for a saved recording. Keep it local to this transcriber.
import { createTranscriber as original } from '../main/yogurt/transcribe'
export * from '../main/yogurt/transcribe'

export function createTranscriber(options: Parameters<typeof original>[0]) {
  const send = options.fetchFn ?? fetch
  const read = original({
    ...options,
    // Do not plant the names of attendees in the acoustic model. Attribution
    // and spelling still have the participant list after recognition.
    fetchFn: (url, init) => {
      const body = init?.body
      if (body instanceof FormData) {
        body.delete('prompt')
        if (!body.has('response_format') && !body.has('language')) body.set('language', options.language?.() ?? 'auto')
      }
      return send(url, { ...init, redirect: 'error' })
    },
  })
  const transcribe: ReturnType<typeof original> = async (chunk, opt) => {
    const lines = await read(chunk, opt)
    // A Qwen pass has one measured speech interval, not word alignment.
    for (const line of lines) {
      if (line.words?.every(w => w.startMs === line.startMs && w.endMs === line.endMs)) delete line.words
    }
    return lines
  }
  return transcribe
}
