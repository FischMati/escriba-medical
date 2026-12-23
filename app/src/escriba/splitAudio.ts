import type { Track } from '../main/capture'
import type { Store } from '../main/store'
import { loadEscribaBridge, type EscribaNativeBridge, type LegacyMeetingExport } from './bridge'

type Tracks = Partial<Record<Track, AsyncIterable<Float32Array>>>
type Cut = NonNullable<LegacyMeetingExport['cuts']>[number]

/**
 * Dividing a session moves its lines, not its audio: the first one's recording still holds the others, maybe another
 * patient's. What each cut took is read as silence, so whatever this session recorded after the split keeps its time and
 * its words.
 */
export function ownAudio(
  id: string, store: Pick<Store, 'db' | 'meeting' | 'segments'>, tracks: Tracks,
  bridge: Pick<EscribaNativeBridge, 'vaultExportLegacySessions'> = loadEscribaBridge(),
): Tracks {
  const session = (key: string) => bridge.vaultExportLegacySessions([key], true).find(m => m.id === key)
  // brought back from a backup, the vault no longer knows it
  const kept = store.db.prepare('SELECT cuts FROM medical_cuts WHERE meeting_id = ?').get(id)
  const cuts: Cut[] = session(id)?.cuts ?? JSON.parse(String(kept?.cuts ?? '[]'))
  if (!cuts.length) return tracks
  /** Where the lines that left end, those divided again since too. */
  const endOf = (cut: Cut): number => {
    const moved = session(cut.child)
    // Deleted. A failed reading keeps the transcript there is, a guess could bring its words back.
    if (!moved) throw new Error('No se sabe dónde termina la sesión separada.')
    return cut.offset + Math.max(0,
      ...moved.segments.filter(s => s.seq <= cut.last).map(s => s.endMs),
      ...(moved.cuts ?? []).filter(c => c.first <= cut.last).map(endOf))
  }
  const meeting = store.meeting(id), lines = store.segments(id)
  // Words nobody caught in the pause could be from either: each half stays with the line next to it.
  const startOf = (cut: Cut): number =>
    (Math.max(0, ...lines.filter(line => line.startMs <= cut.offset).map(line => Math.min(line.endMs, cut.offset))) + cut.offset) / 2
  /** Where this session goes on after a split that does not say it. */
  const resumedAfter = (cut: Cut): number => {
    // Cut off, a session has no end: only a split from before could have gone on without writing it down.
    if ((meeting?.endedAt ?? (cut.from == null ? Infinity : 0)) <= cut.at) return Infinity
    // Read again, from the first line it has after the split, if any. Read for the first time, lines may be missing.
    const after = meeting?.transcriptionAgain ? lines.filter(line => line.startMs > cut.offset).map(line => line.startMs) : []
    return after.length ? Math.min(...after) : endOf(cut)
  }
  const others = cuts.map(cut => ({ from: cut.from ?? startOf(cut), to: cut.to ?? resumedAfter(cut) }))

  async function* silenced(audio: AsyncIterable<Float32Array>) {
    let start = 0
    for await (const samples of audio) {
      const index = (ms: number) => Math.min(samples.length, Math.max(0, ms * 16 - start))
      for (const { from, to } of others) samples.fill(0, index(from), index(to))
      start += samples.length
      yield samples
    }
  }
  return Object.fromEntries(Object.entries(tracks).map(([track, audio]) => [track, silenced(audio)]))
}

/**
 * The second of a split has no audio, and if it goes on recording its file is silent up to there. Same for a session
 * whose recording was deleted. startMs says, once the tracks were read, where they start to sound: nothing can read the
 * lines from before again.
 */
export function soundStart(tracks: Tracks): { tracks: Tracks; startMs: () => number } {
  const quiet = new Map(Object.keys(tracks).map(track => [track, 0]))
  async function* listen(track: string, audio: AsyncIterable<Float32Array>) {
    let sounds = false
    for await (const samples of audio) {
      if (!sounds) {
        // the silence the recorder writes comes back from the encoder with a faint trace, quieter than any microphone
        const first = samples.findIndex(sample => Math.abs(sample) > 1e-4)
        sounds = first >= 0
        quiet.set(track, quiet.get(track)! + (sounds ? first : samples.length) / 16)
      }
      yield samples
    }
  }
  return {
    tracks: Object.fromEntries(Object.entries(tracks).map(([track, audio]) => [track, listen(track, audio)])),
    startMs: () => Math.min(...quiet.values()),
  }
}
