import PDFKit
@testable import PDFEditor
import SwiftUI
import XCTest

/// A finger on the page reaches the tool in hand: the view PDFKit lays over
/// each page has the drag that highlights, Edit PDF's boxes and the drawing
/// canvas on it. On iOS 26.4's simulators a press on the page did nothing for
/// any of them (the break-test of 2026-12-31): PDFKit kept every touch, so
/// this asks UIKit itself whose a touch in the middle of the page is.
@MainActor
final class PageTouchTests: XCTestCase {
    private func shown(_ pdf: PDFDocument, tool: AnnotationTool?, host: PDFViewHost) -> PDFKitView {
        PDFKitView(document: pdf, displaysRTL: false, layout: .continuous, night: false, editor: nil, tool: tool, host: host, currentPage: .constant(0))
    }

    private func overlay(over view: UIView?) -> PageOverlayView? {
        var at = view
        while let one = at {
            if let found = one as? PageOverlayView { return found }
            at = one.superview
        }
        return nil
    }

    private func names(from view: UIView?) -> String {
        var out: [String] = []
        var at = view
        while let one = at, !(one is PDFView) {
            out.append("\(type(of: one))\(one.isUserInteractionEnabled ? "" : " (off)")")
            at = one.superview
        }
        return out.joined(separator: " < ")
    }

    private func overlays(in view: UIView) -> [PageOverlayView] {
        view.subviews.flatMap { ($0 as? PageOverlayView).map { [$0] } ?? overlays(in: $0) }
    }

    func testAFingerOnThePageReachesTheToolInHand() async throws {
        let pdf = try XCTUnwrap(PDFDocument(url: PartB.fixtureURL("coretext-sfarabic-mixed-invoice")))
        let page = try XCTUnwrap(pdf.page(at: 0))
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let host = PDFViewHost()
        let controller = UIHostingController(rootView: shown(pdf, tool: nil, host: host))
        let window = UIWindow(windowScene: scene)
        window.windowLevel = .alert + 1
        window.rootViewController = controller
        window.isHidden = false
        defer { window.isHidden = true }
        try await Task.sleep(for: .seconds(2))
        let view = try XCTUnwrap(host.view)

        /// Whose a touch in the middle of the page is.
        func touched() -> UIView? {
            let bounds = page.bounds(for: .cropBox)
            let point = view.convert(view.convert(CGPoint(x: bounds.midX, y: bounds.midY), from: page), to: window)
            return window.hitTest(point, with: nil)
        }
        print("TOUCH iOS \(UIDevice.current.systemVersion), no tool: \(names(from: touched()))")
        XCTAssertNil(overlay(over: touched()), "with no tool the page is PDFKit's")
        XCTAssertFalse(view.isInMarkupMode)
        let scroller = try XCTUnwrap(view.documentView?.superview as? UIScrollView)
        /// PDFKit's own scrolling, zooming and selecting, as they stand.
        func ownGestures() -> [String] {
            [scroller, view.documentView].compactMap { $0 }.flatMap { one in
                (one.gestureRecognizers ?? []).map { "\(type(of: $0)) \($0.isEnabled)" }
            }.sorted() + ["scrolls \(scroller.isScrollEnabled)"]
        }
        let before = ownGestures()
        print("TOUCH zoom: \(view.minScaleFactor) to \(view.maxScaleFactor), now \(view.scaleFactor), pinch \(String(describing: scroller.pinchGestureRecognizer?.isEnabled)) \(scroller.minimumZoomScale) to \(scroller.maximumZoomScale), \(type(of: scroller))")

        // The app can zoom the pages itself, as it does for two fingers where
        // PDFKit leaves them standing.
        let fitted = view.scaleFactor
        view.autoScales = false
        view.scaleFactor = fitted * 1.5
        print("TOUCH zoomed by ZOOD: \(view.scaleFactor), scroll view \(scroller.zoomScale), its delegate \(scroller.delegate.map { "\(type(of: $0))" } ?? "none"), zooms \(scroller.delegate?.viewForZooming?(in: scroller).map { "\(type(of: $0))" } ?? "nothing")")
        XCTAssertEqual(view.scaleFactor, fitted * 1.5, accuracy: 0.01, "the pages are larger")
        XCTAssertEqual(scroller.zoomScale, fitted * 1.5, accuracy: 0.01)
        view.scaleFactor = fitted
        view.autoScales = true

        for tool in [AnnotationTool.highlight, .ink] {
            controller.rootView = shown(pdf, tool: tool, host: host)
            try await Task.sleep(for: .seconds(1))
            let laid = overlays(in: view)
            print("TOUCH \(tool) as it is: \(names(from: touched())); laid over: \(laid.map { "\($0.frame) \(names(from: $0))" })")
            XCTAssertNotNil(overlay(over: touched()), "a press on the page is the \(tool)'s")
            // Two fingers still scroll and zoom.
            XCTAssertTrue(scroller.isScrollEnabled && scroller.panGestureRecognizer.isEnabled, "the page scrolls with \(tool)")
            XCTAssertNotEqual(scroller.pinchGestureRecognizer?.isEnabled, false, "and zooms")
            // How this iOS would be without markup mode, for whoever reads
            // the log: which versions of iOS had the fault.
            view.isInMarkupMode = false
            print("TOUCH iOS \(UIDevice.current.systemVersion) \(tool) without markup mode: \(overlay(over: touched()) == nil ? "PDFKit keeps it" : "reaches the tool")")
            view.isInMarkupMode = true
        }
        controller.rootView = shown(pdf, tool: nil, host: host)
        try await Task.sleep(for: .seconds(1))
        XCTAssertNil(overlay(over: touched()), "the tool put away, the page is PDFKit's again")
        XCTAssertFalse(view.isInMarkupMode)
        XCTAssertTrue(Set(before).isSubset(of: ownGestures()), "scrolling, zooming and selecting are as they were: \(before), now \(ownGestures())")
    }
}
