import Foundation
import UIKit

/// What a UI test may set from the command line, in Debug builds only.
@MainActor
enum DebugLaunch {
    private static var seeded = false

    /// `-warraqProfileJSON '{"nameArabic": …}'` seeds the autofill profile
    /// (an empty string clears it), so a test need not type it. Release
    /// builds ignore the argument.
    static func seedProfile() {
        #if DEBUG
        // Read from the arguments themselves: UserDefaults parses a value
        // that starts with "{" as a property list, not as the JSON it is.
        let arguments = ProcessInfo.processInfo.arguments
        guard !seeded, let flag = arguments.firstIndex(of: "-warraqProfileJSON"), arguments.indices.contains(flag + 1) else { return }
        let json = arguments[flag + 1]
        seeded = true
        let store = ProfileStore()
        if json.isEmpty {
            try? store.delete()
        } else if let profile = try? JSONDecoder().decode(Profile.self, from: Data(json.utf8)) {
            try? store.save(profile)
        }
        #endif
    }

    /// MEASURING: what happened since the last line, and things done differently.
    static func note(_ what: String) {
        #if DEBUG
        asks.say(what)
        #endif
    }

    static func trying(_ name: String) -> Bool {
        (UserDefaults.standard.string(forKey: "warraqTry") ?? "").split(separator: ",").contains(Substring(name))
    }

    #if DEBUG
    nonisolated fileprivate static let asks = Asks()

    /// How often the whole window asked to be laid out again.
    nonisolated fileprivate final class Asks: @unchecked Sendable {
        private let lock = NSLock()
        private var total = 0

        var count: Int { lock.withLock { total } }
        func add() { lock.withLock { total += 1 } }
        private var notes: [String] = []
        func say(_ what: String) { lock.withLock { if notes.count < 30 { notes.append(what + "@\(total)") } } }
        func said() -> String { lock.withLock { defer { notes = [] }; return notes.isEmpty ? "" : " [" + notes.joined(separator: ", ") + "]" } }
    }

    private static func countAsks() {
        guard let asked = class_getInstanceMethod(UIView.self, #selector(UIView.setNeedsLayout)),
              let counted = class_getInstanceMethod(UIView.self, #selector(UIView.warraqSetNeedsLayout)) else { return }
        method_exchangeImplementations(asked, counted)
    }
    #endif

    /// `-warraqHoldups <file>` writes down each time the screen's own thread
    /// did not answer for a quarter of a second or more: when, for how long,
    /// and how much the app computed meanwhile. A test on a slow Mac timed out
    /// while a shared file opened (iPad, 2026-12-31), and nothing told a busy
    /// app from a busy Mac: a held thread with little computed is the Mac,
    /// or the app waiting for something. After two seconds it leaves its
    /// number in `/tmp/warraq-held`, and `ios-compile.yml` then writes down
    /// what the thread was doing. It also says how often the whole window
    /// asked to be laid out meanwhile: fewer than 100 times as a file opens,
    /// and thousands while its columns never settle, on any Mac.
    static func watchHoldups() {
        #if DEBUG
        guard let path = UserDefaults.standard.string(forKey: "warraqHoldups"), !path.isEmpty else { return }
        countAsks()
        Thread.detachNewThread {
            func computed() -> Double {
                var usage = rusage()
                getrusage(RUSAGE_SELF, &usage)
                return Double(usage.ru_utime.tv_sec + usage.ru_stime.tv_sec) + Double(usage.ru_utime.tv_usec + usage.ru_stime.tv_usec) / 1_000_000
            }
            let begun = Date()
            var lines: [String] = []
            func write(_ line: String) {
                lines.append(line)
                try? lines.joined(separator: "\n").write(toFile: path, atomically: true, encoding: .utf8)
            }
            while lines.count < 500 {
                let asked = Date()
                let before = computed()
                let already = asks.count
                let answered = DispatchSemaphore(value: 0)
                DispatchQueue.main.async { answered.signal() }
                func said(_ word: String) -> String {
                    String(format: "at %.1f s %@ %.2f s, computed %.2f s, laid out %d times",
                           asked.timeIntervalSince(begun), word, Date().timeIntervalSince(asked), computed() - before, asks.count - already)
                }
                if answered.wait(timeout: .now() + 2) == .timedOut {
                    try? String(getpid()).write(toFile: "/tmp/warraq-held", atomically: true, encoding: .utf8)
                    while answered.wait(timeout: .now() + 5) == .timedOut { write(said("still held after") + asks.said()) }
                }
                if Date().timeIntervalSince(asked) >= 0.25 { write(said("held") + asks.said()) }
                Thread.sleep(forTimeInterval: 0.05)
            }
        }
        #endif
    }
}

#if DEBUG
extension UIView {
    /// Stands in for `setNeedsLayout` while `-warraqHoldups` listens.
    @objc fileprivate func warraqSetNeedsLayout() {
        if window?.rootViewController?.viewIfLoaded === self { DebugLaunch.asks.add() }
        warraqSetNeedsLayout()
    }
}
#endif
