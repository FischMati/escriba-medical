// Parakeet times each word, so Yogurt writes a line per sentence. Qwen gives one interval to each part it read: that is
// the line. Its sentences, all with the same times, could not be told apart to hide an echo, to follow the player or to
// divide a session.
import { parakeetSegments as original, type HeardSegment, type ParakeetToken } from '../main/yogurt/parakeet'
export * from '../main/yogurt/parakeet'

export function parakeetSegments(tokens: ParakeetToken[]): HeardSegment[] {
  // Parakeet's pieces start each word with this mark, and Qwen's with a space.
  if (tokens.some(({ text }) => text.startsWith('▁'))) return original(tokens)
  const parts: HeardSegment[] = []
  for (const { text, start, end } of tokens) {
    const part = parts.at(-1)
    if (part?.start === start) part.text += text
    else parts.push({ start, end, text: ' ' + text.trimStart() })
  }
  return parts
}
