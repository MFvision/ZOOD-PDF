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

        // MEASURING: who takes and gives up the focus meanwhile, and what is written.
        FocusLog.start()
        defer { FocusLog.stop() }
        for turn in 0..<4 {
            _ = view.window?.rootViewController?.view.endEditing(true)
            var holder = "nothing"
            if turn == 1 { holder = focused(in: view).map { "\(type(of: $0))" } ?? "none" }
            if turn == 2 { holder = view.subviews.lazy.compactMap { self.focused(in: $0) }.first.map { "\(type(of: $0))" } ?? "none" }
            try await Task.sleep(for: .seconds(1))
            FocusLog.lines = []
            let shown = view.document
            let begun = Date()
            let words = try await said {
                if turn == 3 { view.document = PDFDocument(data: model.bytes) } else { try await model.replace(bytes: model.bytes) }
                try await Task.sleep(for: .seconds(2))
            }
            let text = words.replacingOccurrences(of: "\n", with: " / ")
            XCTFail("SWAP \(turn) \(holder), \(Date().timeIntervalSince(begun)) s, \(words.count) letters, new \(view.document !== shown): \(text.prefix(2500)) ... \(text.suffix(600)) FOCUS \(FocusLog.lines.joined(separator: " | "))")
        }
    }
}

/// MEASURING: every call to take or give up the focus, and from where.
@MainActor
enum FocusLog {
    static var lines: [String] = []
    private static var on = false
    static func start() { if !on { swap(); on = true } }
    static func stop() { if on { swap(); on = false } }
    private static func swap() {
        for (one, other) in [(#selector(UIResponder.becomeFirstResponder), #selector(UIResponder.loggedBecome)),
                             (#selector(UIResponder.resignFirstResponder), #selector(UIResponder.loggedResign))] {
            if let a = class_getInstanceMethod(UIResponder.self, one), let b = class_getInstanceMethod(UIResponder.self, other) { method_exchangeImplementations(a, b) }
        }
    }
    static func note(_ what: String) {
        let from = Thread.callStackSymbols.dropFirst(2).prefix(40).map { line in
            line.split(separator: " ", omittingEmptySubsequences: true).dropFirst(3).prefix(3).joined(separator: " ").prefix(60)
        }
        lines.append(what + " < " + from.joined(separator: " < "))
    }
}

extension UIResponder {
    @objc fileprivate func loggedBecome() -> Bool {
        FocusLog.note("BECOME \(type(of: self))")
        return loggedBecome()
    }

    @objc fileprivate func loggedResign() -> Bool {
        FocusLog.note("RESIGN \(type(of: self))")
        return loggedResign()
    }
}
