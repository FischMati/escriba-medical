import SwiftUI
import WatchKit

struct WatchRecorderBackground: View {
    let recording: Bool
    let dimmed: Bool

    var body: some View {
        if dimmed {
            Color.black
        } else {
            RadialGradient(colors: [WatchAppearance.accent.opacity(recording ? 0.4 : 0.22), .black],
                           center: .center, startRadius: 0, endRadius: 130)
        }
    }
}

struct WatchRecorderContent: View {
    let recorder: WatchRecorder
    let action: (WatchAction) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isLuminanceReduced) private var dimmed
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.scenePhase) private var scenePhase

    private var recording: Bool { recorder.screen.isSession }
    private var compact: Bool { WKInterfaceDevice.current().screenBounds.width < 200 }
    private var still: Bool { reduceMotion || dimmed || scenePhase != .active }

    var body: some View {
        Group {
            if recording {
                VStack(spacing: 0) {
                    TimelineView(.animation(minimumInterval: 1.0 / 15, paused: still)) { context in
                        WatchGooControls(progress: recorder.screen == .recording ? 0 : 1,
                                         paused: recorder.screen != .recording, saving: recorder.screen == .saving, compact: compact,
                                         single: WatchRecorderLayout.diameter(compact: compact),
                                         seconds: still ? 0 : context.date.timeIntervalSinceReferenceDate,
                                         bands: still ? .zero : SIMD3(repeating: recorder.wave(at: context.date)?.energy ?? 0),
                                         reduceMotion: reduceMotion, action: action)
                    }
                    .frame(maxWidth: .infinity)
                    
                    .padding(.bottom, WatchRecorderLayout.orbGap)
                    elapsed.frame(height: 20)
                        .padding(.bottom, WatchRecorderLayout.voiceGap)
                    voice.frame(width: 44, height: 20)
                }
                
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .padding(.horizontal, 8)
                .padding(.bottom, WatchRecorderLayout.bottomClearance)
                // The narrow centred meter can use the bottom inset's corner clearance.
                .ignoresSafeArea(.container, edges: .bottom)
            } else {
                Group {
                    if recorder.screen == .saved {
                        ViewThatFits(in: .vertical) {
                            saved(diameter: 112)
                            saved(diameter: 96)
                        }
                    } else {
                        circle(diameter: 112)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .foregroundStyle(.white)
        
    }

    private var elapsed: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            HStack(spacing: 4) {
                ZStack {
                    Circle().fill(WatchAppearance.recording)
                        .frame(width: 5, height: 5)
                        .opacity(recorder.screen == .recording ? 1 : 0)
                    Image(systemName: "pause.fill")
                        .font(.system(size: 15, weight: .semibold, design: .rounded))
                        .foregroundStyle(.white.opacity(0.55))
                        .opacity(recorder.screen == .paused ? 1 : 0)
                }
                    .animation(.easeOut(duration: 0.2), value: recorder.screen == .recording)
                    .animation(.easeOut(duration: 0.2), value: recorder.screen == .paused)
                Text(WatchRecorder.time(recorder.elapsed(at: context.date)))
                    .font(.system(size: 15, weight: .semibold, design: .rounded).monospacedDigit())
                    .foregroundStyle(.white.opacity(recorder.screen != .recording ? 0.55 : contrast == .increased ? 1 : 0.92))
                    .animation(.easeOut(duration: 0.2), value: recorder.screen != .recording)
                    .lineLimit(1)
                    .minimumScaleFactor(0.65)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(recorder.screen == .saving ? "Saving, elapsed time" : recorder.screen == .paused ? "Paused, elapsed time" : "Recording, elapsed time")
            .accessibilityValue("\(recorder.elapsed(at: context.date)) seconds")
        }
    }

    private var voice: some View {
        LevelMeter(wave: { recorder.wave(at: $0) },
                   still: recorder.screen != .recording || dimmed || scenePhase != .active,
                   color: Color(red: 183 / 255, green: 128 / 255, blue: 1))
    }

    private func saved(diameter: CGFloat) -> some View {
        VStack(spacing: 12) {
            circle(diameter: diameter)
            Label("Saved on watch", systemImage: "checkmark")
                .font(.caption2)
                .fixedSize(horizontal: false, vertical: true)
                
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private func circle(diameter: CGFloat) -> some View {
        Button { action(.start) } label: {
            WatchMark(color: .white).frame(width: diameter * 0.42, height: diameter * 0.42)
            .frame(width: diameter, height: diameter)
            .background {
                TimelineView(.animation(minimumInterval: 1.0 / 15, paused: still)) { context in
                    YogurtOrb(seconds: still ? 0 : context.date.timeIntervalSinceReferenceDate, bands: .zero)
                }
            }
            .contentShape(Circle())
        }
        .buttonStyle(WatchRoundButtonStyle())
        .handGestureShortcut(.primaryAction)
        .disabled(recorder.starting)
        .accessibilityLabel("Record")
        .accessibilityHint("Starts recording on this watch.")
        
    }

}

struct WatchRoundButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(configuration.isPressed ? 0.8 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}
