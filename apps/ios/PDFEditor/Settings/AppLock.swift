import LocalAuthentication
import Observation
import SwiftUI
import UIKit

/// The app lock: Face ID or Touch ID (the passcode as the fallback) before
/// the app shows anything, when it is turned on in Settings. Off by
/// default. Locks when the app leaves the foreground; unlocks with the
/// system's own prompt.
///
/// One lock for the whole app, laid over every window it has in a window of
/// its own, above alerts. It used to be drawn over the Library's own view:
/// a sheet or a full screen left open stayed in front of it, and a document
/// in a second iPad window, or one handed over by Files or Mail, had no lock
/// at all (2026-12-31).
@MainActor @Observable
final class AppLock {
    static let shared = AppLock()

    enum State: Equatable {
        case unlocked
        case locked
        case failed(LocalizedStringKey)
    }

    /// The window over one of the app's windows, and the one that had the
    /// keyboard before it.
    private struct Cover {
        let window: UIWindow
        weak var before: UIWindow?
    }

    private(set) var state: State
    @ObservationIgnored private var checking = false
    /// Face ID is asked for by itself once each time the app is locked; after
    /// a "no" it is the Unlock button that asks, or the prompt's own coming
    /// and going would ask for ever.
    @ObservationIgnored private var asks: Bool
    /// By scene.
    @ObservationIgnored private var covers: [String: Cover] = [:]

    private init() {
        #if DEBUG
        // A test that turned the lock on left the app locked for every test
        // after it (2027-01-01). `-appLock 1` on the command line still holds.
        if UserDefaults.standard.bool(forKey: "warraqFresh") || UserDefaults.standard.bool(forKey: "warraqReset")
            || UserDefaults.standard.string(forKey: "warraqOpen") != nil {
            UserDefaults.standard.removeObject(forKey: SettingsKey.appLock)
        }
        #endif
        let on = UserDefaults.standard.bool(forKey: SettingsKey.appLock)
        state = on ? .locked : .unlocked
        asks = on
    }

    /// Called once, before the first window is made.
    func start() {
        // The whole app out of sight, not one window of two.
        on(UIApplication.didEnterBackgroundNotification) { $0.lock() }
        on(UIApplication.didBecomeActiveNotification) { $0.askOnce() }
        // A window made or brought back while the app is locked.
        on(UIScene.willConnectNotification) { $0.coverAll() }
        on(UIScene.willEnterForegroundNotification) { $0.coverAll() }
        on(UIScene.didActivateNotification) { $0.coverAll() }
    }

    private func on(_ name: Notification.Name, _ act: @escaping @MainActor (AppLock) -> Void) {
        NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { act(AppLock.shared) }
        }
    }

    var isEnabled: Bool {
        UserDefaults.standard.bool(forKey: SettingsKey.appLock)
    }

    /// What this device can do: "Face ID", "Touch ID" or nothing.
    static var biometryName: String? {
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) else { return nil }
        switch context.biometryType {
        case .faceID: return "Face ID"
        case .touchID: return "Touch ID"
        case .opticID: return "Optic ID"
        default: return nil
        }
    }

    /// The policy to unlock with: biometrics where the device has them
    /// (the passcode is the system's own fallback on a device), else the
    /// passcode; nil where there is neither.
    static var policy: LAPolicy? {
        if holds || opens { return .deviceOwnerAuthentication }
        let context = LAContext()
        var error: NSError?
        if context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) {
            return .deviceOwnerAuthenticationWithBiometrics
        }
        if context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) {
            return .deviceOwnerAuthentication
        }
        return nil
    }

    /// Whether the lock can be turned on: something to unlock with.
    static var canLock: Bool { policy != nil }

    /// A Debug run started with `-warraqLockHolds 1`: the lock can be turned
    /// on and nothing opens it. A simulator with no passcode has nothing to
    /// unlock with, so there the lock turned itself off while a test looked.
    private static var holds: Bool {
        #if DEBUG
        return UserDefaults.standard.bool(forKey: "warraqLockHolds")
        #else
        return false
        #endif
    }

    /// A Debug run started with `-warraqLockOpens 1`: the system's yes comes
    /// by itself after a moment, where no test can give a face or a passcode.
    private static var opens: Bool {
        #if DEBUG
        return UserDefaults.standard.bool(forKey: "warraqLockOpens")
        #else
        return false
        #endif
    }

    func lock() {
        guard isEnabled else { return }
        state = .locked
        asks = true
        coverAll()
    }

    private func askOnce() {
        guard asks, state != .unlocked else { return }
        asks = false
        Task { await unlock() }
    }

    /// Asks the system to unlock. Biometrics first, the passcode as the
    /// system's own fallback.
    func unlock() async {
        guard state != .unlocked, !checking else { return }
        checking = true
        defer { checking = false }
        if Self.holds {
            state = .failed("Not unlocked.")
            return
        }
        if Self.opens {
            try? await Task.sleep(for: .seconds(4))
            letIn()
            return
        }
        // The system's own prompt takes Strings; these two are localized as such.
        let context = LAContext()
        context.localizedCancelTitle = String(localized: "Cancel")
        guard let policy = Self.policy else {
            // Nothing to unlock with any more (the passcode was removed): the
            // lock cannot hold, so it is turned off rather than shutting the
            // person out of their own documents.
            UserDefaults.standard.set(false, forKey: SettingsKey.appLock)
            letIn()
            return
        }
        do {
            let ok = try await context.evaluatePolicy(policy, localizedReason: String(localized: "Unlock to open your documents."))
            if ok { letIn() } else { state = .failed("Not unlocked.") }
        } catch {
            state = .failed(LocalizedStringKey(error.localizedDescription))
        }
    }

    /// Opens what the lock covers. Only `unlock` calls it, and its test.
    func letIn() {
        state = .unlocked
        asks = false
        for cover in covers.values {
            cover.window.isHidden = true
            cover.before?.makeKey()
        }
        covers = [:]
    }

    // MARK: - The windows over the app's own

    private func coverAll() {
        guard state != .unlocked else { return }
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let open = Set(scenes.map { $0.session.persistentIdentifier })
        covers = covers.filter { open.contains($0.key) }
        for scene in scenes where scene.session.role == .windowApplication && covers[scene.session.persistentIdentifier] == nil {
            covers[scene.session.persistentIdentifier] = cover(scene)
        }
    }

    private func cover(_ scene: UIWindowScene) -> Cover {
        let before = scene.keyWindow
        let window = UIWindow(windowScene: scene)
        window.windowLevel = UIWindow.Level(rawValue: UIWindow.Level.alert.rawValue + 1)
        let screen = UIHostingController(rootView: LockScreen(lock: self).appEnvironment())
        screen.view.backgroundColor = .clear
        window.rootViewController = screen
        // VoiceOver reads what is in front, and not the documents behind.
        window.accessibilityViewIsModal = true
        window.isHidden = false
        // The keyboard goes with it: what is typed can't reach a field behind.
        if before != nil { window.makeKey() }
        return Cover(window: window, before: before)
    }
}

/// What is on screen while the app is locked: a blurred veil over the
/// content and one button.
struct LockScreen: View {
    let lock: AppLock

    var body: some View {
        ZStack {
            Rectangle().fill(.thickMaterial).ignoresSafeArea()
            VStack(spacing: Space.x6) {
                Image(systemName: "lock.fill")
                    .font(.system(size: 44, weight: .light))
                    .foregroundStyle(Surface.secondaryLabel)
                Text("Locked")
                    .font(TextStyle.title)
                if case let .failed(message) = lock.state {
                    Text(message)
                        .font(TextStyle.caption)
                        .foregroundStyle(Surface.secondaryLabel)
                        .multilineTextAlignment(.center)
                }
                Button {
                    Task { await lock.unlock() }
                } label: {
                    Label("Unlock", systemImage: AppLock.biometryName == "Touch ID" ? "touchid" : "faceid")
                }
                .buttonStyle(.borderedProminent)
                .accessibilityIdentifier("lock.unlock")
            }
            .padding(Space.x8)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("lock.screen")
    }
}
