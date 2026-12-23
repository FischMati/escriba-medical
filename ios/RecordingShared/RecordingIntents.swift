import ActivityKit
import AppIntents

struct RecordingAttributes: ActivityAttributes {
    typealias ContentState = RecordingActivityState
    let recordingID: String
}

@MainActor
private func performRecording(_ command: RecordingCommand, recordingID: String? = nil) async throws {
    #if RECORDING_APP
    try await RecordingCommands.perform(command, recordingID: recordingID)
    #else
    throw RecordingIntentError.openApp
    #endif
}

/// Shortcuts, the Action Button and the Record control: out of sight when iOS allows it, otherwise Yogurt opens on
/// Record, which starts it as its button does (asking for the microphone, saying why when it can't).
@MainActor
private func record(_ command: RecordingCommand, from intent: some AppIntent) async throws {
    do {
        try await performRecording(command)
    } catch RecordingIntentError.openApp {
        #if RECORDING_APP
        let mode = intent.systemContext.currentMode
        guard mode == .foreground || mode.canContinueInForeground else { throw RecordingIntentError.openApp }
        if mode != .foreground { try await intent.continueInForeground("Open Yogurt to start recording.", alwaysConfirm: false) }
        RecordingNavigation.shared.record()
        #else
        throw RecordingIntentError.openApp
        #endif
    }
}

/// One press starts, the next stops: the Record control and the Action Button. In the widget extension too, for the
/// control; Shortcuts lists the app's.
struct ToggleRecordingIntent: AudioRecordingIntent, LiveActivityIntent {
    static let title: LocalizedStringResource = "Start or stop recording"
    static let supportedModes: IntentModes = [.background, .foreground(.dynamic)]
    static let authenticationPolicy: IntentAuthenticationPolicy = .alwaysAllowed
    #if !RECORDING_APP
    static let isDiscoverable = false
    #endif

    func perform() async throws -> some IntentResult {
        try await record(.toggle, from: self)
        return .result()
    }
}

#if RECORDING_APP
struct StartRecordingIntent: AudioRecordingIntent, LiveActivityIntent {
    static let title: LocalizedStringResource = "Start recording"
    static let supportedModes: IntentModes = [.background, .foreground(.dynamic)]
    static let authenticationPolicy: IntentAuthenticationPolicy = .alwaysAllowed

    func perform() async throws -> some IntentResult {
        try await record(.start, from: self)
        return .result()
    }
}

/// Stops whichever recording is going; the Live Activity's Stop names its own.
struct StopCurrentRecordingIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Stop recording"
    static let supportedModes: IntentModes = .background
    static let authenticationPolicy: IntentAuthenticationPolicy = .alwaysAllowed

    func perform() async throws -> some IntentResult {
        try await performRecording(.stop)
        return .result()
    }
}

struct RecordingShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: StartRecordingIntent(), phrases: ["Start recording in \(.applicationName)"],
                    shortTitle: "Start recording", systemImageName: "mic.fill")
        AppShortcut(intent: StopCurrentRecordingIntent(), phrases: ["Stop recording in \(.applicationName)"],
                    shortTitle: "Stop recording", systemImageName: "stop.fill")
        AppShortcut(intent: ToggleRecordingIntent(), phrases: ["Start or stop recording in \(.applicationName)"],
                    shortTitle: "Start or stop recording", systemImageName: "record.circle")
    }
}
#endif

struct StopRecordingIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Stop recording"
    static let isDiscoverable = false
    static let openAppWhenRun = false
    static let authenticationPolicy: IntentAuthenticationPolicy = .alwaysAllowed
    @Parameter(title: "Recording", default: "") var recordingID: String

    init() { recordingID = "" }
    init(recordingID: String) { self.recordingID = recordingID }

    func perform() async throws -> some IntentResult {
        try await performRecording(.stop, recordingID: recordingID)
        return .result()
    }
}

struct PauseRecordingIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Pause or resume recording"
    static let isDiscoverable = false
    static let openAppWhenRun = false
    static let authenticationPolicy: IntentAuthenticationPolicy = .alwaysAllowed
    @Parameter(title: "Recording", default: "") var recordingID: String

    init() { recordingID = "" }
    init(recordingID: String) { self.recordingID = recordingID }

    func perform() async throws -> some IntentResult {
        try await performRecording(.togglePause, recordingID: recordingID)
        return .result()
    }
}
