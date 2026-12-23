import Foundation

@MainActor final class AppModel {
    let store = Store()
}
@MainActor final class Store {
    var meetings: Set<String> = []
    func meeting(_ id: String) -> String? { meetings.contains(id) ? id : nil }
}
@MainActor final class RecordingController {
    static var active: RecordingController?
    let id: String
    var running = true
    var starts = 1
    var stops = 0
    init(_ id: String) { self.id = id }
}
@MainActor final class PhoneDrafts {
    static let shared = PhoneDrafts()
    var journal: String?
    var recoveries = 0
    func resume(model: AppModel) async {
        recoveries += 1
        if let journal { model.store.meetings.insert(journal) }
    }
}

@main struct RecordingNavigationCheck {
    @MainActor static func main() async {
        let id = "d7cc0a89-bf69-4e0d-aa3b-de54c426d533"
        let old = "76450dce-0c40-444b-a761-d78773737934"
        let url = RecordingLink.url(id)
        let model = AppModel()
        let recording = RecordingController(id)
        RecordingController.active = recording
        for surface in ["lock screen", "expanded", "compact", "minimal"] {
            let navigation = RecordingNavigation()
            navigation.open(url)
            let destination = await navigation.destination(model: model)
            assert(destination == .live, surface)
            assert(RecordingController.active === recording && recording.running)
            assert(recording.starts == 1 && recording.stops == 0)
            assert(PhoneDrafts.shared.recoveries == 0)
            print("PASS: \(surface) opens the same live recording without start/stop/recovery")
        }
        // URL arrives before protected storage and the UI exist. The pending destination survives.
        let cold = RecordingNavigation()
        cold.open(url)
        assert(cold.recordingID == id)
        let warmAfterUnlock = await cold.destination(model: model)
        assert(warmAfterUnlock == .live && recording.running && recording.stops == 0)
        print("PASS: locked background launch retains its URL until model/UI is available")
        // Actual process death has no audio owner. Recover the same saved meeting, never start a new one.
        RecordingController.active = nil
        PhoneDrafts.shared.journal = id
        cold.open(url)
        let recovered = await cold.destination(model: model)
        assert(recovered == .saved(id) && RecordingController.active == nil)
        assert(cold.recordingID == nil)
        print("PASS: cold launch opens the recovered meeting without starting or stopping a recorder")
        RecordingController.active = recording
        PhoneDrafts.shared.journal = old
        cold.open(RecordingLink.url(old))
        let stale = await cold.destination(model: model)
        assert(stale == .saved(old) && recording.running && recording.stops == 0)
        assert(recording.starts == 1)
        for invalid in ["https://recording/\(id)", "other-app://recording/\(id)", "yogurt://stop/\(id)", "yogurt://recording/invalid", "yogurt://recording/\(id)?action=stop", "yogurt://recording/\(id)/extra", "yogurt://user@recording/\(id)"] {
            assert(RecordingLink.recordingID(in: URL(string: invalid)!) == nil, invalid)
        }
        print("PASS: stale link leaves newer audio untouched; malformed and command-like URLs are ignored")
        // Shortcuts, the Action Button or the Record control had to open Yogurt: Record once, never again later.
        let asked = RecordingNavigation()
        RecordingController.active = nil
        asked.record()
        var shown = await asked.destination(model: model)
        assert(shown == .live && !asked.recordAsked)
        shown = await asked.destination(model: model)
        assert(shown == nil)
        // One of them started a recording out of sight: Yogurt shows it when it opens.
        RecordingController.active = recording
        shown = await asked.destination(model: model)
        assert(shown == .live && recording.starts == 1 && recording.stops == 0)
        print("PASS: Record asked from outside opens once; a recording started out of sight is shown")
    }
}
