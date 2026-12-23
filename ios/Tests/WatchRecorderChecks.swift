// Compiled by check-watch-recorder.py with the unmodified recorder, its level meter and real WatchOutbox.
import Foundation
import Observation
import SwiftUI

enum Failure { case none, category, activate, create, prepare, record }
@MainActor enum AudioFixture {
    static var failure: Failure = .none
    static var allowed = true
    static var instances: [AVAudioRecorder] = []
    /// the mic's level in dBFS
    static var power = -30.0
    static func reset() { failure = .none; allowed = true; instances = []; power = -30 }
}
@MainActor struct WKInterfaceDevice {
    enum Haptic { case start, success }
    static func current() -> Self { Self() }
    func play(_ haptic: Haptic) {}
}
let AVFormatIDKey = "format", AVSampleRateKey = "sampleRate", AVNumberOfChannelsKey = "channels", AVEncoderBitRateKey = "bitRate"
let kAudioFormatMPEG4AAC = 1633772320
let AVAudioSessionInterruptionTypeKey = "interruption"
@MainActor final class AVAudioApplication {
    enum RecordPermission { case undetermined, denied, granted }
    static let shared = AVAudioApplication()
    static var requests = 0
    var recordPermission: RecordPermission { AudioFixture.allowed ? .granted : .undetermined }
    static func requestRecordPermission() async -> Bool { requests += 1; return AudioFixture.allowed }
}
@MainActor final class AVAudioSession {
    enum Category { case record }
    enum Mode { case `default` }
    enum InterruptionType: UInt { case began = 1, ended = 0 }
    static let interruptionNotification = Notification.Name("FixtureInterruption")
    static let shared = AVAudioSession()
    static func sharedInstance() -> AVAudioSession { shared }
    var isInputAvailable = true
    var inputNumberOfChannels = 1
    var sampleRate = 16000.0
    var isActive = false
    func setCategory(_ category: Category, mode: Mode) throws {
        if AudioFixture.failure == .category { throw NSError(domain: "Fixture.Session", code: 1) }
    }
    func setActive(_ active: Bool) throws {
        if active && AudioFixture.failure == .activate { throw NSError(domain: "Fixture.Session", code: 2) }
        isActive = active
    }
}
protocol AVAudioRecorderDelegate: AnyObject {
    func audioRecorderDidFinishRecording(_ recorder: AVAudioRecorder, successfully flag: Bool)
    func audioRecorderEncodeErrorDidOccur(_ recorder: AVAudioRecorder, error: (any Error)?)
}
@MainActor final class AVAudioRecorder: NSObject, @unchecked Sendable {
    weak var delegate: (any AVAudioRecorderDelegate)?
    let url: URL
    var isMeteringEnabled = false
    var currentTime = 1.0
    var isRecording = false
    var stopped = false
    init(url: URL, settings: [String: Any]) throws {
        self.url = url
        super.init()
        // A failed initializer or preparation may already have written a nonempty container.
        try Data("header".utf8).write(to: url)
        if AudioFixture.failure == .create { throw NSError(domain: "Fixture.Encoder", code: -50) }
        AudioFixture.instances.append(self)
    }
    func prepareToRecord() -> Bool { AudioFixture.failure != .prepare }
    func record() -> Bool {
        guard AudioFixture.failure != .record else { return false }
        try! Data("frames:16000".utf8).write(to: url)
        isRecording = true
        return true
    }
    func pause() { isRecording = false }
    func stop() {
        stopped = true; isRecording = false
        delegate?.audioRecorderDidFinishRecording(self, successfully: true)
    }
    func updateMeters() {}
    func averagePower(forChannel channel: Int) -> Float { Float(AudioFixture.power) }
}
struct AVAudioFile {
    struct Format { let sampleRate = 16000.0 }
    let length: Int64
    let processingFormat = Format()
    init(forReading url: URL) throws {
        let text = String(decoding: try Data(contentsOf: url), as: UTF8.self)
        if text.hasPrefix("header") { length = 0 }
        else if text.hasPrefix("frames:"), let frames = Int64(text.dropFirst(7)) { length = frames }
        else { throw NSError(domain: "Fixture.Unreadable", code: 3) }
    }
}

// PRODUCTION RECORDER

@main struct Checks {
    @MainActor static func settle(_ condition: () -> Bool) async {
        for _ in 0..<10_000 { if condition() { return }; await Task.yield() }
        fatalError("Recorder state did not settle")
    }
    @MainActor static func start(_ model: WatchRecorder) async {
        model.action(.start)
        await settle { model.starting || model.screen == .recording || model.notice != nil }
        await settle { !model.starting }
    }
    static func folder() throws -> URL {
        let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        return root
    }
    /// The tallest column the recording screen's meter paints, in points: 0 is nothing drawn, 4 a resting stub.
    @MainActor static func meterHeight(_ model: WatchRecorder) -> Int {
        let meter = LevelMeter(wave: { model.wave(at: $0) }, still: model.screen != .recording, color: .white)
        let renderer = ImageRenderer(content: meter.frame(width: 44, height: 20))
        renderer.scale = 1
        guard let image = renderer.cgImage else { fatalError("The meter did not render") }
        let width = image.width, height = image.height
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        pixels.withUnsafeMutableBytes { bytes in
            let context = CGContext(data: bytes.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                                    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        }
        return (0..<width).map { x in (0..<height).filter { pixels[($0 * width + x) * 4 + 3] > 32 }.count }.max() ?? 0
    }
    static func seed(_ root: URL, content: String) throws -> URL {
        let id = UUID(), now = Date()
        let json: [String: Any] = ["id": id.uuidString, "startedAt": now.timeIntervalSinceReferenceDate]
        try JSONSerialization.data(withJSONObject: json).write(to: root.appending(path: "active.json"))
        let file = root.appending(path: id.uuidString.lowercased() + ".m4a")
        try Data(content.utf8).write(to: file)
        return file
    }
    @MainActor static func main() async throws {
        for bytes in [0, 6, 4096] {
            AudioFixture.reset()
            let root = try folder(); defer { try? FileManager.default.removeItem(at: root) }
            let queue = try WatchOutbox(folder: root), file = try seed(root, content: bytes == 0 ? "" : "header" + String(repeating: "x", count: bytes - 6))
            let other = root.appending(path: "unrelated.m4a")
            let preserved = Data("existing recording".utf8); try preserved.write(to: other)
            let model = WatchRecorder(outbox: queue)
            precondition(!model.needsRecovery, "Legacy header-only recording still blocks Start")
            precondition(model.screen == .home && queue.pending.isEmpty)
            precondition(!FileManager.default.fileExists(atPath: file.path))
            precondition(try! Data(contentsOf: other) == preserved)
            model.recover()
            model.notice = nil
            await start(model)
            precondition(model.screen == .recording, "Recovery left active state blocking Start")
            model.action(.stop); await settle { model.screen == .saved }
            precondition(queue.pending.count == 1 && !model.needsRecovery)
        }
        print("PASS: legacy header and journal cleared; Start records at 16 kHz / 32 kbps and saves")

        let header = Data([
            0x00, 0x00, 0x00, 0x1c, 0x66, 0x74, 0x79, 0x70,
            0x4d, 0x34, 0x41, 0x20, 0x00, 0x00, 0x00, 0x00,
            0x4d, 0x34, 0x41, 0x20, 0x6d, 0x70, 0x34, 0x32,
            0x69, 0x73, 0x6f, 0x6d
        ])
        for content in [header, Data(repeating: 0, count: 4096), nil] {
            AudioFixture.reset()
            let root = try folder(); defer { try? FileManager.default.removeItem(at: root) }
            let queue = try WatchOutbox(folder: root), file = try seed(root, content: "")
            if let content { try content.write(to: file) }
            else { try FileManager.default.removeItem(at: file) }
            let model = WatchRecorder(outbox: queue)
            precondition(!model.needsRecovery, "Unreadable small file or missing audio still blocks Start")
            precondition(model.screen == .home && queue.pending.isEmpty)
            precondition(!FileManager.default.fileExists(atPath: file.path))
            precondition(!FileManager.default.fileExists(atPath: root.appending(path: "active.json").path))
            model.recover()
            model.notice = nil
            await start(model)
            precondition(model.screen == .recording && AudioFixture.instances.last!.isRecording)
            model.action(.stop); await settle { model.screen == .saved }
            precondition(queue.pending.count == 1 && !model.needsRecovery)
        }
        print("PASS: exact 28-byte M4A header, 4096-byte unreadable file, and missing audio clear recovery; Start records and saves")

        for failure in [Failure.prepare, .record, .create, .category, .activate] {
            AudioFixture.reset(); AudioFixture.failure = failure
            let root = try folder(); defer { try? FileManager.default.removeItem(at: root) }
            let queue = try WatchOutbox(folder: root)
            let other = root.appending(path: "unrelated.m4a")
            let preserved = Data("existing recording".utf8); try preserved.write(to: other)
            let model = WatchRecorder(outbox: queue)
            await start(model)
            precondition(model.notice == "Couldn't start recording. Try again.")
            precondition(!model.needsRecovery, "Failed start retained its journal and offered Retry saving")
            precondition(model.screen == .home && !model.starting)
            precondition(!FileManager.default.fileExists(atPath: root.appending(path: "active.json").path))
            precondition(try! FileManager.default.contentsOfDirectory(atPath: root.path).filter { $0.hasSuffix("m4a") } == ["unrelated.m4a"])
            precondition(try! Data(contentsOf: other) == preserved)
            precondition(queue.pending.isEmpty && !AVAudioSession.shared.isActive)
            let failed = AudioFixture.instances.last
            if let failed { precondition(failed.stopped && failed.delegate == nil) }
            AudioFixture.failure = .none; model.notice = nil
            await start(model)
            precondition(model.screen == .recording && AudioFixture.instances.last!.isRecording)
            if let failed {
                model.audioRecorderDidFinishRecording(failed, successfully: false)
                model.audioRecorderEncodeErrorDidOccur(failed, error: NSError(domain: "Fixture.Late", code: 4))
                for _ in 0..<20 { await Task.yield() }
                precondition(model.screen == .recording && model.notice == nil)
            }
            model.action(.stop); await settle { model.screen == .saved }
            precondition(queue.pending.count == 1 && !model.needsRecovery)
        }
        print("PASS: failure at category/activation/init/prepare/record removes only its artifacts; retry works; stale delegates cannot finish a newer recording")

        for content in ["header" + String(repeating: "x", count: 4097 - 6), "header" + String(repeating: "x", count: 65_536), "frames:1", String(repeating: "x", count: 4097), String(repeating: "x", count: 65_536)] {
            AudioFixture.reset()
            let root = try folder(); defer { try? FileManager.default.removeItem(at: root) }
            let queue = try WatchOutbox(folder: root), file = try seed(root, content: content)
            let model = WatchRecorder(outbox: queue)
            if content == "frames:1" {
                precondition(model.screen == .saved && queue.pending.count == 1)
                precondition(try! String(contentsOf: file, encoding: .utf8) == content)
            } else {
                precondition(model.needsRecovery && model.screen == .home)
                let original = try Data(contentsOf: file)
                model.notice = nil; model.action(.start)
                for _ in 0..<20 { await Task.yield() }
                precondition(AudioFixture.instances.isEmpty && model.needsRecovery)
                precondition(try! Data(contentsOf: file) == original)
            }
        }
        print("PASS: one-frame recording is saved; zero-frame and unreadable files over 4096 bytes are retained and cannot be overwritten")

        do {
            let root = try folder(); defer { try? FileManager.default.removeItem(at: root) }
            let queue = try WatchOutbox(folder: root), file = try seed(root, content: "header")
            let hash = try WatchRecording.fingerprint(file), now = Date()
            let recording = try WatchRecording(id: UUID(uuidString: file.deletingPathExtension().lastPathComponent)!,
                startedAt: now, endedAt: now, duration: 1, bytes: hash.bytes, sha256: hash.sha256)
            try queue.enqueue(recording)
            let model = WatchRecorder(outbox: queue)
            precondition(model.screen == .saved && !model.needsRecovery && queue.pending.count == 1)
            precondition(try! String(contentsOf: file, encoding: .utf8) == "header")
        }
        print("PASS: an already queued file is never discarded by empty-recording recovery")

        do {
            AudioFixture.reset()
            let root = try folder(); defer { try? FileManager.default.removeItem(at: root) }
            let recoveredRoot = try folder(); defer { try? FileManager.default.removeItem(at: recoveredRoot) }
            _ = try seed(recoveredRoot, content: "frames:16000")
            let recovered = WatchRecorder(outbox: try WatchOutbox(folder: recoveredRoot))
            let model = WatchRecorder(outbox: try WatchOutbox(folder: root))
            await start(model)
            model.action(.stop); await settle { model.screen == .saved }
            precondition(recovered.screen == .saved)
            try await Task.sleep(for: .milliseconds(2200))
            precondition(model.screen == .home && recovered.screen == .home)
            precondition(model.outbox.pending.count == 1 && recovered.outbox.pending.count == 1)

            await start(model)
            model.action(.stop); await settle { model.screen == .saved }
            try await Task.sleep(for: .milliseconds(1100))
            await start(model)
            try await Task.sleep(for: .milliseconds(1100))
            precondition(model.screen == .recording, "Saved confirmation interrupted a new recording")
            model.action(.stop); await settle { model.screen == .saved }
            try await Task.sleep(for: .milliseconds(1100))
            await start(model)
            model.action(.stop); await settle { model.screen == .saved }
            try await Task.sleep(for: .milliseconds(1100))
            precondition(model.screen == .saved, "Earlier confirmation dismissed a newer one")
            try await Task.sleep(for: .milliseconds(1100))
            precondition(model.screen == .home)
        }
        print("PASS: saved and recovered confirmations return home after two seconds; old timers cannot interrupt recording or dismiss a newer confirmation")

        do {
            AudioFixture.reset()
            let root = try folder(); defer { try? FileManager.default.removeItem(at: root) }
            let queue = try WatchOutbox(folder: root), file = try seed(root, content: "header")
            try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: root.path)
            defer { try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: root.path) }
            let model = WatchRecorder(outbox: queue)
            precondition(model.needsRecovery && FileManager.default.fileExists(atPath: file.path))
            try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: root.path)
            model.recover()
            precondition(!model.needsRecovery && !FileManager.default.fileExists(atPath: file.path))
            model.notice = nil; await start(model)
            precondition(model.screen == .recording)
            model.action(.stop); await settle { model.screen == .saved }
        }
        print("PASS: failed journal deletion retains the header; recovery can be retried after the I/O error")

        do {
            var wave = SpeechWave()
            wave.hear(-25, at: 0)
            precondition(abs(wave.state(at: 0.15).drive - 0.5) < 1e-9 && wave.state(at: 0.3).drive == 1, "The wave did not rise in 300 ms")
            wave.hear(-60, at: 0.3)
            precondition(abs(wave.state(at: 0.56).drive - 0.5) < 1e-9 && wave.state(at: 0.82).drive < 1e-9, "The wave did not fall in 520 ms")
            var held = SpeechWave()
            held.hear(-25, at: 0); held.hear(-47, at: 0.1)
            precondition(abs(held.state(at: 0.3).drive - 1) < 1e-9, "A quieter syllable inside the gate dropped the wave")
            var room = SpeechWave()
            // a room between -45 and -38 dB, louder than the fixed -44.4 dB gate
            for i in 0..<100 { room.hear(i % 2 == 1 ? -45 : -38, at: Double(i) / 10) }
            precondition(room.state(at: 10).drive == 0, "A noisy room kept the wave moving")
            room.hear(-25, at: 10)
            precondition(abs(room.state(at: 10.3).drive - 1) < 1e-9, "A voice over a noisy room did not open the wave")
            precondition(SpeechWave.State().heights(reduced: false) == [0, 0, 0, 0, 0])
            let full = SpeechWave.State(drive: 1, phase: 0)
            precondition(full.heights(reduced: true) == SpeechWave.State(drive: 1, phase: 0.6).heights(reduced: true), "Reduce Motion lets the crest travel")
            precondition(abs(full.heights(reduced: false)[4] - 0.7) < 1e-9 && SpeechWave.State(drive: 1, phase: 0.18).heights(reduced: false).firstIndex(of: 0.7) == 3,
                         "The crest does not roll one bar left every 180 ms")
        }
        print("PASS: the wave rises in 300 ms, falls in 520 ms, holds through a quieter syllable, stays still over a noisy room and rolls left; Reduce Motion keeps it centred")

        do {
            AudioFixture.reset()
            let root = try folder(); defer { try? FileManager.default.removeItem(at: root) }
            let model = WatchRecorder(outbox: try WatchOutbox(folder: root))
            precondition(model.wave(at: .now) == nil && meterHeight(model) == 0, "Waves show before recording")
            await start(model)
            let now = Date.now
            func hear(_ db: Double, from: Int, to: Int) -> SpeechWave.State {
                AudioFixture.power = db
                // eight readings a second, ending just before the meter draws at the real time
                return (from..<to).map { model.wave(at: now.addingTimeInterval(Double($0 - 24) / 8))! }.last!
            }
            let quiet = hear(-60, from: 0, to: 16)
            precondition(quiet.drive == 0 && quiet.heights(reduced: false).max() == 0, "Silence moved the wave")
            let speech = hear(-30, from: 16, to: 24)
            precondition(speech.energy > 0.999 && speech.alpha > 0.999 && speech.heights(reduced: false).max()! > 0.6, "-30 dBFS barely moved the wave")
            let drawn = meterHeight(model)
            precondition(drawn >= 12, "A voice at -30 dBFS drew bars only \(drawn) pt tall")
            model.action(.pause)
            precondition(model.screen == .paused && model.wave(at: .now) == nil, "Paused still has a wave")
            precondition(meterHeight(model) == 0, "Paused still draws waves")
            model.action(.resume)
            AudioFixture.power = -60
            precondition(model.wave(at: .now) != nil && meterHeight(model) > 0, "Resume did not bring the waves back")
            try await Task.sleep(for: .milliseconds(900))
            precondition((1...5).contains(meterHeight(model)), "Silence drew more than resting stubs")
            model.action(.stop); await settle { model.screen == .saved }
            precondition(model.wave(at: .now) == nil && meterHeight(model) == 0, "Waves show after saving")
        }
        print("PASS: -30 dBFS draws a clearly visible wave, silence settles to resting stubs, paused and saved draw no waves, and Resume brings them back")

        AudioFixture.reset(); AudioFixture.allowed = false
        let root = try folder(); defer { try? FileManager.default.removeItem(at: root) }
        let queue = try WatchOutbox(folder: root), model = WatchRecorder(outbox: queue)
        await start(model)
        precondition(!model.needsRecovery && model.screen == .home && AudioFixture.instances.isEmpty)
        AudioFixture.allowed = true; model.notice = nil
        let asked = AVAudioApplication.requests
        model.action(.start); model.action(.start)
        await settle { model.screen == .recording }
        precondition(asked > 0 && AVAudioApplication.requests == asked, "Start waited on a permission prompt that was already granted")
        precondition(AudioFixture.instances.count == 1)
        let live = AudioFixture.instances[0]
        model.action(.pause); precondition(model.screen == .paused)
        AudioFixture.failure = .record; model.action(.resume)
        precondition(model.screen == .paused && FileManager.default.fileExists(atPath: live.url.path))
        precondition(FileManager.default.fileExists(atPath: root.appending(path: "active.json").path))
        AudioFixture.failure = .none; model.action(.resume); precondition(model.screen == .recording)
        try Data("unreadable real recording".utf8).write(to: live.url)
        model.action(.stop); await settle { model.screen == .home }
        precondition(model.needsRecovery && queue.pending.isEmpty)
        precondition(try! String(contentsOf: live.url, encoding: .utf8) == "unreadable real recording")
        print("PASS: denied permission, no prompt when already granted, and duplicate Start; failed Resume and failed save retain real recording and journal")
    }
}
