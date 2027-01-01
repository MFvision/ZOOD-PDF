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

    /// What was drawn or measured, and how often, since the last time asked:
    /// a screen that never settles shows up as one of these in the hundreds.
    static func count(_ what: @autoclosure () -> String) {
        #if DEBUG
        if drawn.on { drawn.add(what()) }
        #endif
    }

    /// How long one call kept the screen waiting, in the same file.
    static func timed<T>(_ what: String, _ work: () -> T) -> T {
        let begun = Date()
        defer { count(String(format: "TOOK %@ %.2f s", what, Date().timeIntervalSince(begun))) }
        return work()
    }

    /// `-warraqTry <name>`: one thing done differently, to see which of them
    /// lets the iPad's screen settle.
    static func trying(_ name: String) -> Bool {
        #if DEBUG
        tried.contains(name)
        #else
        false
        #endif
    }

    #if DEBUG
    nonisolated private static let tried = Set((UserDefaults.standard.string(forKey: "warraqTry") ?? "").split(separator: ",").map(String.init))

    /// Counts every view that is laid out (L) or asks to be (D), by kind and size.
    private static func countLayouts() {
        func swap(_ one: Selector, _ other: Selector) {
            guard let a = class_getInstanceMethod(UIView.self, one), let b = class_getInstanceMethod(UIView.self, other) else { return }
            method_exchangeImplementations(a, b)
        }
        swap(#selector(UIView.layoutSublayers(of:)), #selector(UIView.warraqLayoutSublayers(of:)))
        swap(#selector(UIView.setNeedsLayout), #selector(UIView.warraqSetNeedsLayout))
    }

    static let drawn = Drawn()

    final class Drawn: @unchecked Sendable {
        let on = UserDefaults.standard.string(forKey: "warraqHoldups") != nil
        private let lock = NSLock()
        private var counts: [String: Int] = [:]

        func add(_ what: String) {
            lock.withLock { counts[what, default: 0] += 1 }
        }

        func summary() -> String {
            lock.withLock {
                defer { counts = [:] }
                let layouts = counts.filter { $0.key.hasPrefix("L ") || $0.key.hasPrefix("D ") }
                let most = Array(counts.filter { layouts[$0.key] == nil }.sorted { $0.value > $1.value }.prefix(10))
                    + Array(layouts.filter { $0.value >= 15 }.sorted { $0.value > $1.value }.prefix(36))
                return most.isEmpty ? "" : " [" + most.map { "\($0.key) x\($0.value)" }.joined(separator: ", ") + "]"
            }
        }
    }
    #endif

    /// `-warraqHoldups <file>` writes down each time the screen's own thread
    /// did not answer for a quarter of a second or more: when, for how long,
    /// and how much the app computed meanwhile. A test on a slow Mac timed out
    /// while a shared file opened (iPad, 2026-12-31), and nothing told a busy
    /// app from a busy Mac: a held thread with little computed is the Mac,
    /// or the app waiting for something. After two seconds it leaves its
    /// number in `/tmp/warraq-held`, and `ios-compile.yml` then writes down
    /// what the thread was doing.
    static func watchHoldups() {
        #if DEBUG
        guard let path = UserDefaults.standard.string(forKey: "warraqHoldups"), !path.isEmpty else { return }
        countLayouts()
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
                let answered = DispatchSemaphore(value: 0)
                DispatchQueue.main.async { answered.signal() }
                func said(_ word: String) -> String {
                    String(format: "at %.1f s %@ %.2f s, computed %.2f s", asked.timeIntervalSince(begun), word, Date().timeIntervalSince(asked), computed() - before)
                }
                if answered.wait(timeout: .now() + 2) == .timedOut {
                    func ask() { if tried.isEmpty { try? String(getpid()).write(toFile: "/tmp/warraq-held", atomically: true, encoding: .utf8) } }
                    ask()
                    while answered.wait(timeout: .now() + 5) == .timedOut {
                        write(said("still held after") + drawn.summary())
                        ask()
                    }
                }
                if Date().timeIntervalSince(asked) >= 0.25 { write(said("held") + drawn.summary()) } else { _ = drawn.summary() }
                Thread.sleep(forTimeInterval: 0.05)
            }
        }
        #endif
    }
}

#if DEBUG
extension UIView {
    private static var kinds: [ObjectIdentifier: String] = [:]

    /// The kind and the size, short: SwiftUI's own run to hundreds of letters.
    private var said: String {
        let kind = ObjectIdentifier(type(of: self))
        let name = Self.kinds[kind] ?? String(String(describing: type(of: self)).prefix(64))
        Self.kinds[kind] = name
        return String(format: "%@ %.0fx%.0f", name, bounds.width, bounds.height)
    }

    @objc fileprivate func warraqLayoutSublayers(of layer: CALayer) {
        DebugLaunch.count("L " + said)
        warraqLayoutSublayers(of: layer)
    }

    @objc fileprivate func warraqSetNeedsLayout() {
        DebugLaunch.count("D " + said)
        warraqSetNeedsLayout()
    }
}
#endif
