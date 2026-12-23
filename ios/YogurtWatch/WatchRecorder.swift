@preconcurrency import AVFoundation
import SwiftUI
import WatchKit
import WatchTransfer
import os

private let recordingLog = Logger(subsystem: "chat.yogurt", category: "watch-recording")

private func logRecordingError(_ error: any Error, step: String) {
    let error = error as NSError
    recordingLog.error("Recording failed step=\(step, privacy: .public) domain=\(error.domain, privacy: .public) code=\(error.code)")
    if let underlying = error.userInfo[NSUnderlyingErrorKey] as? NSError {
        recordingLog.error("Recording underlying step=\(step, privacy: .public) domain=\(underlying.domain, privacy: .public) code=\(underlying.code)")
    }
}

@MainActor @Observable
final class WatchRecorder: NSObject, AVAudioRecorderDelegate {
    enum Screen { case home, recording, paused, saving, saved
        var isSession: Bool { self == .recording || self == .paused || self == .saving }
    }
    private struct Active: Codable { let id: UUID; let startedAt: Date; var endedAt: Date? = nil }
    private enum RecorderError: Int, Error { case prepareFailed = 1, recordFailed = 2, noRecoverableFrames = 3 }
    private(set) var screen: Screen = .home {
        didSet {
            savedConfirmation?.cancel()
            guard screen == .saved else { return }
            savedConfirmation = Task { [weak self] in
                do { try await Task.sleep(for: .seconds(2)) } catch { return }
                guard let self, self.screen == .saved else { return }
                self.screen = .home
            }
        }
    }
    private(set) var starting = false
    private var heldDuration: TimeInterval = 0
    var notice: String?
    @ObservationIgnored let outbox: WatchOutbox
    @ObservationIgnored private var recorder: AVAudioRecorder?
    @ObservationIgnored private var active: Active?
    @ObservationIgnored private var observer: NSObjectProtocol?
    @ObservationIgnored private var spaceCheck: Task<Void, Never>?
    @ObservationIgnored private var savedConfirmation: Task<Void, Never>?
    @ObservationIgnored private var speech = SpeechWave()
    @ObservationIgnored private var heard = Date.distantPast
    @ObservationIgnored var changed: () -> Void = {}
    private var journal: URL { outbox.folder.appending(path: "active.json") }

    init(outbox: WatchOutbox) {
        self.outbox = outbox
        super.init()
        observer = NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] notification in
            let type = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            Task { @MainActor [weak self] in self?.interruption(type) }
        }
        recover()
    }
    var needsRecovery: Bool { recorder == nil && FileManager.default.fileExists(atPath: journal.path) }
    func elapsed(at date: Date) -> Int { Int(screen == .recording ? recorder?.currentTime ?? heldDuration : heldDuration) }
    /// The recording wave at `date`, from the mic read about ten times a second as desktop's capture sends it. None
    /// while paused or saving: the mic is off, so the screen shows no waves.
    func wave(at date: Date) -> SpeechWave.State? {
        guard screen == .recording, let recorder else { return nil }
        if date.timeIntervalSince(heard) >= 0.1 {
            heard = date
            recorder.updateMeters()
            speech.hear(Double(recorder.averagePower(forChannel: 0)), at: date.timeIntervalSinceReferenceDate)
        }
        return speech.state(at: date.timeIntervalSinceReferenceDate)
    }
    static func time(_ seconds: Int) -> String { String(format: "%d:%02d", seconds / 60, seconds % 60) }

    func action(_ action: WatchAction) {
        switch action {
        case .start: Task { await start() }
        case .pause: pause()
        case .resume: resume()
        case .stop: stop()
        }
    }
    private func start() async {
        guard !screen.isSession, !starting, active == nil else { return }
        guard !needsRecovery else { recover(); return }
        starting = true; defer { starting = false }
        notice = nil
        let session = AVAudioSession.sharedInstance()
        let allowed = AVAudioApplication.shared.recordPermission == .granted ? true : await AVAudioApplication.requestRecordPermission()
        guard allowed else { notice = "Allow microphone access in Settings to record."; return }
        let entry = Active(id: UUID(), startedAt: .now)
        let url = outbox.folder.appending(path: entry.id.uuidString.lowercased() + ".m4a")
        var candidate: AVAudioRecorder?
        var step = "setCategory"
        do {
            if let bytes = try? outbox.folder.resourceValues(forKeys: [.volumeAvailableCapacityKey]).volumeAvailableCapacity,
               bytes < 50_000_000 { notice = "Not enough space to start a recording."; return }
            try session.setCategory(.record, mode: .default)
            step = "setActive"
            try session.setActive(true)
            step = "writeJournal"
            try JSONEncoder().encode(entry).write(to: journal, options: .atomic)
            active = entry
            step = "createRecorder"
            let recorder = try AVAudioRecorder(url: url, settings: [AVFormatIDKey: kAudioFormatMPEG4AAC,
                AVSampleRateKey: 16000, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 32000])
            candidate = recorder
            recorder.delegate = self; recorder.isMeteringEnabled = true
            step = "prepareToRecord"
            guard recorder.prepareToRecord() else { throw RecorderError.prepareFailed }
            step = "record"
            guard recorder.record() else { throw RecorderError.recordFailed }
            self.recorder = recorder
            heldDuration = 0; speech = SpeechWave(); heard = .distantPast
            withAnimation(.easeInOut(duration: 0.24)) { screen = .recording }
            spaceCheck = Task { [weak self] in
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(15))
                    guard !Task.isCancelled, let self, self.screen.isSession else { return }
                    if let bytes = try? self.outbox.folder.resourceValues(forKeys: [.volumeAvailableCapacityKey]).volumeAvailableCapacity,
                       bytes < 15_000_000 { self.notice = "Recording stopped because your watch is low on space."; self.stop(); return }
                    if let bytes = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize, bytes >= 500_000_000 {
                        self.notice = "This recording reached its size limit and was saved. You can start another."
                        self.stop(); return
                    }
                }
            }
            recordingLog.notice("Recording started")
            WKInterfaceDevice.current().play(.start)
        } catch {
            logRecordingError(error, step: step)
            recordingLog.error("Recording input available=\(session.isInputAvailable) channels=\(session.inputNumberOfChannels) sampleRate=\(session.sampleRate)")
            // Stop and detach the failed candidate before removing its header-only file.
            candidate?.delegate = nil
            candidate?.stop()
            for (file, cleanupStep) in [(url, "removeFailedAudio"), (journal, "removeFailedJournal")] {
                guard FileManager.default.fileExists(atPath: file.path) else { continue }
                do { try FileManager.default.removeItem(at: file) }
                catch { logRecordingError(error, step: cleanupStep) }
            }
            self.active = nil; self.recorder = nil; heldDuration = 0; screen = .home
            notice = "Couldn't start recording. Try again."
            do { try session.setActive(false) }
            catch { logRecordingError(error, step: "deactivateAfterStartFailure") }
        }
    }
    private func pause() {
        guard screen == .recording else { return }
        heldDuration = recorder?.currentTime ?? heldDuration
        recorder?.pause()
        withAnimation(.easeInOut(duration: 0.24)) { screen = .paused }
    }
    private func resume() {
        guard screen == .paused else { return }
        do {
            try AVAudioSession.sharedInstance().setActive(true)
            guard recorder?.record() == true else { throw TransferError.invalidMetadata }
            withAnimation(.easeInOut(duration: 0.24)) { screen = .recording }
        } catch { notice = "Couldn't resume recording. Your audio is still on this watch." }
    }
    private func interruption(_ type: UInt?) {
        if type == AVAudioSession.InterruptionType.began.rawValue, screen == .recording {
            pause()
            notice = "Recording paused because the microphone is in use."
        }
        // Do not start recording unexpectedly when an interruption ends; Resume remains explicit.
    }
    private func stop() {
        guard screen == .recording || screen == .paused else { return }
        if screen == .recording { heldDuration = recorder?.currentTime ?? heldDuration }
        screen = .saving
        spaceCheck?.cancel(); spaceCheck = nil
        recorder?.stop()
        // AVAudioRecorder finalizes the container before its delegate confirms completion.
    }
    nonisolated func audioRecorderDidFinishRecording(_ recorder: AVAudioRecorder, successfully flag: Bool) {
        Task { @MainActor [weak self] in
            guard let self, self.recorder === recorder else { return }
            self.finish(successfully: flag)
        }
    }
    nonisolated func audioRecorderEncodeErrorDidOccur(_ recorder: AVAudioRecorder, error: (any Error)?) {
        if let error { logRecordingError(error, step: "encoderDelegate") }
        Task { @MainActor [weak self] in
            guard let self, self.recorder === recorder else { return }
            self.notice = "Recording was interrupted. Your audio is still on this watch."
            self.stop()
        }
    }
    private func finish(successfully: Bool) {
        spaceCheck?.cancel(); spaceCheck = nil
        try? AVAudioSession.sharedInstance().setActive(false)
        guard let active else { return }
        do {
            try finalize(active)
            recorder = nil; self.active = nil
            screen = .saved
            if !successfully { notice = "Recording was interrupted. The saved audio is waiting for iPhone." }
            WKInterfaceDevice.current().play(.success)
            changed()
        } catch {
            // Keep both journal and audio. Recovery never silently discards an unreadable fragment.
            screen = .home; recorder = nil
            notice = "Couldn't finish saving. Your audio is still on this watch."
        }
    }
    private func finalize(_ original: Active) throws {
        // Enqueue may have committed before a crash or a failed journal removal.
        if outbox.contains(original.id) { try FileManager.default.removeItem(at: journal); return }
        var entry = original
        if entry.endedAt == nil { entry.endedAt = .now; try JSONEncoder().encode(entry).write(to: journal, options: .atomic) }
        let url = outbox.folder.appending(path: entry.id.uuidString.lowercased() + ".m4a")
        let file = try AVAudioFile(forReading: url)
        guard file.length > 0 else { throw RecorderError.noRecoverableFrames }
        let duration = Double(file.length) / file.processingFormat.sampleRate
        let hash = try WatchRecording.fingerprint(url)
        let recording = try WatchRecording(id: entry.id, startedAt: entry.startedAt, endedAt: entry.endedAt!,
            duration: duration, bytes: hash.bytes, sha256: hash.sha256)
        try outbox.enqueue(recording)
        try FileManager.default.removeItem(at: journal)
    }
    func recover() {
        guard recorder == nil, FileManager.default.fileExists(atPath: journal.path) else { return }
        do {
            let entry = try JSONDecoder().decode(Active.self, from: Data(contentsOf: journal))
            active = entry
            let url = outbox.folder.appending(path: entry.id.uuidString.lowercased() + ".m4a")
            let exists = FileManager.default.fileExists(atPath: url.path)
            // Allow 4 KiB for AAC/MP4 metadata and padding when no audio frames can be read.
            if !outbox.contains(entry.id),
               let bytes = try (exists ? url.resourceValues(forKeys: [.fileSizeKey]).fileSize : 0), bytes <= 4096,
               bytes == 0 || ((try? AVAudioFile(forReading: url).length) ?? 0) == 0 {
                // Remove the journal first so a partial cleanup cannot strand a missing audio file.
                try FileManager.default.removeItem(at: journal)
                active = nil; heldDuration = 0; screen = .home
                notice = "Couldn't start recording. Try again."
                if exists {
                    do { try FileManager.default.removeItem(at: url) }
                    catch { logRecordingError(error, step: "removeEmptyAudio") }
                }
                recordingLog.notice("Cleared empty recording recovery")
                return
            }
            try finalize(entry)
            active = nil; screen = .saved
            notice = "An interrupted recording was saved on this watch."
            changed()
        } catch {
            logRecordingError(error, step: "recover")
            notice = "An interrupted recording is still on this watch. Retry saving before recording again."
        }
    }
}

enum WatchAction { case start, pause, resume, stop }
enum WatchRecorderLayout {
    static let bottomClearance = 12.0, orbGap = 12.0, voiceGap = 10.0
    static func diameter(compact: Bool) -> Double { compact ? 88 : 96 }
}
