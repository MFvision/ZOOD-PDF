import UIKit
import UniformTypeIdentifiers
import WarraqCore
import WebKit

/// A PDF from a Word, Excel or PowerPoint file, a web page or plain text, on
/// this iPhone, nothing sent: by the computer's own readers
/// (`OfficeConverter.pdf`), so its Arabic can be searched and copied.
///
/// Until 2026-12-31 the system's viewer drew the file and its print formatter
/// cut it into pages. That looked right and read back wrong ("مرح*ٮا"), and a
/// text file saved by Windows was refused. It still draws what the readers
/// cannot read: .doc, .ppt, RTF, and a damaged file. Apple leaves some joined
/// Arabic letters of those pages without a name, and the engine names them by
/// the words of the page (`create.mendText`); what stays unnamed is told.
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
        let known = ["txt", "md", "markdown", "docx", "xlsx", "pptx", "html", "htm", "xhtml", "xls"]
        if isText || known.contains(url.pathExtension.lowercased()) {
            let bytes = try await Task.detached(priority: .userInitiated) { try Data(contentsOf: url) }.value
            // Text of another ending (a log) is read as text.
            let name = known.contains(url.pathExtension.lowercased()) ? url.lastPathComponent : url.deletingPathExtension().lastPathComponent + ".txt"
            do {
                var made = try await OfficeConverter.pdf(of: bytes, name: name)
                made.plain = url.pathExtension.lowercased() == "xls"
                return made
            } catch let error as CancellationError {
                throw error
            } catch {
                // Only an Office file is tried again: an empty text file is
                // empty, and a web page would fetch its pictures from the internet.
                guard ["docx", "xlsx", "pptx", "xls"].contains(url.pathExtension.lowercased()) else { throw Failure.unreadable }
            }
        }
        return try await drawn(url)
    }

    /// The file as the system's viewer draws it, cut into A4 pages.
    private static func drawn(_ url: URL) async throws -> OfficeConverter.Made {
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
        let page = try await prepare(web)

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
        let (bytes, unread) = await named(data as Data, by: page.text)
        return OfficeConverter.Made(bytes: bytes, unread: unread, firstSheetOnly: page.sheets > 1)
    }

    private struct Page: Decodable {
        let text: String
        let sheets: Int
    }

    /// The page made ready to be drawn, and its words.
    ///
    /// A face this device lacks (Sakkal Majalla, Calibri) is followed by one it
    /// has with Arabic letters. Left to itself the system takes its own face,
    /// which draws a letter and its dots apart, and "مرحبا" reads back "مرح*ٮا".
    ///
    /// Cells of a table whose words nearly touch are set a little apart: an old
    /// Word file's headings read back as one word, "السعرالكميةالصنف".
    ///
    /// A page break is taken out, and a bullet written as a sign of the face
    /// Symbol or Wingdings becomes the bullet it stands for: the system drew an
    /// empty box for each. (What is left of those the engine takes off the page.)
    private static func prepare(_ web: WKWebView) async throws -> Page {
        let script = #"""
        (() => {
          const elements = [...document.querySelectorAll('body, body *')].slice(0, 50000);
          const faces = elements.map((one) => getComputedStyle(one).fontFamily);
          elements.forEach((one, k) => one.style && one.style.setProperty('font-family', faces[k] + ', "Times New Roman", Arial', 'important'));
          const bullets = { 0x2D: '\u2013', 0xB7: '\u2022', 0xA7: '\u25AA', 0xD8: '\u2022', 0xFC: '\u2713', 0x6E: '\u25A0', 0x6F: '\u25CB', 0x71: '\u25A1', 0xA8: '\u25AB' };
          const texts = document.createTreeWalker(document.body ?? document, NodeFilter.SHOW_TEXT);
          for (let k = 0; k < 200000 && texts.nextNode(); k++) {
            const node = texts.currentNode;
            let said = node.data.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\uFFFC]/g, '');
            // Alone, it is a bullet; beside letters it may be a sign of Symbol, which is there.
            const sign = said.trim();
            if (/^[\uF020-\uF0FF]$/.test(sign) && !/^["']?Symbol/i.test(getComputedStyle(node.parentElement).fontFamily)) {
              said = said.replace(sign, bullets[sign.charCodeAt(0) - 0xF000] ?? '\u2022');
            }
            if (said !== node.data) node.data = said;
          }
          // The words of each row's cells, from left to right, and the room a reader takes for a space between two.
          const near = [];
          for (const row of [...document.querySelectorAll('tr')].slice(0, 20000)) {
            const cells = [...row.cells].slice(0, 200).map((cell) => {
              const words = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
              let left = Infinity, right = -Infinity, size = 0;
              while (words.nextNode()) {
                if (!words.currentNode.data.trim()) continue;
                const range = document.createRange();
                range.selectNode(words.currentNode);
                const box = range.getBoundingClientRect();
                left = Math.min(left, box.left);
                right = Math.max(right, box.right);
                size = Math.max(size, parseFloat(getComputedStyle(words.currentNode.parentElement).fontSize) || 0);
              }
              return { cell, left, right, size };
            }).filter((one) => one.size > 0).sort((a, b) => a.left - b.left);
            cells.slice(1).forEach((after, k) => {
              const before = cells[k];
              const short = 0.8 * Math.max(before.size, after.size) - (after.left - before.right);
              if (short > 0) near.push([before.cell, 'paddingRight', short], [after.cell, 'paddingLeft', short]);
            });
          }
          const more = near.slice(0, 50000).map(([cell, side, short]) => [cell, side, (parseFloat(getComputedStyle(cell)[side]) || 0) + Math.min(short, 40) / 2]);
          more.forEach(([cell, side, room]) => cell.style.setProperty(side === 'paddingLeft' ? 'padding-left' : 'padding-right', room + 'px', 'important'));
          return JSON.stringify({ text: document.body ? document.body.innerText : '', sheets: document.querySelectorAll('.TabView').length });
        })()
        """#
        guard let said = try await web.evaluateJavaScript(script) as? String else { throw Failure.unreadable }
        return try JSONDecoder().decode(Page.self, from: Data(said.utf8))
    }

    /// The PDF with the letters Apple left unnamed named, and how many of its
    /// words still cannot be searched. A PDF the engine cannot mend looks as
    /// it should, so it is kept, and counted as one that cannot.
    private static func named(_ pdf: Data, by text: String) async -> (Data, Int) {
        struct Said: Decodable { let unread: Int }
        do {
            let args = String(decoding: try JSONEncoder().encode(["text": text]), as: UTF8.self)
            let reply = try await Core.callStatic(op: "create.mendText", args: args, blobs: [pdf])
            guard let mended = reply.blobs.first else { return (pdf, 1) }
            return (mended, try JSONDecoder().decode(Said.self, from: Data(reply.json.utf8)).unread)
        } catch {
            return (pdf, 1)
        }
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
