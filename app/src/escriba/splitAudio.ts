import type { Track } from '../main/capture'
import { loadEscribaBridge, type EscribaNativeBridge, type LegacyMeetingExport } from './bridge'

type Tracks = Partial<Record<Track, AsyncIterable<Float32Array>>>
type Cut = NonNullable<LegacyMeetingExport['cuts']>[number]

/**
 * Dividing a session moves its lines, not its audio: the first one's recording still holds the others, maybe another
 * patient's. They are read as silence, so whatever this session recorded after the split keeps its time and its words.
 */
export function ownAudio(
  id: string, endedAt: number | null | undefined, tracks: Tracks,
  bridge: Pick<EscribaNativeBridge, 'vaultExportLegacySessions'> = loadEscribaBridge(),
): Tracks {
  const session = (key: string) => bridge.vaultExportLegacySessions([key], true).find(m => m.id === key)
  /** Where the lines that left end, those divided again since too. */
  const endOf = (cut: Cut): number => {
    const moved = session(cut.child)
    // Deleted. A failed reading keeps the transcript there is, a guess could bring its words back.
    if (!moved) throw new Error('No se sabe dónde termina la sesión separada.')
    return cut.offset + Math.max(0,
      ...moved.segments.filter(s => s.seq <= cut.last).map(s => s.endMs),
      ...(moved.cuts ?? []).filter(c => c.first <= cut.last).map(endOf))
  }
  const others = (session(id)?.cuts ?? []).map(cut => ({
    from: cut.offset, to: (endedAt ?? 0) > cut.at ? endOf(cut) : Infinity,
  }))
  if (!others.length) return tracks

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
