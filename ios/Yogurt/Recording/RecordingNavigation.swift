import Foundation
import Observation

/// Opening an activity only chooses a screen; recording commands never run here.
@MainActor @Observable
final class RecordingNavigation {
    static let shared = RecordingNavigation()
    private(set) var recordingID: String?
    /// Shortcuts, the Action Button or the Record control had to open Yogurt to start recording
    private(set) var recordAsked = false

    enum Destination: Equatable {
        case live
        case saved(String)
    }

    func open(_ url: URL) {
        guard let id = RecordingLink.recordingID(in: url) else { return }
        recordingID = id
    }

    /// Opens Record, which starts recording as its button does.
    func record() { recordAsked = true }

    func destination(model: AppModel) async -> Destination? {
        // also a recording one of them started out of sight: Yogurt shows it, as it does one started on screen
        if recordAsked || (recordingID == nil && RecordingController.active != nil) {
            recordAsked = false
            return .live
        }
        guard let id = recordingID else { return nil }
        if RecordingController.active?.id == id {
            recordingID = nil
            return .live
        }
        // A killed process cannot keep its microphone running; open its recovered meeting.
        await PhoneDrafts.shared.resume(model: model)
        guard recordingID == id, !Task.isCancelled else { return nil }
        recordingID = nil
        return model.store.meeting(id) == nil ? nil : .saved(id)
    }
}
