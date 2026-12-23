import ActivityKit
@preconcurrency import AVFoundation
import os
import SwiftUI
import UIKit
import UserNotifications
import YogurtKit

private let log = Logger(subsystem: "so.yogurt.ios", category: "recording")

/// Where recordings made on this iPhone are kept until the computer has them.
enum RecordingsFolder {
    static func url(in library: URL) -> URL { library.appending(path: "Recordings", directoryHint: .isDirectory) }

    /// Created readable while the phone is locked, as long as a file was opened before: a meeting goes on in a pocket.
    static func make(in library: URL) throws -> URL {
        let url = url(in: library)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true,
                                                attributes: [.protectionKey: FileProtectionType.completeUnlessOpen])
        try? FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUnlessOpen], ofItemAtPath: url.path)
        return url
    }
}

/// One meeting being recorded: the audio, the live transcript, My notes typed meanwhile, and Stop, which saves it as a
/// meeting on Home. What's recorded is kept beside the audio as it goes, so nothing is lost if Yogurt is killed.
@MainActor @Observable
final class RecordingController {
    private(set) var state = RecordingState()
    private(set) var transcript = LiveTranscript()
    var myNotes = "" { didSet { if myNotes != oldValue { scheduleSave() } } }
    /// a sentence about the live transcript (downloading the language, turned off) or space running low
    private(set) var transcriptNotice: String?
    private(set) var savedMeetingID: String?
    var movedToTrash: Bool { trashedAt != nil }
    let id = UUID().uuidString.lowercased()
    private(set) var startedAt = Date()
    private(set) var spokenSelection = Spoken.picked ?? ""
    var language: Locale { SpokenLanguage.locale(picked: spokenSelection, phone: .current) }

    @ObservationIgnored private let recorder = Recorder()
    @ObservationIgnored private let relay = TranscriberRelay()
    @ObservationIgnored private var transcription: Task<Void, Never>?
    @ObservationIgnored private var recognitionPass = 0
    @ObservationIgnored private var folder: URL?
    @ObservationIgnored private var trashedAt: Date?
    @ObservationIgnored private var finishedDurationMs: Int?
    @ObservationIgnored private var saving: Task<Void, Never>?
    @ObservationIgnored private var ticker: Task<Void, Never>?
    @ObservationIgnored private var activityHeartbeat: Task<Void, Never>?
    @ObservationIgnored private var activityRefreshPending = false
    @ObservationIgnored private var resuming: Task<Void, Never>?
    @ObservationIgnored private weak var model: AppModel?
    #if DEBUG
    @ObservationIgnored private var previewLevel: Double?
    #endif

    /// the recording in progress, so a recovery at launch never takes it
    static private(set) var liveId: String?

    static var active: RecordingController? {
        guard let recording = AppModel.current?.recording,
              recording.state.isLive || recording.state.phase == .starting || recording.state.phase == .stopping else { return nil }
        return recording
    }

    /// Shortcuts, the Action Button and the Record control start out of sight only when nothing has to be asked on
    /// screen: the microphone is allowed, and Live Activities are on (iOS stops a recording started that way without one).
    static var canStartOutOfSight: Bool {
        AVAudioApplication.shared.recordPermission == .granted && ActivityAuthorizationInfo().areActivitiesEnabled
    }

    static func acquire(model: AppModel) -> RecordingController {
        if let active { return active }
        let recording = RecordingController()
        model.recording = recording
        return recording
    }
    /// below this the recording doesn't start; below `lowSpace` it warns (64 kbps is about 30 MB an hour)
    private static let noSpace: Int64 = 50_000_000
    private static let lowSpace: Int64 = 200_000_000
    private static let pausedNotification = "recording-paused"

    var title: String { S.meetingAt(Format.time(startedAt)) }

    /// The meter's level now, read each frame.
    var level: Double {
        #if DEBUG
        if let previewLevel { return previewLevel }
        #endif
        return recorder.level
    }

    func start(model: AppModel) async {
        guard state.begin() else { return }
        self.model = model
        if AVAudioApplication.shared.recordPermission == .undetermined { _ = await AVAudioApplication.requestRecordPermission() }
        guard AVAudioApplication.shared.recordPermission == .granted else { state.fail(S.micOff); return }
        // Never asks for notifications here: Record starts a meeting, and nothing stands between the tap and the recording.
        let notificationsOff = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus == .denied
        let space = freeSpace()
        if let space, space < Self.noSpace { state.fail(S.recordingNoSpace); return }
        if let space, space < Self.lowSpace { transcriptNotice = S.recordingLowSpace } else if notificationsOff { transcriptNotice = S.notificationsOff }
        do {
            let folder = try RecordingsFolder.make(in: model.storeFolder)
            self.folder = folder
            recorder.events = Recorder.Events(
                interrupted: { [weak self] began in self?.interrupted(began) },
                failed: { [weak self] message in Task { await self?.stopAfterFailure(message) } })
            let relay = relay
            recorder.onBuffer = { relay.append($0) }
            try recorder.start(writingTo: folder.appending(path: "\(id).m4a"))
        } catch {
            log.error("recording didn't start: \(String(describing: error), privacy: .public)")
            state.fail(S.recordingCantStart)
            return
        }
        startedAt = Date()
        Self.liveId = id
        _ = state.started(at: startedAt)
        saveProgress()
        // what's been heard is saved every few seconds, My notes a moment after typing
        ticker = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(10))
                self?.saveProgress()
            }
        }
        startTranscription()
        // Capture and journal are already running; a denied activity must never delay or stop audio.
        do { try await RecordingActivity.shared.begin(id, state: activityState()) }
        catch { log.notice("Live Activity unavailable: \(String(describing: error), privacy: .public)") }
        guard state.isLive else { await RecordingActivity.shared.end(id); return }
        await refreshActivity()
        activityHeartbeat = Task { [weak self] in
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(5)) } catch { return }
                guard let self, !Task.isCancelled, self.state.isLive else { return }
                await self.refreshActivity()
            }
        }
    }

    func changeLanguage(to selection: String) {
        guard state.isLive else { return }
        let previous = language
        spokenSelection = selection
        guard previous.identifier(.bcp47) != language.identifier(.bcp47) else { return }
        #if DEBUG
        if previewLevel != nil { return }
        #endif
        transcription?.cancel()
        if let old = relay.restart() { Task { await old.finish() } }
        transcript.restart(at: recorder.durationMs)
        transcriptNotice = nil
        startTranscription()
        saveProgress()
    }

    private func startTranscription() {
        recognitionPass += 1
        let pass = recognitionPass
        let events = TranscriberEvents(
            result: { [weak self] text, start, end, final in
                guard let self, recognitionPass == pass else { return }
                transcript.update(text, startMs: start, endMs: end, isFinal: final)
                refreshActivitySoon()
            },
            notice: { [weak self] message in
                guard let self, recognitionPass == pass else { return }
                transcriptNotice = message
            })
        transcription = Task { [relay, language] in await LiveTranscription.start(locale: language, events: events, relay: relay) }
    }

    func pause() {
        guard state.pause(.byYou, at: Date()) else { return }
        recorder.pause(keepingMicrophone: true)
        relay.pause()
        saveProgress()
        Task { await refreshActivity() }
    }

    func resume() {
        guard state.resume(at: Date()) else { return }
        do {
            try recorder.resume()
            clearPausedNotification()
        } catch {
            log.error("resume failed: \(String(describing: error), privacy: .public)")
            _ = state.pause(.interrupted, at: Date())
        }
        Task { await refreshActivity() }
    }

    /// Yogurt is on screen again (opened from the notification, or unlocked): a recording a call paused picks up.
    func cameBack() {
        guard state.phase == .paused(.interrupted) else { return }
        resume()
    }

    private func interrupted(_ began: Bool) {
        if began {
            guard state.pause(.interrupted, at: Date()) else { return }
            recorder.pause()
            relay.pause()
            saveProgress()
            Task { await refreshActivity() }
            if UIApplication.shared.applicationState != .active { postPausedNotification() }
        } else if state.interruptionEnded(at: Date()) {
            // the microphone can take a moment to be free again after a call
            resuming?.cancel()
            resuming = Task { [weak self] in
                for delay in [0.0, 0.5, 1.5, 3] {
                    if delay > 0 { try? await Task.sleep(for: .seconds(delay)) }
                    guard let self, !Task.isCancelled, self.state.phase == .recording else { return }
                    do { try self.recorder.resume(); self.clearPausedNotification(); await self.refreshActivity(); return } catch {
                        log.error("resume after a call failed: \(String(describing: error), privacy: .public)")
                    }
                }
                guard let self, self.state.phase == .recording else { return }
                _ = self.state.pause(.interrupted, at: Date())
                await self.refreshActivity()
                if UIApplication.shared.applicationState != .active { self.postPausedNotification() }
            }
        }
    }

    /// Saves it as a meeting and starts its notes. Returns the meeting's id, or nil if it couldn't be saved (it is then
    /// found again at the next launch).
    func stop(model: AppModel, moveToTrash: Bool = false) async -> String? {
        let now = Date()
        guard state.stop(at: now) else { return nil }
        if moveToTrash {
            trashedAt = now
            saveProgress()
        }
        let saved = await finish(model: model)
        savedMeetingID = saved
        return saved
    }

    /// The audio couldn't be written any more (the disk is full, the audio system restarted): what was saved is
    /// kept as a meeting, and the screen says why it stopped.
    private func stopAfterFailure(_ message: String) async {
        guard state.stop(at: Date()), let model else { return }
        if await finish(model: model) != nil { state.fail(message + " " + S.recordingKeptAsMeeting) }
    }

    private func finish(model: AppModel) async -> String? {
        activityHeartbeat?.cancel()
        ticker?.cancel(); saving?.cancel(); resuming?.cancel()
        clearPausedNotification()
        async let activityEnded: Void = RecordingActivity.shared.end(id)
        let durationMs = await recorder.stop()
        await activityEnded
        finishedDurationMs = durationMs
        if trashedAt != nil { saveProgress() }
        transcription?.cancel()
        if let t = relay.current { await waitAtMost(seconds: 6) { await t.finish() } }
        let progress = currentProgress()
        writeProgress(progress)
        // a recording isn't live once Stop is pressed: if saving fails, the next visit to Home finds it again
        Self.liveId = nil
        guard let folder else { return nil }
        do {
            try progress.finish(in: folder, title: title, durationMs: durationMs, store: model.store)
        } catch {
            log.error("saving the recording failed: \(String(describing: error), privacy: .public)")
            state.fail(S.recordingSaveFailed)
            return nil
        }
        _ = state.finished()
        model.edited()
        // first, so the upload waits for the draft notes and title; paired, it goes to the computer now if they're
        // connected, else the next time they are
        PhoneDrafts.shared.write(id, model: model)
        Task { await model.engine.syncNow() }
        return id
    }

    func stopFromIntent() async {
        guard let model else { return }
        _ = await stop(model: model)
    }

    /// New words reach the Lock Screen within a second, and at most once a second.
    private func refreshActivitySoon() {
        guard !activityRefreshPending else { return }
        activityRefreshPending = true
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(1))
            guard let self else { return }
            activityRefreshPending = false
            await refreshActivity()
        }
    }

    func refreshActivity() async {
        guard state.isLive else { return }
        await RecordingActivity.shared.refresh(id, state: activityState())
    }

    private func activityState() -> RecordingActivityState {
        let lines = transcript.bubbles().suffix(3).map {
            RecordingActivityLine(id: $0.id, text: [$0.text, $0.liveText].filter { !$0.isEmpty }.joined(separator: " "))
        }
        return RecordingActivityState(elapsed: state.elapsed(at: .now), paused: state.isPaused,
                                      transcript: lines.last?.text ?? "",
                                      showsTranscript: RecordingActivityState.showsTranscript(in: .standard),
                                      lines: lines)
    }

    private func freeSpace() -> Int64? {
        (try? URL.applicationSupportDirectory.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]))?
            .volumeAvailableCapacityForImportantUsage
    }

    private func postPausedNotification() {
        let content = UNMutableNotificationContent()
        content.title = S.recordingPausedTitle
        content.body = S.recordingPausedBody
        content.sound = .default
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: Self.pausedNotification, content: content, trigger: nil))
    }

    private func clearPausedNotification() {
        let center = UNUserNotificationCenter.current()
        center.removeDeliveredNotifications(withIdentifiers: [Self.pausedNotification])
        center.removePendingNotificationRequests(withIdentifiers: [Self.pausedNotification])
    }

    #if DEBUG
    func trashPreview(model: AppModel) -> Bool {
        if model.store !== model.samples.store { model.preview.show(.connected(PreviewSyncEngine.computerName, syncing: nil)) }
        var rec = currentProgress().recording(in: .temporaryDirectory, title: title, durationMs: 754_000)
        rec.audioURL = PreviewTone.url
        do {
            try model.samples.store.finishRecording(rec, trashedAt: .now, hasAudio: true)
            model.edited()
            Task { await model.preview.syncNow() }
            return true
        } catch {
            state.fail(S.recordingSaveFailed)
            return false
        }
    }

    func startPreview() {
        _ = state.begin()
        startedAt = Date().addingTimeInterval(-754)
        _ = state.started(at: startedAt)
        transcript = .roomPreview
        previewLevel = 0.55
    }
    func previewTranscript(_ text: String, startMs: Int = 56_000, endMs: Int = 59_000, isFinal: Bool = false) {
        transcript.update(text, startMs: startMs, endMs: endMs, isFinal: isFinal)
    }
    #endif

    // MARK: - Kept as it goes

    private func scheduleSave() {
        saving?.cancel()
        saving = Task { [weak self] in
            try? await Task.sleep(for: .seconds(1))
            guard !Task.isCancelled else { return }
            self?.saveProgress()
        }
    }

    private func currentProgress() -> RecordingInProgress {
        var p = RecordingInProgress(id: id, startedAt: startedAt, audioFile: "\(id).m4a")
        p.finishedDurationMs = finishedDurationMs
        p.trashedAt = trashedAt
        p.myNotes = myNotes
        p.lines = transcript.settled
        p.language = language.identifier(.bcp47)
        return p
    }

    private func saveProgress() {
        guard state.isLive || state.phase == .stopping else { return }
        writeProgress(currentProgress())
    }

    private func writeProgress(_ p: RecordingInProgress) {
        guard let folder else { return }
        do {
            try JSONEncoder().encode(p).write(to: folder.appending(path: "\(id).json"), options: [.atomic, .completeFileProtectionUnlessOpen])
        } catch {
            log.error("keeping the recording's progress failed: \(String(describing: error), privacy: .public)")
        }
    }
}

/// Draft notes written on this iPhone by Apple's model, and recordings a crash left behind.
@MainActor @Observable
final class PhoneDrafts {
    static let shared = PhoneDrafts()

    /// meetings whose notes are being written now
    private(set) var writing: Set<String> = []
    @ObservationIgnored private var tried: Set<String> = []

    func isWriting(_ id: String) -> Bool { writing.contains(id) }

    /// Writes the notes and a title, unless Apple's model isn't on this iPhone or doesn't write the language it was
    /// recorded in (the computer writes them instead; on its own, the transcript is kept).
    func write(_ id: String, model: AppModel) {
        guard !writing.contains(id), let rec = model.store.localRecordings().first(where: { $0.id == id }),
              AppleIntelligence.available(for: rec.spokenLocale) else { return }
        tried.insert(id)
        writing.insert(id)
        model.edited()
        Task {
            await run(id, model: model)
            writing.remove(id)
            model.edited()
            // it waited for these notes to go to the computer
            await model.engine.syncNow()
        }
    }

    private func run(_ id: String, model: AppModel) async {
        guard let rec = model.store.localRecordings().first(where: { $0.id == id }) else { return }
        let summarizer = AppleIntelligence.summarizer(locale: rec.spokenLocale)
        let segments = rec.segments
        var summary: String?
        do {
            summary = try await summarizer.summarize(transcript: segments, myNotes: model.store.notes(id)?.mine ?? rec.myNotes)
        } catch {
            log.error("draft notes failed: \(String(describing: error), privacy: .public)")
            // Apple's model doesn't run in the background: try again when Yogurt is back on screen
            if UIApplication.shared.applicationState != .active { tried.remove(id) }
        }
        let title = try? await summarizer.title(notes: summary, transcript: segments)
        // read again: it may have been uploaded or renamed meanwhile
        guard var latest = model.store.localRecordings().first(where: { $0.id == id }) else { return }
        if let summary { latest.summary = summary }
        if let title, model.store.meeting(id)?.title == rec.title, latest.titleSource == .default {
            latest.title = title
            latest.titleSource = .model
            // it reached the computer first (Yogurt opened while it was still to go): the title follows as a rename
            if latest.uploadedAt != nil { try? model.store.enqueue(PendingOp(Op(kind: .rename, meetingId: id, title: title))) }
        }
        guard summary != nil || latest.title != rec.title else { return }
        do { try model.store.saveLocalRecording(latest) } catch {
            log.error("saving draft notes failed: \(String(describing: error), privacy: .public)")
            tried.remove(id)
        }
    }

    /// At launch and when Yogurt comes back: recordings a crash left behind become meetings, notes not written yet
    /// are written, and audio the computer has imported is let go.
    func resume(model: AppModel) async {
        await recover(model: model)
        for rec in model.store.localRecordings() {
            if rec.uploadedAt != nil {
                // the computer has it for good (imported); the phone's copy was only kept until then
                if FileManager.default.fileExists(atPath: rec.audioURL.path) { try? FileManager.default.removeItem(at: rec.audioURL) }
                continue
            }
            guard rec.summary == nil, !tried.contains(rec.id), model.store.notes(rec.id)?.summarySource == .phoneDraft else { continue }
            write(rec.id, model: model)
        }
    }

    private func recover(model: AppModel) async {
        let folder = RecordingsFolder.url(in: model.storeFolder)
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        for file in files where file.pathExtension == "json" {
            guard let data = try? Data(contentsOf: file), let p = try? JSONDecoder().decode(RecordingInProgress.self, from: data),
                  p.id != RecordingController.liveId else { continue }
            let audio = folder.appending(path: p.audioFile)
            var ms = p.finishedDurationMs
            if ms == nil, let seconds = try? await AVURLAsset(url: audio).load(.duration).seconds,
               seconds.isFinite, seconds >= 0 { ms = Int(seconds * 1000) }
            // A decoder failure alone is not evidence that a fragment contains no audio.
            if ms == nil, !FileManager.default.fileExists(atPath: audio.path) || (try? audio.resourceValues(forKeys: [.fileSizeKey]).fileSize) == 0 { ms = 0 }
            if ms == 0, p.trashedAt == nil, model.store.meeting(p.id) == nil,
               p.lines.isEmpty, p.myNotes.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                try? FileManager.default.removeItem(at: audio)
                try? FileManager.default.removeItem(at: file)
                continue
            }
            do {
                try p.finish(in: folder, title: S.meetingAt(Format.time(p.startedAt)), durationMs: ms, store: model.store)
                log.notice("recovered recording \(p.id, privacy: .public)")
                model.edited()
            } catch {
                log.error("recovering a recording failed: \(String(describing: error), privacy: .public)")
            }
        }
    }

    /// The line under a phone recording's title on Home, until the computer's notes replace the draft.
    func homeDetail(for meeting: Meeting, recordings: [String: LocalRecording], model: AppModel) -> String? {
        guard let rec = recordings[meeting.id], model.store.notes(meeting.id)?.summarySource == .phoneDraft else { return nil }
        let source = rec.source == .watch ? S.recordedOnWatch : S.recordedHere
        if writing.contains(meeting.id) { return "\(source) · \(S.writingNotes)" }
        if model.engine.status != .notPaired && rec.uploadedAt == nil && !model.store.audioDeleted(meeting.id) { return "\(source) · \(S.waitingForComputer)" }
        return source
    }
}

/// Waits for work, but not longer than this.
private func waitAtMost(seconds: Double, _ work: @escaping @Sendable () async -> Void) async {
    let once = Once()
    await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
        once.set(c)
        Task { await work(); once.resume() }
        Task { try? await Task.sleep(for: .seconds(seconds)); once.resume() }
    }
}

private final class Once: @unchecked Sendable {
    private let lock = NSLock()
    private var c: CheckedContinuation<Void, Never>?
    func set(_ c: CheckedContinuation<Void, Never>) { lock.withLock { self.c = c } }
    func resume() { lock.withLock { c?.resume(); c = nil } }
}
