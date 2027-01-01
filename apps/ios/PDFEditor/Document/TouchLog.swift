#if DEBUG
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
    private static var plainWindow: UIWindow?

    static func watch(_ pages: PDFView) {
        let arguments = ProcessInfo.processInfo.arguments
        guard let flag = arguments.firstIndex(of: "-warraqTouchLog"), arguments.indices.contains(flag + 1) else { return }
        let log = TouchLog(target: nil, action: nil)
        log.file = URL(filePath: arguments[flag + 1])
        log.cancelsTouchesInView = false
        log.delaysTouchesEnded = false
        pages.addGestureRecognizer(log)
        let file = plainWindow == nil && arguments.contains("-warraqPlainPages") ? pages.document?.dataRepresentation() : nil
        Task {
            try? await Task.sleep(for: .seconds(3))
            guard let window = pages.window else { return }
            // Every touch in the window, and what it landed on.
            let all = TouchLog(target: nil, action: nil)
            all.file = log.file
            all.cancelsTouchesInView = false
            all.delaysTouchesEnded = false
            window.addGestureRecognizer(all)
            // The middle of the pages, for two fingers to come down in: a
            // pinch on the whole page began on the bar above it. It takes no
            // touch of its own.
            let area = pages.convert(pages.bounds, to: window)
            let middle = UIView(frame: area.insetBy(dx: area.width * 0.2, dy: area.height * 0.2))
            middle.isUserInteractionEnabled = false
            middle.isAccessibilityElement = true
            middle.accessibilityIdentifier = "touch.middle"
            window.addSubview(middle)
            // `-warraqPlainPages`: PDFKit's own view of the same file over
            // everything, with nothing of ZOOD's on it. What fails there too
            // is PDFKit's or the simulator's.
            guard plainWindow == nil, let file, let scene = window.windowScene else { return }
            let plain = PDFView()
            plain.autoScales = true
            plain.document = PDFDocument(data: file)
            let controller = UIViewController()
            controller.view = plain
            let over = UIWindow(windowScene: scene)
            over.windowLevel = .alert + 1
            over.rootViewController = controller
            over.isHidden = false
            plainWindow = over
            if arguments.contains("free") {
                plain.layoutIfNeeded()
                let scale = plain.scaleFactor
                plain.autoScales = false
                plain.scaleFactor = scale
            }
            watch(plain)
        }
    }

    override func canPrevent(_ other: UIGestureRecognizer) -> Bool { false }
    override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesBegan(touches, with: event)
        // PDFKit makes its scroll view anew with the layout, so it is asked
        // for at each touch.
        let scroller = (view as? PDFView)?.documentView?.superview as? UIScrollView
        if let found = scroller?.pinchGestureRecognizer, found !== pinch {
            found.addTarget(self, action: #selector(pinched(_:)))
            pinch = found
        }
        (moves, steps) = (0, 0)
        var on: [String] = []
        var at = touches.first?.view
        while let one = at, on.count < 8 {
            on.append("\(type(of: one))")
            at = one.superview
        }
        note("down, \(numberOfTouches) here, \(event.allTouches?.count ?? 0) on the screen at \(places(event)) on \(on.joined(separator: " < "))")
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
        note("\(how) at \(places(event)) after \(moves) moves")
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

    /// One line, which ends with how far the pages are zoomed.
    private func note(_ what: String) {
        guard let file else { return }
        guard let pages = view as? PDFView else { return write("window: \(what)\n", to: file) }
        let scroller = pages.documentView?.superview as? UIScrollView
        let inner = scroller.map { "scroll view \($0.zoomScale) of \($0.minimumZoomScale) to \($0.maximumZoomScale)\($0.isZooming ? " zooming" : "")" } ?? "no scroll view"
        let line = "\(what), \(inner), \(pages.autoScales ? "fitted" : "free"), from \(pages.minScaleFactor) to \(pages.maxScaleFactor), now \(pages.scaleFactor)\n"
        write(line, to: file)
    }

    private func write(_ line: String, to file: URL) {
        guard let handle = try? FileHandle(forWritingTo: file) else { return }
        defer { try? handle.close() }
        _ = try? handle.seekToEnd()
        try? handle.write(contentsOf: Data(line.utf8))
    }
}
#endif
