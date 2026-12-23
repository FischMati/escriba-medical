import LocalAuthentication
import SwiftUI
import UIKit
import os
import YogurtKit

@main
struct YogurtApp: App {
    @State private var model = AppModel.open()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            Group {
                if let model {
                    RootView().environment(model)
                } else {
                    Text(S.storeFailed).foregroundStyle(Theme.muted).multilineTextAlignment(.center).padding(32)
                }
            }
            .onOpenURL { RecordingNavigation.shared.open($0) }
            .onChange(of: phase) { _, phase in
                if phase == .active && model == nil { model = AppModel.open() }
            }
        }
    }
}

/// One meetings file: the Store the main actor writes to, and a second connection that reads off the main thread.
@MainActor final class Library {
    let store: Store
    let reader: StoreReader
    let folder: URL

    init(folder: URL) throws {
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = folder.appending(path: "yogurt.sqlite")
        store = try Store(url: url)
        // opened after the writer, which creates the file
        reader = try StoreReader(url: url)
        self.folder = folder
    }

    /// Bytes of everything kept in the folder. Walks the files, so call it off the main thread.
    nonisolated static func spaceUsed(in folder: URL) -> Int64 {
        let files = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: [.totalFileAllocatedSizeKey])
        var total: Int64 = 0
        while let url = files?.nextObject() as? URL {
            total += Int64((try? url.resourceValues(forKeys: [.totalFileAllocatedSizeKey]))?.totalFileAllocatedSize ?? 0)
        }
        return total
    }
}

/// Reads for the screens on their own SQLite connection, so a long transcript or a search never holds up scrolling.
/// The file is in WAL mode, so these reads see every write the main Store has committed.
actor StoreReader {
    private let store: Store

    init(url: URL) throws { store = try Store(url: url) }

    struct Note: Sendable {
        var meeting: Meeting?
        var notes: Notes?
        var folders: [Folder]
        var inFolders: [String]
        var hasTranscript = false
    }

    func note(_ id: String) -> Note {
        Note(meeting: store.meeting(id), notes: store.notes(id), folders: store.folders(), inFolders: store.folderIds(of: id),
             hasTranscript: store.hasSegments(id))
    }

    func segments(_ id: String) -> [Segment] { store.segments(id) }

    /// where a meeting's transcript says what an Ask answer took from its notes
    func moment(_ id: String, claim: String) -> Int? { CitedMoment.atMs(claim: claim, segments: store.segments(id)) }

    func searchCatalog(ownCompanyDomain: String?) throws -> SearchCatalog {
        try Task.checkCancellation()
        return try store.searchCatalog(ownCompanyDomain: ownCompanyDomain)
    }

    func titles(_ query: MeetingSearch) throws -> [Meeting] {
        try Task.checkCancellation()
        return try store.searchTitles(query)
    }

    func results(_ query: MeetingSearch, offset: Int) throws -> SearchPage {
        try Task.checkCancellation()
        return try store.searchResults(query, limit: 50, offset: offset)
    }
}

/// The phone's meetings and whatever keeps them in sync. One per app, on the main actor like the Store.
@MainActor @Observable
final class AppModel {
    /// held for the life of the process: a recording started from Shortcuts while Yogurt is out of sight needs it
    static private(set) var current: AppModel?
    var recording: RecordingController?
    /// the real meetings
    let library: Library
    /// the real sync with the paired computer
    let sync: SyncEngine
    @ObservationIgnored private var watchReceiver: WatchReceiver?
    #if DEBUG
    /// "Try with sample meetings" and the screenshot launch arguments, in a file of their own
    let preview: PreviewSyncEngine
    let samples: Library
    #endif

    /// What the screens talk to: the preview while it is showing something, else the real engine.
    var engine: any SyncEngineProtocol {
        #if DEBUG
        if previewing { return preview }
        #endif
        return sync
    }

    /// The meetings the screens show: the sample file while samples are on.
    var store: Store { current.store }
    var reader: StoreReader { current.reader }
    var storeFolder: URL { current.folder }

    private var current: Library {
        #if DEBUG
        if previewing { return samples }
        #endif
        return library
    }

    #if DEBUG
    private var previewing: Bool { preview.status != .notPaired || !preview.discovered.isEmpty }

    init(library: Library, sync: SyncEngine, preview: PreviewSyncEngine, samples: Library) {
        self.library = library; self.sync = sync; self.preview = preview; self.samples = samples
        Self.current = self
        Task { await RecordingActivity.recover() }
    }
    #else
    init(library: Library, sync: SyncEngine) {
        self.library = library; self.sync = sync
        Self.current = self
        Task { await RecordingActivity.recover() }
    }
    #endif

    static func open() -> AppModel? {
        if let current { return current }
        guard UIApplication.shared.isProtectedDataAvailable else { return nil }
        let support = URL.applicationSupportDirectory
        // nothing can still be sharing an export from before this launch
        ShareFiles.clearOld(all: true)
        let vault = KeychainVault()
        // the Keychain outlives deleting the app: a fresh install starts unpaired
        LeftoverPairing.forget(vault: vault, protectedDataAvailable: UIApplication.shared.isProtectedDataAvailable)
        guard let library = try? Library(folder: support.appending(path: "Yogurt", directoryHint: .isDirectory)) else { return nil }
        var config = SyncConfig()
        config.appVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
        config.phoneName = UIDevice.current.name
        let sync = SyncEngine(store: library.store, vault: vault, network: LiveNetwork(), config: config)
        // a recording goes once its draft notes and title are written, so the computer gets them with it
        sync.holdsUpload = { PhoneDrafts.shared.isWriting($0) }
        #if DEBUG
        guard let samples = try? Library(folder: support.appending(path: "Yogurt samples", directoryHint: .isDirectory)) else { return nil }
        let model = AppModel(library: library, sync: sync, preview: PreviewSyncEngine(store: samples.store), samples: samples)
        model.applyLaunchArguments()
        model.startWatchReceiver()
        return model
        #else
        let model = AppModel(library: library, sync: sync)
        model.startWatchReceiver()
        return model
        #endif
    }

    private func startWatchReceiver() {
        do { watchReceiver = try WatchReceiver(model: self) }
        catch { Logger(subsystem: "so.yogurt.ios", category: "watch-transfer").error("Watch inbox unavailable: \(String(describing: error), privacy: .public)") }
    }

    func resumeWatchTransfers() {
        if watchReceiver == nil { startWatchReceiver() }
        watchReceiver?.process()
    }

    #if DEBUG
    /// Launch arguments for checking screens in the simulator, e.g. `-sample YES -previewStatus offline`.
    private func applyLaunchArguments() {
        let d = UserDefaults.standard
        if d.bool(forKey: "sample"), !preview.showingSamples { preview.loadSamples() }
        if d.bool(forKey: "sample"), d.string(forKey: "openMeeting") == "sample-room" {
            var transcript = LiveTranscript.roomPreview
            transcript.update("Leo said he can review it on Friday.", startMs: 56_000, endMs: 59_000, isFinal: true)
            let room = LocalRecording(id: "sample-room", title: "Beta launch", startedAt: Date.now.addingTimeInterval(-60),
                                      endedAt: .now, attendees: [], audioURL: PreviewTone.url, myNotes: "",
                                      transcript: transcript.lines, summary: "Ship the beta on Thursday.")
            try? samples.store.saveLocalRecording(room)
        }
        if d.bool(forKey: "previewComputer") {
            preview.showDiscovered([PreviewSyncEngine.demoComputer, DiscoveredDesktop(id: "imac", name: "Studio iMac", pairing: false)])
        }
        switch d.string(forKey: "previewStatus") {
        case "offline": preview.show(.offline(PreviewSyncEngine.computerName, lastSync: Date().addingTimeInterval(-7200)))
        case "syncing": preview.show(.connected(PreviewSyncEngine.computerName, syncing: 12))
        case "searching": preview.show(.searching)
        case "error": preview.show(.error(SyncEngine.unrecognised))
        default: break
        }
    }
    #endif

    /// Goes up when sync lands something or the phone itself changes the Store; screens read again when it does.
    var revision: Int { engine.revision &+ edits }
    private var edits = 0

    /// An edit made on this iPhone is in the Store: show it everywhere now, even with no computer to sync with.
    func edited() { edits &+= 1 }

    func waitsToSync(_ id: String) -> Bool {
        guard engine.status.isPaired, !store.staysOnPhone(id) else { return false }
        if case .connected = engine.status { return false }
        return true
    }

    /// Queues an edit for the computer and returns any feedback needed while it waits.
    @discardableResult
    func send(_ op: Op) throws -> String? {
        try store.enqueue(PendingOp(op))
        edited()
        Task { await engine.syncNow() }
        return waitsToSync(op.meetingId) ? S.changeQueued : nil
    }

    func registerTrashUndo(_ id: String, with manager: UndoManager, notice: @escaping (String) -> Void) {
        manager.registerUndo(withTarget: self) { [store] model in
            guard model.store === store, store.meeting(id)?.trashedAt != nil else { return }
            do {
                if let message = try model.send(Op(kind: .restore, meetingId: id)) { notice(message) }
            } catch { notice(S.notSaved) }
        }
        manager.setActionName(S.moveToTrash)
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var phase
    /// read once: onboarding marks itself seen as soon as it starts, and stays up until it's finished
    @State private var onboarding = !UserDefaults.standard.bool(forKey: "onboarded")
    @State private var lock = LockController()

    var body: some View {
        ZStack {
            if onboarding {
                OnboardingView {
                    UserDefaults.standard.set(true, forKey: "onboarded")
                    withAnimation(.easeOut(duration: 0.3)) { onboarding = false }
                }
                .transition(.opacity)
            } else {
                HomeView().transition(.opacity)
            }
        }
        .background(Theme.bg)
        // VoiceOver can't read the meetings behind the lock
        .accessibilityHidden(lock.showing || lock.revealing)
        .onAppear { lock.attach() }
        .onChange(of: phase, initial: true) { _, now in
            lock.phaseChanged(now)
            // sync runs only while Yogurt is on screen; a brief inactive (Control Centre) keeps the connection
            if now == .active { model.resumeWatchTransfers(); model.sync.setForeground(true) }
            if now == .background { model.sync.setForeground(false); ShareFiles.clearOld() }
        }
    }
}

// The storyboard, opaque window backing and drip share the Record button's appearance colors.
private let lockPurple = Color("LaunchPurple")

/// The Face ID lock, above sheets. Background snapshots get a cover; temporary system alerts leave the UI alone.
@MainActor @Observable
final class LockController: NSObject {
    private(set) var locked = false
    private(set) var covered = false
    private(set) var failure: String?
    private(set) var presentation = LockPhase.waiting
    private(set) var revealing = false
    @ObservationIgnored private var asked = false
    @ObservationIgnored private var window: UIWindow?
    @ObservationIgnored private var revealWindow: UIWindow?
    @ObservationIgnored private var reveal: UnlockRevealState?
    @ObservationIgnored private var context: LAContext?

    /// The toggle is on and this iPhone can check its owner (a passcode is set). Without one the lock could never open.
    var enabled: Bool { UserDefaults.standard.bool(forKey: "lockWithFaceID") && LockController.available }
    var showing: Bool { enabled && (locked || covered) }

    static var available: Bool { LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) }

    override init() { super.init(); locked = enabled }

    func attach() {
        guard window == nil,
              let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else { return }
        let w = UIWindow(windowScene: scene)
        w.windowLevel = .alert + 1
        let host = UIHostingController(rootView: LockLayer(lock: self))
        // opaque from the first frame, so the app switcher never catches it half drawn
        host.view.backgroundColor = UIColor(lockPurple)
        w.backgroundColor = UIColor(lockPurple)
        w.rootViewController = host
        w.isHidden = true
        window = w
        NotificationCenter.default.addObserver(self, selector: #selector(didEnterBackground(_:)),
                                               name: UIScene.didEnterBackgroundNotification, object: scene)
        update()
    }

    @objc private func didEnterBackground(_ notification: Notification) {
        phaseChanged(.background)
        // UIKit snapshots after this notification returns; don't wait for SwiftUI's scene-phase delivery.
        guard showing, let host = window?.rootViewController as? UIHostingController<LockLayer> else { return }
        UIView.performWithoutAnimation {
            host.rootView = LockLayer(lock: self)
            host.view.setNeedsLayout()
            host.view.layoutIfNeeded()
        }
    }

    func phaseChanged(_ phase: ScenePhase) {
        // no scene yet on the first appear: try again now
        attach()
        switch phase {
        case .active:
            covered = false
            if locked && enabled && !asked { asked = true; Task { await authenticate() } }
        case .inactive:
            break
        case .background:
            // The snapshot must never catch the cover fading in.
            var transaction = Transaction()
            transaction.disablesAnimations = true
            withTransaction(transaction) {
                context?.invalidate()
                context = nil
                if enabled { locked = true; covered = true; asked = false; failure = nil }
                presentation = .waiting
            }
        @unknown default: break
        }
        if !enabled { locked = false; covered = false }
        update()
    }

    func authenticate() async {
        guard enabled, locked, !covered, context == nil else { return }
        let attempt = LAContext()
        context = attempt
        asked = true
        presentation = .authenticating
        failure = nil
        var unlocked = false
        var message: String?
        do {
            unlocked = try await attempt.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: S.unlockReason)
        } catch let e as LAError where e.code == .userCancel || e.code == .systemCancel || e.code == .appCancel {
            // they chose not to; the Unlock button stays
        } catch {
            message = S.unlockFailed
        }
        // A background/replay may have replaced this attempt while Face ID was completing.
        guard context === attempt else { return }
        context = nil
        locked = !unlocked
        failure = message
        presentation = unlocked ? .waiting : .retry
        update()
    }

    private func update() {
        guard let window else { return }
        let hidden = !showing
        if !hidden {
            // Raise the opaque cover before discarding an interrupted reveal.
            window.isHidden = false
            window.makeKey()
            if revealing { finishReveal() }
            if locked { prepareReveal() }
            return
        }
        if !enabled { finishReveal() }
        guard window.isHidden != hidden else { return }
        window.isHidden = true
        // Success can precede scene activation: start only after showing is false AND the lock window is hidden.
        if let reveal {
            revealing = true
            revealWindow?.makeKey()
            if let revealWindow { reveal.start(in: revealWindow) }
        } else {
            restoreKeyWindow()
        }
    }

    private func prepareReveal() {
        guard reveal == nil, let scene = window?.windowScene else { return }
        let state = UnlockRevealState()
        let w = UIWindow(windowScene: scene)
        w.windowLevel = .alert + 0.5
        let host = UIHostingController(rootView: UnlockReveal(state: state) { [weak self, weak state] in
            guard let self, self.reveal === state else { return }
            self.finishReveal(focusRecord: true)
        })
        host.view.backgroundColor = .clear
        w.backgroundColor = .clear
        w.rootViewController = host
        reveal = state
        revealWindow = w
        w.isHidden = false
    }

    private func finishReveal(focusRecord: Bool = false) {
        let target = focusRecord && !showing ? reveal?.recordTarget : nil
        let destination = revealWindow
        reveal?.cancel()
        revealWindow?.isHidden = true
        revealWindow = nil
        reveal = nil
        revealing = false
        if !showing { restoreKeyWindow() }
        if UIAccessibility.isVoiceOverRunning, let target, let destination {
            Task { @MainActor [weak self, weak target] in
                // Let SwiftUI unhide the real accessibility tree before moving focus.
                await Task.yield()
                guard let self, !self.showing, !self.revealing,
                      let target, target.frame(in: destination) != nil else { return }
                target.focus()
            }
        }
    }

    private func restoreKeyWindow() {
        window?.windowScene?.windows.first {
            $0 !== window && $0 !== revealWindow && !$0.isHidden && $0.windowLevel == .normal
        }?.makeKey()
    }
}

enum LockPhase: String {
    case waiting, authenticating, retry
    var showsControls: Bool { self == .retry }
}

/// What the lock window shows: a plain cover while Yogurt is in the switcher, the Unlock screen once it's locked.
struct LockLayer: View {
    let lock: LockController
    var body: some View {
        ZStack {
            if lock.showing {
                lockPurple.ignoresSafeArea()
                if lock.covered || !lock.locked {
                    LaunchCover()
                } else {
                    LockView(phase: lock.presentation, failure: lock.failure) { Task { await lock.authenticate() } }
                }
            }
        }
        .animation(.easeOut(duration: 0.18), value: lock.locked)
        .tint(Theme.accent)
    }
}

/// Shares the static launch screen's artwork and full-screen centre.
struct LaunchCover: View {
    var body: some View {
        LockLogo()
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background { LockBackground() }
            .ignoresSafeArea()
            .accessibilityHidden(true)
    }
}

struct LockLogo: View {
    static let width: CGFloat = 48
    static let height: CGFloat = width * 325.014519338 / 363

    var body: some View {
        Image("LaunchMark").resizable().frame(width: Self.width, height: Self.height)
    }
}

struct LockBackground: View {
    var body: some View {
        lockPurple.ignoresSafeArea()
    }
}

/// Covers the meetings until Face ID (or the passcode) says it's the owner.
struct LockView: View {
    var phase: LockPhase = .waiting
    let failure: String?
    let unlock: () -> Void
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Group {
            if phase.showsControls {
                controls
            } else {
                LaunchCover()
                    .overlay {
                        if phase == .authenticating {
                            GeometryReader { viewport in
                                ProgressView().tint(.white).controlSize(.small)
                                    .position(x: viewport.size.width / 2, y: viewport.size.height / 2 + LockLogo.height / 2 + 36)
                                    .accessibilityLabel(S.unlockReason)
                                    .accessibilityIdentifier("unlock-progress")
                            }
                            .ignoresSafeArea()
                        }
                    }
            }
        }
        .accessibilityAddTraits(.isModal)
    }

    private var controls: some View {
        GeometryReader { viewport in
            VStack(spacing: 0) {
                ScrollViewReader { scroll in
                    ScrollView {
                        VStack(spacing: 0) {
                            if !typeSize.isAccessibilitySize {
                                LockLogo()
                                    .accessibilityHidden(true)
                                    // Keep the mark at the full-screen centre, independent of the title and bottom action.
                                    .padding(.top, max(24, (viewport.size.height - viewport.safeAreaInsets.top + viewport.safeAreaInsets.bottom - LockLogo.height) / 2))
                            }
                            Text(S.locked)
                                .font(.title3.weight(.medium))
                                .foregroundStyle(.white)
                                .multilineTextAlignment(.center)
                                .fixedSize(horizontal: false, vertical: true)
                                .padding(.top, 24)
                            Spacer(minLength: typeSize.isAccessibilitySize ? 16 : 32)
                            if let failure {
                                Text(failure).font(.subheadline)
                                    .foregroundStyle(.white)
                                    .multilineTextAlignment(.center)
                                    .fixedSize(horizontal: false, vertical: true)
                                    .padding(.bottom, 16)
                                    .id("unlock-failure")
                                    .accessibilityIdentifier("unlock-failure")
                            }
                            if !typeSize.isAccessibilitySize { unlockButton }
                        }
                        .padding(.horizontal, 32)
                        .frame(minHeight: typeSize.isAccessibilitySize ? nil : viewport.size.height)
                    }
                    .scrollBounceBehavior(.basedOnSize)
                    .onChange(of: failure, initial: true) { _, message in
                        if typeSize.isAccessibilitySize, message != nil {
                            scroll.scrollTo("unlock-failure", anchor: .bottom)
                        }
                    }
                }
                if typeSize.isAccessibilitySize {
                    unlockButton
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 32)
                        .padding(.top, 16)
                }
            }
        }
        .background { LockBackground() }
    }

    private var unlockButton: some View {
        Button(action: unlock) {
            Text(S.unlock).padding(.vertical, 14)
        }
        .buttonStyle(PrimaryButtonStyle(
            background: .white,
            foreground: lockPurple))
        .accessibilityIdentifier("unlock")
        .padding(.bottom, 24)
    }
}
