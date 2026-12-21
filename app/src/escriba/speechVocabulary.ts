import { meetingWords as allWords, type MeetingWords } from '../main/vocab'
export { respell, whisperPrompt } from '../main/vocab'

// A spoken title can be mistaken for a prompt echo. Fuzzy matching each
// word in custom phrases can also turn "afebril" into "febril". Give both
// stages the same limited context without changing any saved settings.
export function meetingWords(...args: Parameters<typeof allWords>): MeetingWords {
  const { names, companies } = allWords(...args)
  return { title: '', names, companies }
}
