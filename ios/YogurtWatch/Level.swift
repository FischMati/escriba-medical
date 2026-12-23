import Foundation

/// desktop's recording wave (app/src/shared/speechWave.ts), so a voice moves the watch's bars the way it moves
/// desktop's: it opens when someone talks, 10 dB over the mic's own noise floor rather than at a fixed level a room can
/// reach, rises in 300 ms, falls in 520 ms, and its crest rolls one bar left every 180 ms while the voice lasts.
struct SpeechWave: Sendable {
    static let rise = 0.3, fall = 0.52, period = 0.9, hold = 0.3

    /// The wave at one moment: `drive` 0…1, and `phase`, the seconds it has spent in motion.
    struct State: Equatable, Sendable {
        var drive = 0.0, phase = 0.0

        /// drive, eased at both ends: what the bars and the orb show
        var energy: Double { drive * drive * (3 - 2 * drive) }
        /// the bars' opacity, 0.45 at rest
        var alpha: Double { 0.45 + 0.55 * energy }

        /// Five bar heights, from 0 (a resting stub) to 0.7 of their travel. Reduce Motion keeps the crest centred.
        func heights(reduced: Bool) -> [Double] {
            (0..<5).map { i in
                let angle = reduced ? Double(i - 2) / 5
                    : phase.truncatingRemainder(dividingBy: SpeechWave.period) / SpeechWave.period + Double(i - 4) / 5
                return 0.7 * energy * (0.11 + 0.89 * (1 + cos(2 * .pi * angle)) / 2)
            }
        }
    }

    private var last = State(), at = 0.0, speaking = false
    private var recent: [Double] = []

    /// The wave at `now`, carrying the last reading's rise or fall forward.
    func state(at now: TimeInterval) -> State {
        let elapsed = max(0, now - at)
        let rise = speaking ? min(elapsed, Self.hold) : 0
        let peak = min(1, last.drive + rise / Self.rise)
        let fall = min(elapsed - rise, peak * Self.fall)
        return State(drive: max(0, peak - (elapsed - rise) / Self.fall), phase: last.phase + rise + fall)
    }

    /// One mic reading in dBFS, about ten a second. Someone is talking at 10 dB over the floor (about 3x its
    /// loudness), and keeps talking down to 6 dB over it.
    mutating func hear(_ db: Double, at now: TimeInterval) {
        recent.append(db)
        if recent.count > 600 { recent.removeFirst() }
        // the quietest tenth over the last minute; none for the first five seconds, when the fixed levels alone apply
        let floor = recent.count < 50 ? -Double.infinity : recent.sorted()[recent.count / 10]
        let held = speaking && now - at <= Self.hold
        last = state(at: now)
        at = now
        speaking = db >= max(-44.4, floor + 10) || (held && db > max(-49.2, floor + 6))
    }
}
