import SwiftUI

/// desktop's five-bar recording wave: it rolls while someone talks and settles to stubs when they stop. It draws
/// nothing without a wave: while paused the mic is off, so there are no waves to show.
struct LevelMeter: View {
    /// read each frame, so the wave never goes through the view's state; nil while paused
    let wave: (Date) -> SpeechWave.State?
    /// dimmed or in the background: no clock, so the bars rest
    let still: Bool
    let color: Color
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private let bar: CGFloat = 4
    private let gap: CGFloat = 4

    var body: some View {
        TimelineView(.animation(minimumInterval: reduceMotion ? 0.1 : nil, paused: still)) { context in
            Canvas { ctx, size in
                guard let wave = self.wave(context.date).map({ still ? SpeechWave.State() : $0 }) else { return }
                let width = 5 * bar + 4 * gap
                for (i, v) in wave.heights(reduced: reduceMotion).enumerated() {
                    let h = bar + CGFloat(v) * (size.height - bar)
                    let rect = CGRect(x: (size.width - width) / 2 + CGFloat(i) * (bar + gap), y: (size.height - h) / 2, width: bar, height: h)
                    ctx.fill(Path(roundedRect: rect, cornerRadius: bar / 2), with: .color(color.opacity(wave.alpha)))
                }
            }
        }
        .frame(width: 5 * bar + 4 * gap + 8)
        .accessibilityHidden(true)
    }
}
