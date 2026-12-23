import Foundation

/// What the Live Activity's buttons, Shortcuts, the Action Button and the Record control run. With a recording id a
/// command only touches that recording, so a stale button can't end a newer one; without one it's whichever is going.
/// Start while recording, and Stop while not, do nothing.
@MainActor
enum RecordingCommands {
    static func perform(_ command: RecordingCommand, recordingID: String? = nil) async throws {
        guard let recording = RecordingController.active else {
            await RecordingActivity.recover()
            switch command {
            case .start, .toggle: try await start()
            case .togglePause: throw RecordingIntentError.openApp
            case .stop: break
            }
            return
        }
        guard recordingID == nil || recordingID == recording.id else { return }
        switch command {
        case .start: break
        case .stop, .toggle:
            await recording.stopFromIntent()
            if case .failed(let message) = recording.state.phase { throw RecordingIntentError.failed(message) }
        case .togglePause:
            if recording.state.isPaused { recording.resume() } else { recording.pause() }
            await recording.refreshActivity()
        }
    }

    /// Starts out of sight, the way the Record button does. openApp when it can't: the meetings can't be opened while
    /// the iPhone is locked, something has to be asked first, or iOS refused. The Record screen then starts it and
    /// says why if it fails again.
    private static func start() async throws {
        guard let model = AppModel.open(), RecordingController.canStartOutOfSight else { throw RecordingIntentError.openApp }
        let recording = RecordingController.acquire(model: model)
        await recording.start(model: model)
        if case .failed = recording.state.phase { throw RecordingIntentError.openApp }
    }
}
