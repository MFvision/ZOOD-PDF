@testable import PDFEditor
import PDFKit
import WarraqCore
import XCTest

/// Copy on iPhone and iPad gives a selection in the order it is read. What
/// PDFKit gives by itself is written in the log beside it (`COPY`).
@MainActor
final class PageCopyTests: XCTestCase {
    private var folder: URL!

    override func setUp() async throws {
        folder = try PartB.folder()
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: folder)
        UIPasteboard.general.items = []
    }

    private func view(_ model: DocumentModel) throws -> DocumentPDFView {
        let view = DocumentPDFView(frame: CGRect(x: 0, y: 0, width: 400, height: 600))
        view.document = try XCTUnwrap(model.pdf)
        view.read = { [weak model] page, boxes in await model?.reading(in: boxes, onPage: page) }
        return view
    }

    /// The lines of a text, without the spaces, which two readers count apart.
    private func lines(_ text: String) -> [String] {
        text.split(separator: "\n").map { $0.filter { !$0.isWhitespace } }.filter { !$0.isEmpty }
    }

    func testAWholePageOfArabicAndEnglishIsCopiedAsItReads() async throws {
        for name in ["chrome-cairo-mixed-invoice", "coretext-sfarabic-mixed-invoice"] {
            let model = try await PartB.loadedModel(name, in: folder)
            let view = try view(model)
            let page = try XCTUnwrap(view.document?.page(at: 0))
            let all = try XCTUnwrap(page.selection(for: page.bounds(for: .cropBox)))
            print("COPY \(name) PDFKit: \((all.string ?? "").replacingOccurrences(of: "\n", with: " | "))")
            view.setCurrentSelection(all, animate: false)
            view.copy(nil)
            await view.copying?.value
            let copied = try XCTUnwrap(UIPasteboard.general.string)
            print("COPY \(name) ZOOD: \(copied.replacingOccurrences(of: "\n", with: " | "))")
            let core = try await Core.open(bytes: model.bytes)
            let read = try await core.textLines(page: 0).map(\.text).joined(separator: "\n")
            XCTAssertEqual(Set(lines(copied)), Set(lines(read)), name)
            XCTAssertTrue(copied.contains("INV-2026-0042"), copied)
            XCTAssertTrue(copied.contains("1,200.00"), copied)
        }
    }

    /// A few words of a line, dragged over: those, and nothing else of it.
    func testPartOfALineIsThatPart() async throws {
        let model = try await PartB.loadedModel("chrome-cairo-mixed-invoice", in: folder)
        let view = try view(model)
        let page = try XCTUnwrap(view.document?.page(at: 0))
        struct Args: Encodable { let query: String }
        struct Found: Decodable { let matches: [Match] }
        struct Match: Decodable { let rects: [StoredRect] }
        let engine = await model.readyEngine()
        let core = try XCTUnwrap(engine)
        let reply = try await core.call(op: "redact.find", args: Args(query: "زود للتقنية"))
        let box = try XCTUnwrap(reply.decode(Found.self).matches.first?.rects.first).cgRect
        let user = PageSpace.userRect(fromStored: box, in: PageSpace.Frame(page: page))
        let words = try XCTUnwrap(page.selection(for: user.insetBy(dx: 0, dy: 2)))
        print("COPY part PDFKit: \(words.string ?? "")")
        view.setCurrentSelection(words, animate: false)
        view.copy(nil)
        await view.copying?.value
        XCTAssertEqual(UIPasteboard.general.string.map { lines($0) }, ["زودللتقنية"])
    }

    func testWhichReadingIsTaken() {
        func reading(_ text: String, twice: Bool = false) -> PageReading { PageReading(text: text, twice: twice) }
        XCTAssertTrue(PageCopy.prefers(reading("INV-2026-0042"), over: "-2026-0042INV"))
        XCTAssertFalse(PageCopy.prefers(reading("Annual report"), over: "Annual report."))
        XCTAssertFalse(PageCopy.prefers(reading(""), over: "نص"))
        XCTAssertTrue(PageCopy.agrees(reading("Annual", twice: true), with: "AAnnnnuuaall"))
        // Another line's words, where the boxes are not where the letters are.
        XCTAssertFalse(PageCopy.agrees(reading("الإجمالي المستحق"), with: "رقم"))
        // An Arabic letter's shapes in a word are the letter.
        XCTAssertTrue(PageCopy.agrees(reading("محمد"), with: "ﺪﻤﺤﻣ"))
    }
}
