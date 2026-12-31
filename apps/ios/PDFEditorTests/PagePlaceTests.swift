import PDFKit
@testable import PDFEditor
import XCTest

/// The pages stay where the person is when the view gets another width: an
/// iPad turned on its side, a list opened beside the pages. In Edit PDF a
/// turn went from page 3 to page 2, and the list of paragraphs went with it.
@MainActor
final class PagePlaceTests: XCTestCase {
    private var window: UIWindow!

    private func shown(width: CGFloat, height: CGFloat) async throws -> DocumentPDFView {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        window = UIWindow(windowScene: scene)
        window.windowLevel = .alert + 1
        window.rootViewController = UIViewController()
        window.isHidden = false
        addTeardownBlock { @MainActor in self.window.isHidden = true }
        let view = DocumentPDFView(frame: CGRect(x: 0, y: 0, width: width, height: height))
        view.autoScales = true
        view.displayMode = .singlePageContinuous
        view.document = PDFDocument(url: try PartB.fixtureURL("chrome-notonaskh-justified-3pages"))
        window.rootViewController?.view.addSubview(view)
        try await Task.sleep(for: .seconds(1))
        return view
    }

    private func page(_ view: PDFView) -> Int {
        guard let page = view.currentPage, let document = view.document else { return -1 }
        return document.index(for: page)
    }

    private func resize(_ view: PDFView, _ width: CGFloat, _ height: CGFloat) async throws {
        view.frame = CGRect(x: 0, y: 0, width: width, height: height)
        try await Task.sleep(for: .milliseconds(700))
    }

    func testAnotherWidthKeepsThePage() async throws {
        let view = try await shown(width: 1032, height: 1200)
        for wanted in [2, 1] {
            try await resize(view, 1032, 1200)
            view.go(to: try XCTUnwrap(view.document?.page(at: wanted)))
            try await Task.sleep(for: .milliseconds(700))
            let start = page(view)
            // A list beside it, on its side, on its side without the list, upright again.
            for (width, height) in [(740, 1200), (640, 860), (930, 860), (1032, 1200)] {
                try await resize(view, CGFloat(width), CGFloat(height))
                XCTAssertEqual(page(view), start, "from page \(start + 1) at \(width) by \(height)")
            }
        }
    }

    func testTheTopStaysTheTop() async throws {
        let view = try await shown(width: 1032, height: 1200)
        let scroller = try XCTUnwrap(view.documentView?.superview as? UIScrollView)
        scroller.contentOffset.y = -scroller.adjustedContentInset.top
        for (width, height) in [(740, 1200), (930, 860), (1032, 1200)] {
            try await resize(view, CGFloat(width), CGFloat(height))
            XCTAssertEqual(scroller.contentOffset.y, -scroller.adjustedContentInset.top, accuracy: 1, "at \(width) by \(height)")
        }
    }
}
