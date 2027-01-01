import Foundation
import PencilKit
import SwiftUI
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
        // What the press brought up, if anything: a sheet asked for and never
        // shown looks the same from outside as a press that did nothing.
        let root = (view as? UIWindow)?.rootViewController
        Task {
            try? await Task.sleep(for: .seconds(3))
            let over = root?.presentedViewController.map { String(describing: type(of: $0)).prefix(60) } ?? "nothing"
            DebugLaunch.note("finger's press, 3 s later: \(over) is over the screen")
        }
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

extension View {
    /// `-warraqStoreShots 1`: the signature in the App Store's pictures, for
    /// nobody's name. A screen test's finger draws straight lines only.
    func signedForTheStore(_ drawing: Binding<PKDrawing>) -> some View {
        #if DEBUG
        return onGeometryChange(for: CGSize.self, of: { $0.size }, action: { size in
            guard UserDefaults.standard.bool(forKey: "warraqStoreShots"), size.width > 100, drawing.wrappedValue.strokes.isEmpty else { return }
            drawing.wrappedValue = StoreSignature.drawing(in: size)
        })
        #else
        return self
        #endif
    }
}

#if DEBUG
/// Five joined loops, the first and the fourth tall, leaning to the right, and
/// a line under them.
@MainActor
private enum StoreSignature {
    static func drawing(in size: CGSize) -> PKDrawing {
        // On an iPad the sheet is wide: the signature keeps its shape.
        let width = min(size.width, size.height * 1.9)
        let left = (size.width - width) / 2
        func place(_ point: CGPoint) -> CGPoint {
            CGPoint(x: left + point.x * width, y: point.y * size.height)
        }
        return PKDrawing(strokes: [stroke(loops().map(place)), stroke(line().map(place))])
    }

    private static func loops() -> [CGPoint] {
        (0...220).map { step -> CGPoint in
            let t = Double(step) / 220
            let turn = t * 2 * Double.pi * 5.25
            let first = 0.30 * exp(-pow((t - 0.08) / 0.10, 2))
            let fourth = 0.12 * exp(-pow((t - 0.62) / 0.07, 2))
            let tall = (first + 0.10 + fourth) * min(1, (1 - t) / 0.12)
            let y = 0.56 - tall * (1 - cos(turn)) * 0.625
            let tail = max(0, t - 0.9)
            let along = 0.11 + 0.60 * t + tail
            let lean = (0.56 - y) * 0.16
            return CGPoint(x: along + 0.04 * sin(turn) * (1 - 0.3 * t) + lean, y: y)
        }
    }

    private static func line() -> [CGPoint] {
        (0...80).map { step -> CGPoint in
            let t = Double(step) / 80
            return CGPoint(x: 0.20 + 0.64 * t, y: 0.70 + 0.035 * sin(Double.pi * t + 2.6) - 0.07 * t * t)
        }
    }

    /// Thicker as the pen goes down the page, thin at both ends.
    private static func stroke(_ points: [CGPoint]) -> PKStroke {
        let last = points.count - 1
        let path = points.enumerated().map { index, point -> PKStrokePoint in
            let before = points[max(0, index - 1)]
            let down = max(-1, min(1, Double(point.y - before.y) / 3))
            let ends = min(1, Double(index + 6) / 14, Double(last - index + 5) / 14)
            let thick = max(1.8, 2.6 + 1.5 * down) * ends
            return PKStrokePoint(
                location: point, timeOffset: Double(index) * 0.008, size: CGSize(width: thick, height: thick),
                opacity: 1, force: 1, azimuth: 0, altitude: .pi / 2
            )
        }
        return PKStroke(ink: PKInk(.pen, color: .black), path: PKStrokePath(controlPoints: path, creationDate: Date()))
    }
}
#endif
