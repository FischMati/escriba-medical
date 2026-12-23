import Foundation

struct RecordingActivityLine: Codable, Hashable, Sendable, Identifiable {
    let id: Int
    var text: String
}

struct RecordingActivityState: Codable, Hashable, Sendable {
    static let transcriptSetting = "showTranscriptOnLockScreen"
    // shortcut: force-quit may leave a stale card; revisit if iOS offers dismissal without a running process.
    static let freshness: TimeInterval = 20
    let updatedAt: Date
    let elapsed: TimeInterval
    let paused: Bool
    let showsTranscript: Bool
    let transcript: String
    let lines: [RecordingActivityLine]?

    init(elapsed: TimeInterval, paused: Bool, transcript: String, showsTranscript: Bool,
         now: Date = .now, lines: [RecordingActivityLine]? = nil) {
        updatedAt = now
        self.elapsed = max(0, elapsed)
        self.paused = paused
        self.showsTranscript = showsTranscript
        self.lines = showsTranscript ? lines.map { rows in
            Array(rows.suffix(3)).map { .init(id: $0.id, text: Self.bounded($0.text)) }
        } : []
        self.transcript = showsTranscript ? Self.bounded(self.lines?.last?.text ?? transcript) : ""
    }

    private static func bounded(_ text: String) -> String {
        var words = String(text.suffix(160))
        // JSON escapes and multiscalar characters count toward ActivityKit's 4 KB limit.
        while (try! JSONEncoder().encode(words)).count > 600 { words.removeFirst() }
        return words
    }

    var visibleLines: [RecordingActivityLine] {
        guard showsTranscript else { return [] }
        return lines ?? (transcript.isEmpty ? [] : [.init(id: 0, text: transcript)])
    }

    static func visibleCount(rowHeight: Double, availableHeight: Double = 80) -> Int {
        guard rowHeight > 0, availableHeight >= rowHeight else { return 0 }
        return min(3, Int((availableHeight + 4) / (rowHeight + 4)))
    }

    static func showsTranscript(in defaults: UserDefaults) -> Bool {
        defaults.object(forKey: transcriptSetting) as? Bool ?? true
    }

    var timerStart: Date { updatedAt.addingTimeInterval(-elapsed) }
    var expiresAt: Date { updatedAt.addingTimeInterval(Self.freshness) }
    var elapsedText: String {
        let seconds = Int(elapsed)
        return seconds < 3600
            ? String(format: "%d:%02d", seconds / 60, seconds % 60)
            : String(format: "%d:%02d:%02d", seconds / 3600, seconds / 60 % 60, seconds % 60)
    }
}

enum RecordingCommand: Sendable { case start, stop, toggle, togglePause }

enum RecordingIntentError: LocalizedError {
    case openApp, activitiesOff, failed(String)

    var errorDescription: String? {
        switch self {
        case .openApp: String(localized: "Open Yogurt to start recording.")
        case .activitiesOff: String(localized: "Allow Live Activities for Yogurt in Settings.")
        case .failed(let message): message
        }
    }
}
