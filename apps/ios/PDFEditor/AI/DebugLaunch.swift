import Foundation
import UIKit
import UIKit.UIGestureRecognizerSubclass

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

    #if DEBUG
    nonisolated fileprivate static let asks = Asks()

    /// How often the whole window asked to be laid out again.
    nonisolated fileprivate final class Asks: @unchecked Sendable {
        private let lock = NSLock()
        private var total = 0

        var count: Int { lock.withLock { total } }
        func add() { lock.withLock { total += 1 } }

        private var notes: [(Date, String)] = []
        func note(_ words: String) { lock.withLock { notes.append((Date(), words)) } }
        func takeNotes() -> [(Date, String)] {
            lock.withLock {
                defer { notes = [] }
                return notes
            }
        }
    }

    private static var listening = false

    /// `-warraqBusy after` keeps the screen's own thread busy for 0.4 seconds
    /// each time a finger comes down, `-warraqBusy throughout` for most of
    /// every second: a press must count all the same. On a busy Mac one press
    /// on Close and one on Summarize did nothing (2027-01-01).
    fileprivate static let busy = UserDefaults.standard.string(forKey: "warraqBusy") ?? ""

    fileprivate static func fingerCameDown() {
        guard busy == "after" else { return }
        DispatchQueue.main.async { usleep(400_000) }
    }

    private static func stayBusy() {
        guard busy == "throughout" else { return }
        Timer.scheduledTimer(withTimeInterval: 0.9, repeats: true) { _ in usleep(800_000) }
    }

    /// Each finger that reaches the app, where and on what: a press a screen
    /// test made that did nothing (Close, a switch; iPad, 2027-01-01) either
    /// never came or was not answered, and nothing told which.
    private static func noteTouches() {
        NotificationCenter.default.addObserver(forName: UIWindow.didBecomeKeyNotification, object: nil, queue: .main) { told in
            guard let window = told.object as? UIWindow else { return }
            MainActor.assumeIsolated {
                guard window.gestureRecognizers?.contains(where: { $0 is TouchNotes }) != true else { return }
                let notes = TouchNotes(target: nil, action: nil)
                notes.cancelsTouchesInView = false
                notes.delaysTouchesEnded = false
                notes.delegate = notes
                window.addGestureRecognizer(notes)
            }
        }
    }

    private static func countAsks() {
        guard let asked = class_getInstanceMethod(UIView.self, #selector(UIView.setNeedsLayout)),
              let counted = class_getInstanceMethod(UIView.self, #selector(UIView.warraqSetNeedsLayout)) else { return }
        method_exchangeImplementations(asked, counted)
    }
    #endif

    /// A line in the `-warraqHoldups` file. Nothing in a release build.
    static func note(_ words: @autoclosure () -> String) {
        #if DEBUG
        if listening { asks.note(words()) }
        #endif
    }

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
        listening = true
        countAsks()
        noteTouches()
        stayBusy()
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
                    while answered.wait(timeout: .now() + 5) == .timedOut { write(said("still held after")) }
                }
                if Date().timeIntervalSince(asked) >= 0.25 { write(said("held")) }
                for (when, words) in asks.takeNotes() {
                    write(String(format: "at %.1f s ", when.timeIntervalSince(begun)) + words)
                }
                Thread.sleep(forTimeInterval: 0.05)
            }
        }
        #endif
    }
}

#if DEBUG
/// Writes down the fingers on a window and takes none of them.
private final class TouchNotes: UIGestureRecognizer, UIGestureRecognizerDelegate {
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        true
    }

    private func note(_ word: String, _ touches: Set<UITouch>, _ event: UIEvent) {
        guard let touch = touches.first, let window = view else { return }
        let point = touch.location(in: window)
        let under = window.hitTest(point, with: event)
        let kind = under.map { String(describing: type(of: $0)) } ?? "nothing"
        DebugLaunch.note("finger \(word) at \(Int(point.x)), \(Int(point.y)) on \(kind.prefix(60))")
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        note("down", touches, event)
        DebugLaunch.fingerCameDown()
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        note("up", touches, event)
        state = .failed
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        note("taken away", touches, event)
        state = .failed
    }
}

extension UIView {
    /// Stands in for `setNeedsLayout` while `-warraqHoldups` listens.
    @objc fileprivate func warraqSetNeedsLayout() {
        if window?.rootViewController?.viewIfLoaded === self { DebugLaunch.asks.add() }
        warraqSetNeedsLayout()
    }
}
#endif
