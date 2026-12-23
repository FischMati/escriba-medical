import ActivityKit
import SwiftUI
import WidgetKit
import os

private let renderLog = Logger(subsystem: "so.yogurt.ios", category: "recording-activity-render")

@main
struct RecordingWidgets: WidgetBundle {
    var body: some Widget {
        RecordingLiveActivity()
        RecordControl()
    }
}

/// Record in Control Center, on the Lock Screen and on the Action Button: one press starts, the next stops.
struct RecordControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "so.yogurt.ios.record") {
            ControlWidgetButton(action: ToggleRecordingIntent()) {
                Label("Record", image: "YogurtSymbol")
            }
        }
        .displayName("Record")
    }
}

struct RecordingLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: RecordingAttributes.self) { context in
            RecordingActivityContent(context: context)
                .widgetURL(RecordingLink.url(context.attributes.recordingID))
        } dynamicIsland: { context in
            let _ = renderLog.info("render sample=\(context.state.updatedAt.timeIntervalSince1970, privacy: .public) surface=island")
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    RecordingActivityControl(recordingID: context.attributes.recordingID,
                                             state: context.state, stop: false, expanded: true)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    RecordingActivityControl(recordingID: context.attributes.recordingID,
                                             state: context.state, stop: true, expanded: true)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    RecordingActivityExpanded(state: context.state, stale: context.isStale)
                }
            } compactLeading: {
                RecordingMark().frame(width: 20, height: 20)
            } compactTrailing: {
                RecordingActivityCompactTimer(state: context.state, stale: context.isStale)
            } minimal: {
                RecordingMark().frame(width: 20, height: 20)
            }
            // Optical margins include the mark's 1/3pt and the timer's 1pt side bearings.
            .contentMargins(.leading, 11.667, for: .compactLeading)
            .contentMargins(.trailing, 11, for: .compactTrailing)
            .contentMargins(.all, 14, for: .expanded)
            .widgetURL(RecordingLink.url(context.attributes.recordingID))
        }
        .supplementalActivityFamilies([.small])
    }
}

private struct RecordingActivityContent: View {
    let context: ActivityViewContext<RecordingAttributes>
    @Environment(\.activityFamily) private var family
    @Environment(\.colorScheme) private var scheme
    @Environment(\.isLuminanceReduced) private var reduced

    var body: some View {
        let _ = renderLog.info("render sample=\(context.state.updatedAt.timeIntervalSince1970, privacy: .public) small=\(family == .small, privacy: .public)")
        let cardScheme: ColorScheme = reduced ? .dark : scheme
        RecordingActivityCard(recordingID: context.attributes.recordingID, state: context.state,
                              stale: context.isStale, small: family == .small)
            .environment(\.colorScheme, cardScheme)
            .activityBackgroundTint(RecordingColors(scheme: cardScheme).background)
            .activitySystemActionForegroundColor(RecordingColors(scheme: cardScheme).ink)
    }
}
