import UIKit
import UniformTypeIdentifiers
import WebKit

/// A PDF from a Word, Excel or PowerPoint file, a web page or plain text, on
/// this iPhone, nothing sent: by the computer's own readers
/// (`OfficeConverter.pdf`), so its Arabic can be searched and copied.
///
/// Until 2026-12-31 the system's viewer drew the file and its print formatter
/// cut it into pages. That looked right and read back wrong ("مرح*ٮا"), and a
/// text file saved by Windows was refused. It still draws what the readers
/// cannot read: the formats of before 2007, RTF, and a damaged file.
@MainActor
enum MakePDF {
    static let types: [UTType] = [
        UTType("org.openxmlformats.wordprocessingml.document"), UTType("com.microsoft.word.doc"),
        UTType("org.openxmlformats.spreadsheetml.sheet"), UTType("com.microsoft.excel.xls"),
        UTType("org.openxmlformats.presentationml.presentation"), UTType("com.microsoft.powerpoint.ppt"),
        UTType.html, UTType.plainText, UTType.rtf,
    ].compactMap { $0 }

    enum Failure: Error { case unreadable }

    static func pdf(from url: URL) async throws -> Data {
        try await made(from: url).bytes
    }

    /// The PDF, and what of the file is not in it.
    static func made(from url: URL) async throws -> OfficeConverter.Made {
        let type = UTType(filenameExtension: url.pathExtension.lowercased())
        let isText = type?.conforms(to: .plainText) == true && type?.conforms(to: .html) != true
        let known = ["txt", "md", "markdown", "docx", "xlsx", "pptx", "html", "htm", "xhtml"]
        if isText || known.contains(url.pathExtension.lowercased()) {
            let bytes = try await Task.detached(priority: .userInitiated) { try Data(contentsOf: url) }.value
            // Text of another ending (a log) is read as text.
            let name = known.contains(url.pathExtension.lowercased()) ? url.lastPathComponent : url.deletingPathExtension().lastPathComponent + ".txt"
            do {
                return try await OfficeConverter.pdf(of: bytes, name: name)
            } catch let error as CancellationError {
                throw error
            } catch {
                // Only an Office file is tried again: an empty text file is
                // empty, and a web page would fetch its pictures from the internet.
                guard ["docx", "xlsx", "pptx"].contains(url.pathExtension.lowercased()) else { throw Failure.unreadable }
            }
        }
        return OfficeConverter.Made(bytes: try await drawn(url))
    }

    /// The file as the system's viewer draws it, cut into A4 pages.
    private static func drawn(_ url: URL) async throws -> Data {
        let web = WKWebView(frame: CGRect(x: 0, y: 0, width: 794, height: 1123))
        let loader = Loader()
        web.navigationDelegate = loader
        // A copy the web view may read: the picked file can sit outside the sandbox.
        let copy = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: copy, withIntermediateDirectories: true)
        let file = copy.appending(path: url.lastPathComponent)
        try FileManager.default.copyItem(at: url, to: file)
        web.loadFileURL(file, allowingReadAccessTo: copy)
        try await loader.finished()
        // Office files are drawn a moment after the page says it has loaded.
        try await Task.sleep(for: .milliseconds(600))

        let renderer = UIPrintPageRenderer()
        renderer.addPrintFormatter(web.viewPrintFormatter(), startingAtPageAt: 0)
        let paper = CGRect(x: 0, y: 0, width: 595.28, height: 841.89)
        renderer.setValue(paper, forKey: "paperRect")
        renderer.setValue(paper.insetBy(dx: 36, dy: 42), forKey: "printableRect")
        renderer.prepare(forDrawingPages: NSRange(location: 0, length: renderer.numberOfPages))
        let pages = renderer.numberOfPages
        guard pages > 0 else { throw Failure.unreadable }
        let data = NSMutableData()
        UIGraphicsBeginPDFContextToData(data, paper, nil)
        for page in 0..<pages {
            UIGraphicsBeginPDFPage()
            renderer.drawPage(at: page, in: UIGraphicsGetPDFContextBounds())
        }
        UIGraphicsEndPDFContext()
        return data as Data
    }

    @MainActor
    private final class Loader: NSObject, WKNavigationDelegate {
        private var continuation: CheckedContinuation<Void, Error>?
        private var result: Result<Void, Error>?

        func finished() async throws {
            if let result { return try result.get() }
            try await withCheckedThrowingContinuation { continuation = $0 }
        }

        private func finish(_ result: Result<Void, Error>) {
            guard self.result == nil else { return }
            self.result = result
            continuation?.resume(with: result)
            continuation = nil
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { finish(.success(())) }
        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { finish(.failure(error)) }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { finish(.failure(error)) }
    }
}
