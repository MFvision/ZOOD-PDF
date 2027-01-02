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

    /// A text on one line of the log, a control character as `¤`.
    private func line(_ text: String) -> String {
        String(String.UnicodeScalarView(text.replacingOccurrences(of: "\n", with: " | ").unicodeScalars.map { $0.value < 32 || $0.value == 127 ? "¤" : $0 }))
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
            print("COPY \(name) PDFKit: \(line(all.string ?? ""))")
            view.setCurrentSelection(all, animate: false)
            view.copy(nil)
            await view.copying?.value
            let copied = try XCTUnwrap(UIPasteboard.general.string)
            print("COPY \(name) ZOOD: \(line(copied))")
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
        print("COPY part PDFKit: \(line(words.string ?? ""))")
        view.setCurrentSelection(words, animate: false)
        view.copy(nil)
        await view.copying?.value
        XCTAssertEqual(UIPasteboard.general.string.map { lines($0) }, ["زودللتقنية"])
    }

    /// Whole pages of other makers' files: what is copied is the core's reading
    /// with every digit and sign PDFKit has there, or PDFKit's own.
    func testNoNumberLosesItsSigns() async throws {
        for name in ["chrome-notonaskh-justified-3pages", "coretext-albayan-tashkeel", "mixed-looks", "lined-words", "doc-tables",
                     "raw-amiri-cid-identity-tounicode", "ar-invoice", "contract"] {
            let model = try await PartB.loadedModel(name, in: folder)
            let view = try view(model)
            let page = try XCTUnwrap(view.document?.page(at: 0))
            let all = try XCTUnwrap(page.selection(for: page.bounds(for: .cropBox)))
            let theirs = all.string ?? ""
            let ours = await PageCopy.text(of: all) { page, boxes in await model.reading(in: boxes, onPage: page) }
            print("COPY \(name) \(ours == nil ? "stays PDFKit's" : "is ours"): \(line(ours ?? theirs).prefix(700))")
            if name.hasPrefix("chrome-notonaskh") || name == "ar-invoice" { XCTAssertNotNil(ours, "\(name): PDFKit takes its letters apart") }
            if name == "doc-tables" { XCTAssertTrue(ours?.contains("42 1,250,000.50") == true, "two cells are two numbers: \(ours ?? "")") }
            let digits = { (text: String) in text.filter { $0.isNumber || ".,-/%".contains($0) }.sorted() }
            if let ours, PageCopy.hasArabic(ours) { XCTAssertEqual(digits(ours), digits(theirs), name) }
        }
    }

    /// The ink of a point, a comma and a dash is low or thin: the box asked
    /// about is as tall as the line, and never goes over a letter not chosen.
    func testTheBoxesHoldTheMiddlesOfTheLetters() {
        let line = CGRect(x: 100, y: 700, width: 60, height: 20)
        let number = [CGRect(x: 100, y: 704, width: 6, height: 9), CGRect(x: 108, y: 703, width: 2, height: 3), CGRect(x: 112, y: 704, width: 6, height: 9)]
        XCTAssertEqual(PageCopy.runs(of: number, in: line, beside: []), [CGRect(x: 100, y: 703, width: 18, height: 14)])
        let between = CGRect(x: 107, y: 704, width: 4, height: 9)
        XCTAssertEqual(PageCopy.runs(of: [number[0], number[2]], in: line, beside: [between]).count, 2, "a letter that was not chosen stays out")
        XCTAssertEqual(PageCopy.runs(of: [number[0], number[2]], in: line, beside: [between.offsetBy(dx: 0, dy: -24)]).count, 1, "another line's letter is no hindrance")
        // A little further to each side, never past the middle of the gap.
        let wide = PageCopy.runs(of: [number[0]], in: line, beside: [CGRect(x: 110, y: 704, width: 6, height: 9)], margin: 0.2)
        XCTAssertEqual(wide, [CGRect(x: 96, y: 703, width: 12, height: 14)])
        // A page on its side: the line runs up it.
        func turned(_ box: CGRect) -> CGRect { CGRect(x: box.minY, y: box.minX, width: box.height, height: box.width) }
        XCTAssertEqual(PageCopy.runs(of: number.map(turned), in: turned(line), beside: []), [turned(CGRect(x: 100, y: 703, width: 18, height: 14))])
    }

    func testWhichReadingIsTaken() {
        func reading(_ text: String, twice: Bool = false) -> PageReading { PageReading(text: text, twice: twice) }
        XCTAssertTrue(PageCopy.prefers(reading("INV-2026-0042"), over: "-2026-0042INV"))
        XCTAssertFalse(PageCopy.prefers(reading("Annual report"), over: "Annual report."))
        XCTAssertFalse(PageCopy.prefers(reading(""), over: "نص"))
        XCTAssertTrue(PageCopy.agrees(reading("Annual", twice: true), with: "AAnnnnuuaall"))
        // A number without its point or dash is another number.
        XCTAssertFalse(PageCopy.agrees(reading("الإجمالي المستحق: 345000 ر.س"), with: "الإجمالي المستحق: 3,450.00 ر.س"))
        XCTAssertFalse(PageCopy.agrees(reading("رقم الفاتورة INV20260042"), with: "رقم الفاتورة INV-2026-0042"))
        XCTAssertFalse(PageCopy.agrees(reading("تر"), with: "ت"), "one letter was chosen, not two")
        // PDFKit took the letters apart: ours is taken, if no digit is lost.
        XCTAssertTrue(PageCopy.agrees(reading("لماذا وراق؟ 2026"), with: "لماد ذا وراٯ ق؟ \u{1}2026"))
        XCTAssertFalse(PageCopy.agrees(reading("لماذا وراق؟ 226"), with: "لماد ذا وراٯ ق؟ \u{1}2026"))
        XCTAssertTrue(PageCopy.agrees(reading("(15%) الضريبة"), with: "الضريبة )15%("))
        // Another line's words, where the boxes are not where the letters are.
        XCTAssertFalse(PageCopy.agrees(reading("الإجمالي المستحق"), with: "رقم"))
        // An Arabic letter's shapes in a word are the letter.
        XCTAssertTrue(PageCopy.agrees(reading("محمد"), with: "ﺪﻤﺤﻣ"))
    }
}
