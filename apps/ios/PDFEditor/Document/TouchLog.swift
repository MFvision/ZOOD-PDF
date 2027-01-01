#if DEBUG
import PDFKit
import SwiftUI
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
    private weak var pressed: UISwitch?
    private static var bareWindow: UIWindow?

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
            // Every touch in the window, and what it landed on.
            let all = TouchLog(target: nil, action: nil)
            all.file = log.file
            all.cancelsTouchesInView = false
            all.delaysTouchesEnded = false
            window.addGestureRecognizer(all)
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
            // `-warraqBareList`: switches over everything, with nothing of
            // ZOOD's around them. A press those miss too says nothing of ZOOD.
            guard arguments.contains("-warraqBareList"), bareWindow == nil, let scene = window.windowScene else { return }
            let controller = UIHostingController(rootView: BareList())
            let over = UIWindow(windowScene: scene)
            over.windowLevel = .alert + 1
            over.rootViewController = controller
            over.isHidden = false
            bareWindow = over
            watch(controller.view)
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
        var on: [String] = []
        var at = touches.first?.view
        pressed = nil
        while let one = at {
            if on.count < 8 { on.append("\(type(of: one))") }
            if pressed == nil { pressed = one as? UISwitch }
            at = one.superview
        }
        note("down \(late(event)) ms late, \(numberOfTouches) here, \(event.allTouches?.count ?? 0) on the screen at \(places(event)) on \(on.joined(separator: " < "))")
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesMoved(touches, with: event)
        moves += 1
    }

    /// How long the touch waited for the app to look at it.
    private func late(_ event: UIEvent) -> Int { Int((ProcessInfo.processInfo.systemUptime - event.timestamp) * 1000) }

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
        let busy = (event.allTouches?.first?.gestureRecognizers ?? []).filter { $0 !== self && (pressed != nil || ($0.state != .possible && $0.state != .failed)) }
        note("\(how) \(late(event)) ms late at \(places(event)) after \(moves) moves\(switched)\(busy.isEmpty ? "" : ", heard by \(busy.map { "\(type(of: $0)) \($0.state.rawValue)" }.joined(separator: ", "))")")
        let down = (event.allTouches ?? []).contains { $0.phase != .ended && $0.phase != .cancelled }
        guard !down else { return }
        state = .failed
        // A zoom let go of settles after the fingers are gone.
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(0.3))
            if let self, self.pressed != nil { self.note("a moment later\(self.switched)") }
            try? await Task.sleep(for: .seconds(0.7))
            if let self { self.note("at rest\(self.switched)") }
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

    /// The switch under the finger, as UIKit has it.
    private var switched: String { pressed.map { ", switch \($0.isOn ? "on" : "off")\($0.isTracking ? " held" : "")\($0.window == nil ? " gone" : "")" } ?? "" }

    private var scroller: UIScrollView? {
        (view as? PDFView)?.documentView?.superview as? UIScrollView ?? view as? UIScrollView
    }

    /// One line, which ends with how far the pages are zoomed.
    private func note(_ what: String) {
        guard let file else { return }
        guard let pages = view as? PDFView else {
            if let scroller { return write("\(what), a bare scroll view, now \(scroller.zoomScale)\n", to: file) }
            return write("window: \(what)\n", to: file)
        }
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

/// Autofill's row of a switch and a field, and the same switch without the
/// field or with one that is never locked; in a window and in a sheet.
private struct BareList: View {
    @State private var showing = false

    var body: some View {
        VStack {
            Button { showing = true } label: { Text(verbatim: "Sheet") }
                .accessibilityIdentifier("bare.open")
                .padding(.top, 60)
            BareRows(place: "window")
        }
        .sheet(isPresented: $showing) {
            NavigationStack { BareRows(place: "sheet") }
                .presentationDetents([.medium, .large])
        }
    }
}

private struct BareRows: View {
    let place: String
    @State private var on = [false, false, false]
    @State private var words = ["", "", ""]

    var body: some View {
        List {
            ForEach(Array(["plain", "open", "locked"].enumerated()), id: \.offset) { index, name in
                VStack(alignment: .leading) {
                    Toggle(isOn: $on[index]) { Text(verbatim: name) }
                        .accessibilityIdentifier("bare.\(place).\(name)")
                    if name != "plain" {
                        TextField(text: $words[index]) { Text(verbatim: name) }
                            .textFieldStyle(.roundedBorder)
                            .disabled(name == "locked" && !on[index])
                    }
                }
            }
        }
    }
}
#endif
