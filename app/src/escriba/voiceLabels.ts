import { AUDIO_SPEAKER } from '../shared/audioUpload'

/** Internal labels are never people's names. Ask before allowing a transcript. */
export function needsVoiceName(label: string) {
  return label === AUDIO_SPEAKER ||
    /^(?:voz(?: \w+)?(?: \(por contrastar\))?|persona \d+|speaker[ _-]?\d+|them|me|mic|yo|micrófono|sin identificar|varias voces|voces superpuestas|quien grabó|por revisar|a revisar|audio)$/iu.test(label.trim())
}

export const voiceLabel = (value?: string | null) => value === AUDIO_SPEAKER ? 'Audio'
  : /^(me|mic|yo)$/i.test(value ?? '') ? 'Micrófono' : value || 'Sin identificar'
