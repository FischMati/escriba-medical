/** An idle stream is still open until the recorder sends its signed close. */
export const incomingTranscriptOpen = (source?: string | null) => source === 'escriba-live' || source === 'escriba-idle'
