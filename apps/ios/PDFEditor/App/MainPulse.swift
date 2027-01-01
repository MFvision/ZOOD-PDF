#if DEBUG && targetEnvironment(simulator)
import UIKit

/// A beat a second from the main thread, for the Mac that runs the screen
/// tests: `scripts/ios/watch-stuck.sh` reads it, and when it stops while the
/// app is in front, writes down what the app was doing. A test only said
/// "timed out" of a screen that had stopped answering after a signature was
/// placed (iPad, 2026-12-31). Not in the app people get.
@MainActor
enum MainPulse {
    private static var timer: Timer?
    private static var away = false
    nonisolated private static let file = "/tmp/warraq-pulse-\(ProcessInfo.processInfo.processIdentifier)"

    static func start() {
        guard timer == nil else { return }
        keepLogApart()
        let timer = Timer(timeInterval: 1, repeats: true) { _ in
            MainActor.assumeIsolated { beat() }
        }
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
        // iOS holds an app that is not in front still: that is no fault.
        let center = NotificationCenter.default
        center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated {
                away = true
                try? FileManager.default.removeItem(atPath: file)
            }
        }
        center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated {
                away = false
                beat()
            }
        }
    }

    /// What the app and the system write to its log goes to a file in a screen
    /// test, not to the Mac's test program: that reads it when it has the time,
    /// and the app stood still until then. Seen on the iPad as a signature was
    /// placed (run 53110368201): in 154 of 156 samples the main thread waited
    /// to write SwiftUI's "cycle detected", with a fifth of a processor used.
    /// On a real iPad nothing reads that log and nothing waits.
    private static func keepLogApart() {
        guard CommandLine.arguments.contains(where: { $0.hasPrefix("-warraq") }) else { return }
        let log = open("/tmp/warraq-log-\(ProcessInfo.processInfo.processIdentifier)", O_WRONLY | O_CREAT | O_TRUNC, 0o644)
        guard log >= 0 else { return }
        dup2(log, STDERR_FILENO)
        close(log)
    }

    private static func beat() {
        guard !away else { return }
        try? Data("\(Date.now.timeIntervalSince1970)".utf8).write(to: URL(filePath: file))
    }
}
#endif
