/**
 * On a new install the only whisper is the small one that hears languages; the bigger one is fetched when a language
 * Parakeet doesn't cover turns up. The meeting it turned up in was read by the small one meanwhile. Those meetings are
 * remembered here, and once the bigger whisper is in and the meeting has ended, each is read again from its recording
 * (the same way as Transcribe again), so its transcript ends up as good as it would have been.
 */
export function createRereads(d: {
  /** the meetings waiting, kept across restarts */
  load(): string[]
  save(ids: string[]): void
  /** the bigger whisper is downloaded and in use */
  ready(): boolean
  /** null: the meeting is gone. busy: still recording or being transcribed. audio: its recording is there to read */
  meeting(id: string): { busy: boolean; audio: boolean } | null
  /** read it again from its recording; false: not now */
  start(id: string): boolean | Promise<boolean>
}) {
  /** started here and not asked about yet */
  const started = new Set<string>()
  let running = false
  return {
    note(id: string) { const ids = d.load(); if (!ids.includes(id)) d.save([...ids, id]) },
    /** start what can be started now; called when the bigger whisper lands, when a meeting ends, and at start-up */
    async run() {
      if (running || !d.ready()) return
      running = true
      try {
        for (const id of d.load()) {
          const m = d.meeting(id)
          if (m?.busy) continue
          let done = !m || !m.audio
          if (!done) {
            try { done = await d.start(id) } catch (e) { console.error('reading a meeting again failed to start', id, e) }
            if (done) { started.add(id); console.info('ASR', `meeting ${id} was read by the small whisper while the bigger one downloaded: it is read again from its recording`) }
          }
          if (done) d.save(d.load().filter((x) => x !== id))
        }
      } finally { running = false }
    },
    /** was this meeting's new transcript one of these re-reads? (true once) */
    reread(id: string): boolean { return started.delete(id) },
  }
}
