import PDFKit
@testable import PDFEditor
import SwiftUI
import XCTest

/// A change to the pages gives PDFKit a new document. When the person had
/// just pressed the page, the page held the keyboard focus, and taking it out
/// while SwiftUI was drawing sent SwiftUI round in a circle: it wrote out the
/// circle, and an iPad stopped answering for a minute after a signature was
/// placed (run 53067641212, 2027-01-01).
@MainActor
final class PageSwapTests: XCTestCase {
    private struct Shown: View {
        let model: DocumentModel
        let host: PDFViewHost
        @State private var page = 0

        var body: some View {
            VStack {
                if let pdf = model.pdf {
                    PDFKitView(document: pdf, displaysRTL: false, layout: .continuous, night: false, editor: nil, tool: nil, host: host, currentPage: $page)
                }
                Text(verbatim: "\(page)")
            }
        }
    }

    /// The first view inside that takes the keyboard focus when asked.
    private func focused(in view: UIView) -> UIView? {
        if view.canBecomeFirstResponder, view.becomeFirstResponder(), view.isFirstResponder { return view }
        for inner in view.subviews {
            if let found = focused(in: inner) { return found }
        }
        return nil
    }

    /// What SwiftUI says of itself goes to the error stream.
    private func said(during work: () async throws -> Void) async throws -> String {
        let file = FileManager.default.temporaryDirectory.appending(path: "said-\(UUID().uuidString).txt")
        fflush(nil)
        let before = dup(STDERR_FILENO)
        let into = open(file.path, O_CREAT | O_RDWR | O_TRUNC, 0o600)
        dup2(into, STDERR_FILENO)
        defer { try? FileManager.default.removeItem(at: file) }
        do {
            defer {
                fflush(nil)
                dup2(before, STDERR_FILENO)
                close(before)
                close(into)
            }
            try await work()
        }
        return String(decoding: try Data(contentsOf: file), as: UTF8.self)
    }

    func testPagesChangedWhileThePageHasTheFocus() async throws {
        let url = try XCTUnwrap(Bundle(for: PageSwapTests.self).url(forResource: "coretext-sfarabic-mixed-invoice", withExtension: "pdf"))
        let model = try DocumentModel(url: url)
        await model.load()
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let host = PDFViewHost()
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: Shown(model: model, host: host))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        try await Task.sleep(for: .seconds(2))
        let view = try XCTUnwrap(host.view)

        // The view itself first, then whatever is inside it.
        for inside in [false, true] {
            let first = inside ? view.subviews.lazy.compactMap { self.focused(in: $0) }.first : focused(in: view)
            let holder = try XCTUnwrap(first, "something on the page takes the focus")
            let shown = view.document
            let words = try await said {
                try await model.replace(bytes: model.bytes)
                try await Task.sleep(for: .seconds(2))
            }
            print("SWAP \(type(of: holder)), still \(holder.isFirstResponder): \(words.count) letters, \(words.prefix(600))")
            XCTAssertFalse(view.document === shown, "the new pages are on screen")
            XCTAssertFalse(words.localizedCaseInsensitiveContains("cycle"), "SwiftUI goes round in a circle with the focus in \(type(of: holder))")
        }
    }
}
