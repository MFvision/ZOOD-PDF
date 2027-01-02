#if DEBUG
import notify
import PDFKit
import UIKit
import UIKit.UIGestureRecognizerSubclass

/// What reached the pages, for a test that asks why a touch did nothing. A
/// test of two fingers on an iPad's simulator saw the page stand still
/// (2026-12-31) and could not say whether the fingers never came or ZOOD
/// ignored them. Debug builds only, and only when a test names the file:
/// `-warraqTouchLog <path>`. It watches and takes no part: no other gesture
/// waits for it or loses to it.
final class TouchLog: UIGestureRecognizer {
    private var file: URL?
    private weak var pinch: UIGestureRecognizer?
    private var moves = 0
    private var steps = 0

    static func watch(_ pages: UIView) {
        let arguments = ProcessInfo.processInfo.arguments
        guard let flag = arguments.firstIndex(of: "-warraqTouchLog"), arguments.indices.contains(flag + 1) else { return }
        let log = TouchLog(target: nil, action: nil)
        log.file = URL(filePath: arguments[flag + 1])
        log.cancelsTouchesInView = false
        log.delaysTouchesEnded = false
        pages.addGestureRecognizer(log)
        Task {
            try? await Task.sleep(for: .seconds(3))
            guard let window = pages.window else { return }
            // The middle of the pages, for two fingers to come down in: a
            // pinch on the whole page began on the bar above it. It takes no
            // touch of its own. Clear of the pen's palette at the pages' foot:
            // a finger on it was one finger on the page.
            let area = pages.convert(pages.bounds, to: window)
            let middle = UIView(frame: area.insetBy(dx: area.width * 0.2, dy: area.height * 0.32))
            middle.isUserInteractionEnabled = false
            middle.isAccessibilityElement = true
            middle.accessibilityIdentifier = "touch.middle"
            window.addSubview(middle)
        }
    }

    override func canPrevent(_ other: UIGestureRecognizer) -> Bool { false }
    override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesBegan(touches, with: event)
        // PDFKit makes its scroll view anew with the layout, so it is asked
        // for at each touch.
        if let found = scroller?.pinchGestureRecognizer, found !== pinch {
            found.addTarget(self, action: #selector(pinched(_:)))
            pinch = found
        }
        (moves, steps) = (0, 0)
        note("down, \(numberOfTouches) here, \(event.allTouches?.count ?? 0) on the screen at \(places(event))")
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesMoved(touches, with: event)
        moves += 1
    }

    private func places(_ event: UIEvent) -> String {
        (event.allTouches ?? []).map { touch in
            let at = touch.location(in: view)
            return "(\(Int(at.x)) \(Int(at.y)))"
        }.sorted().joined(separator: " ")
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesEnded(touches, with: event)
        lifted("up", event)
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesCancelled(touches, with: event)
        lifted("taken away", event)
    }

    private func lifted(_ how: String, _ event: UIEvent) {
        let busy = (event.allTouches?.first?.gestureRecognizers ?? []).filter { $0 !== self && $0.state != .possible && $0.state != .failed }
        note("\(how) at \(places(event)) after \(moves) moves\(busy.isEmpty ? "" : ", heard by \(busy.map { "\(type(of: $0)) \($0.state.rawValue)" }.joined(separator: ", "))")")
        let down = (event.allTouches ?? []).contains { $0.phase != .ended && $0.phase != .cancelled }
        guard !down else { return }
        state = .failed
        // A zoom let go of settles after the fingers are gone.
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(1))
            self?.note("at rest")
        }
    }

    @objc private func pinched(_ gesture: UIPinchGestureRecognizer) {
        if gesture.state == .changed {
            steps += 1
            // The first few say whether the pages follow the fingers.
            if steps <= 3 { note("pinch goes on by \(gesture.scale)") }
            return
        }
        note("pinch \(gesture.state == .began ? "began" : "ended") by \(gesture.scale) after \(steps) steps")
    }

    private var scroller: UIScrollView? {
        (view as? PDFView)?.documentView?.superview as? UIScrollView ?? view as? UIScrollView
    }

    /// One line, which ends with how far the pages are zoomed.
    private func note(_ what: String) {
        guard let file else { return }
        guard let pages = view as? PDFView else {
            if let scroller { return Self.write("\(what), a bare scroll view, now \(scroller.zoomScale)\n", to: file) }
            return
        }
        let inner = scroller.map { "scroll view \($0.zoomScale) of \($0.minimumZoomScale) to \($0.maximumZoomScale)\($0.isZooming ? " zooming" : "")" } ?? "no scroll view"
        let line = "\(what), \(inner), \(pages.autoScales ? "fitted" : "free"), from \(pages.minScaleFactor) to \(pages.maxScaleFactor), now \(pages.scaleFactor)\n"
        Self.write(line, to: file)
    }

    /// The file a test named.
    private static let named: URL? = {
        let arguments = ProcessInfo.processInfo.arguments
        guard let flag = arguments.firstIndex(of: "-warraqTouchLog"), arguments.indices.contains(flag + 1) else { return nil }
        return URL(filePath: arguments[flag + 1])
    }()

    /// A line from elsewhere in the app, for a test that named the file.
    static func say(_ what: String) {
        if let named { write("\(what)\n", to: named) }
    }

    /// Tells the test that a list begins to glide, the moment it does: a test
    /// that waited a set time came before the flick or after the glide.
    static func glideBegins() {
        if named != nil { notify_post("app.warraq.glide") }
    }

    private static func write(_ line: String, to file: URL) {
        guard let handle = try? FileHandle(forWritingTo: file) else { return }
        defer { try? handle.close() }
        _ = try? handle.seekToEnd()
        try? handle.write(contentsOf: Data(line.utf8))
    }
}
#endif
