@testable import PDFEditor
import PDFKit
import WarraqCore
import XCTest

/// Exporting: the zip and Word writers, the text and pictures, and the
/// core's compressed and PDF/A copies.
@MainActor
final class ExportTests: XCTestCase {
    private var folder: URL!

    override func setUp() async throws {
        folder = try PartB.folder()
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: folder)
    }

    func testZipRoundTrip() {
        var zip = ZipWriter()
        zip.add("a/b.txt", text: "مرحبا")
        zip.add("c.xml", text: "<x/>")
        let archive = zip.data()
        XCTAssertTrue(archive.starts(with: [0x50, 0x4B, 0x03, 0x04]))
        XCTAssertEqual(ZipReader.entry(named: "a/b.txt", in: archive), Data("مرحبا".utf8))
        XCTAssertEqual(ZipReader.entry(named: "c.xml", in: archive), Data("<x/>".utf8))
        XCTAssertNil(ZipReader.entry(named: "missing", in: archive))
        XCTAssertEqual(ZipWriter.crc32(Data("hello".utf8)), 0x3610_A686)
    }

    func testWordExportCarriesTheArabicInReadingOrder() async throws {
        let model = try await PartB.loadedModel("coretext-sfarabic-mixed-invoice", in: folder)
        let url = try await Exporter.word(model, layout: false)
        XCTAssertEqual(url.pathExtension, "docx")
        let docx = try Data(contentsOf: url)
        let xml = try XCTUnwrap(ZipReader.entry(named: "word/document.xml", in: docx)).flatMap { String(data: $0, encoding: .utf8) }
        let document = try XCTUnwrap(xml)
        XCTAssertTrue(document.contains("فاتورة ضريبية مبسطة"), "the core's reading of the page, whole words in logical order")
        XCTAssertTrue(document.contains("<w:bidi/>"), "right-to-left paragraphs")
        XCTAssertTrue(document.contains("<w:rtl/>"))
        XCTAssertNotNil(ZipReader.entry(named: "[Content_Types].xml", in: docx))
        XCTAssertNotNil(ZipReader.entry(named: "word/styles.xml", in: docx))
        // The same words the core reads from the PDF.
        let text = try await XCTUnwrap(model.engine).extractText(page: 0)
        for word in ["شركة", "فاتورة"] {
            XCTAssertTrue(text.contains(word) && document.contains(word), word)
        }
        model.close()
    }

    func testWordExportKeepsTheLayout() async throws {
        let model = try await PartB.loadedModel("coretext-sfarabic-mixed-invoice", in: folder)
        let url = try await Exporter.word(model)
        let docx = try Data(contentsOf: url)
        let xml = try XCTUnwrap(ZipReader.entry(named: "word/document.xml", in: docx).flatMap { String(data: $0, encoding: .utf8) })
        let size = try await XCTUnwrap(model.engine).pageSize(0)
        // A section at the page's own size, with no margins.
        XCTAssertTrue(xml.contains("<w:pgSz w:w=\"\(Int((size.width * 20).rounded()))\" w:h=\"\(Int((size.height * 20).rounded()))\""), String(xml.prefix(600)))
        XCTAssertTrue(xml.contains("<w:pgMar w:top=\"0\" w:right=\"0\" w:bottom=\"0\" w:left=\"0\""))
        // Each paragraph in a text box, right to left, in its own words and colour.
        XCTAssertTrue(xml.contains("<wps:txbx><w:txbxContent>"))
        XCTAssertTrue(xml.contains("<w:bidi/>") && xml.contains("<w:rtl/>"))
        XCTAssertTrue(xml.contains("فاتورة ضريبية مبسطة"))
        XCTAssertTrue(xml.contains("<w:color w:val=\""))
        // The page picture, when there is one, sits behind and is in the package.
        if xml.contains("r:embed=\"rIdPicture1\"") {
            XCTAssertTrue(xml.contains("behindDoc=\"1\""))
            let png = try XCTUnwrap(ZipReader.entry(named: "word/media/page1.png", in: docx))
            XCTAssertTrue(png.starts(with: [0x89, 0x50, 0x4E, 0x47]))
        }
        model.close()
    }

    // MARK: - What a PDF's words and tables look like in Word and PowerPoint

    /// The main part of an export of a fixture, as text.
    private func part(_ name: String, of fixture: String, _ make: (DocumentModel) async throws -> URL) async throws -> String {
        let model = try await PartB.loadedModel(fixture, in: folder)
        defer { model.close() }
        let url = try await make(model)
        let bytes = try Data(contentsOf: url)
        return try XCTUnwrap(ZipReader.entry(named: name, in: bytes).flatMap { String(data: $0, encoding: .utf8) }, "\(name) is in the file")
    }

    /// The properties of the run that holds exactly `words` in a Word document or on a slide.
    private func look(_ words: String, in xml: String, file: StaticString = #filePath, line: UInt = #line) throws -> String {
        let text = NSRegularExpression.escapedPattern(for: words)
        let pattern = xml.contains("<w:document")
            ? "<w:r>(?:<w:rPr>((?:(?!</w:rPr>).)*)</w:rPr>)?(?:<w:br/>)?<w:t[^>]*>\\s?\(text)\\s?</w:t>"
            : "(<a:rPr [^>]*>(?:(?!</a:rPr>).)*)</a:rPr><a:t>\\s?\(text)\\s?</a:t>"
        let match = try NSRegularExpression(pattern: pattern).firstMatch(in: xml, range: NSRange(xml.startIndex..., in: xml))
        let found = try XCTUnwrap(match, "“\(words)” is a run of its own", file: file, line: line)
        return Range(found.range(at: 1), in: xml).map { String(xml[$0]) } ?? ""
    }

    func testWordKeepsTheLookOfWordsInsideAParagraph() async throws {
        for layout in [true, false] {
            let xml = try await part("word/document.xml", of: "mixed-looks") { try await Exporter.word($0, layout: layout) }
            XCTAssertTrue(try look("heavy words", in: xml).contains("<w:b/>"), "bold, layout \(layout)")
            XCTAssertFalse(try look("The plain words come first, then", in: xml).contains("<w:b/>"), "plain, layout \(layout)")
            XCTAssertTrue(try look("larger words", in: xml).contains("<w:sz w:val=\"32\"/>"), "16 points, layout \(layout)")
            XCTAssertTrue(try look("typewriter words", in: xml).contains("Liberation Mono"), "its own face, layout \(layout)")
            XCTAssertTrue(try look("كلام عريض", in: xml).contains("<w:b/>"), "bold Arabic, layout \(layout)")
            XCTAssertTrue(try look("كلام أحمر", in: xml).contains("<w:color w:val=\"C00000\"/>"), "red Arabic, layout \(layout)")
            XCTAssertTrue(xml.contains("<w:vertAlign w:val=\"superscript\"/>"), "the raised 2 of m², layout \(layout)")
        }
    }

    func testWordKeepsUnderlinedAndCrossedOutWords() async throws {
        for layout in [true, false] {
            let xml = try await part("word/document.xml", of: "lined-words") { try await Exporter.word($0, layout: layout) }
            for words in ["Terms of the visit", "Thursday noon", "الخميس ظهرا"] {
                XCTAssertTrue(try look(words, in: xml).contains("<w:u w:val=\"single\"/>"), "\(words), layout \(layout)")
            }
            for words in ["Friday", "الجمعة"] {
                XCTAssertTrue(try look(words, in: xml).contains("<w:strike/>"), "\(words), layout \(layout)")
            }
            XCTAssertFalse(try look("Name: Ahmed", in: xml).contains("<w:u "), "a line to write on, layout \(layout)")
        }
    }

    func testWordKeepsATableAsATable() async throws {
        for layout in [true, false] {
            let xml = try await part("word/document.xml", of: "mixed-looks") { try await Exporter.word($0, layout: layout) }
            XCTAssertTrue(xml.contains("<w:tbl>"), "a table, layout \(layout)")
            XCTAssertTrue(try look("Amount", in: xml).contains("<w:b/>"), "its bold header, layout \(layout)")
            XCTAssertTrue(try look("(3,400.00)", in: xml).contains("<w:color w:val=\"C00000\"/>"), "its red loss, layout \(layout)")
            // With the page's picture behind it, the picture has the shades.
            if !layout { XCTAssertTrue(xml.contains("w:fill=\"1F4E79\""), "its header's shade") }
        }
    }

    func testPowerPointKeepsFacesColoursAndTables() async throws {
        let xml = try await part("ppt/slides/slide1.xml", of: "mixed-looks") { try await Exporter.powerPoint($0) }
        XCTAssertTrue(try look("heavy words", in: xml).contains(" b=\"1\""), "bold")
        XCTAssertTrue(try look("The plain words come first, then", in: xml).contains("Liberation Sans"), "the page's own face, not Arial for all")
        XCTAssertTrue(try look("كلام أحمر", in: xml).contains("C00000"), "red")
        XCTAssertTrue(xml.contains(" baseline=\"30000\""), "the raised 2 of m²")
        XCTAssertTrue(xml.contains("<a:tbl>"), "a table")
        XCTAssertTrue(try look("Item", in: xml).contains("FFFFFF"), "white words on the dark header, not black ones")
        let lined = try await part("ppt/slides/slide1.xml", of: "lined-words") { try await Exporter.powerPoint($0) }
        XCTAssertTrue(try look("Thursday noon", in: lined).contains(" u=\"sng\""), "underlined")
        XCTAssertTrue(try look("Friday", in: lined).contains(" strike=\"sngStrike\""), "crossed out")
    }

    /// Office files become PDF by the system's own viewer here, not by
    /// ZOOD's reader: whether a chart is drawn is up to it.
    func testAChartOnASlideIsDrawnInThePDF() async throws {
        let source = try XCTUnwrap(Bundle(for: ExportTests.self).url(forResource: "charts", withExtension: "pptx"))
        let bytes = try await MakePDF.pdf(from: source)
        let made = try XCTUnwrap(PDFDocument(data: bytes))
        var coloured = 0
        for index in 0..<made.pageCount {
            let page = try XCTUnwrap(made.page(at: index))
            let image = try XCTUnwrap(page.thumbnail(of: CGSize(width: 300, height: 424), for: .mediaBox).cgImage)
            var pixels = [UInt8](repeating: 255, count: image.width * image.height * 4)
            let context = try XCTUnwrap(CGContext(data: &pixels, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width * 4,
                                                  space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
            context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
            for p in stride(from: 0, to: pixels.count, by: 4) where Int(pixels[p...p + 2].max() ?? 0) - Int(pixels[p...p + 2].min() ?? 0) > 60 {
                coloured += 1
            }
        }
        // Eight slides of columns, bars and slices in colour; their words are black.
        XCTAssertGreaterThan(coloured, 8 * 500, "coloured dots on \(made.pageCount) pages")
    }

    func testLayoutGroupsLinesIntoParagraphs() throws {
        func line(_ text: String, y: Float, width: Float = 200) throws -> TextLine {
            let json = "{\"text\":\"\(text)\",\"x\":\(300 - width),\"y\":\(y),\"width\":\(width),\"height\":12,\"direction\":\"rtl\"}"
            return try JSONDecoder().decode(TextLine.self, from: Data(json.utf8))
        }
        // Two lines that wrap, a gap, then a short line of its own.
        let lines = [try line("السطر الأول من الفقرة يمتد", y: 100), try line("حتى السطر الثاني", y: 114, width: 90),
                     try line("فقرة أخرى", y: 160, width: 60)]
        let groups = DocxLayout.group(lines, blocks: [])
        XCTAssertEqual(groups.map(\.lines.count), [2, 1])
        XCTAssertTrue(groups.allSatisfy(\.rightToLeft))
        let box = DocxLayout.layout(groups[0])
        XCTAssertEqual(box.pitch, 14)
        XCTAssertEqual(box.lines, ["السطر الأول من الفقرة يمتد", "حتى السطر الثاني"])
        // A right-to-left box widens to its left, where its lines run to.
        let place = DocxLayout.place(box, scale: 1)
        XCTAssertLessThan(place.x, box.x)
        XCTAssertEqual(place.x + place.width, box.x + box.width, accuracy: 0.01)
    }

    func testParagraphXMLKeepsTheSchemaOrder() {
        let p = DocxWriter.Paragraph(text: "نص\tمع تبويب & <", rightToLeft: true, alignment: "end", fontSize: 13.4, pageBreakBefore: true)
        let xml = DocxWriter.paragraphXML(p)
        XCTAssertEqual(xml, "<w:p><w:pPr><w:pageBreakBefore/><w:bidi/><w:jc w:val=\"right\"/></w:pPr><w:r><w:rPr><w:sz w:val=\"27\"/><w:szCs w:val=\"27\"/><w:rtl/></w:rPr><w:t xml:space=\"preserve\">نص</w:t><w:tab/><w:t xml:space=\"preserve\">مع تبويب &amp; &lt;</w:t></w:r></w:p>")
        XCTAssertEqual(DocxWriter.clean("a\u{0}b\u{1F}c\td"), "abc\td")
    }

    func testTextAndPictures() async throws {
        let model = try await PartB.loadedModel("chrome-notonaskh-justified-3pages", in: folder)
        let text = try String(contentsOf: try await Exporter.text(model), encoding: .utf8)
        XCTAssertTrue(text.contains("الفصل الثالث"))
        XCTAssertTrue(text.contains("Page") || text.contains("الصفحة"), "a page heading in the interface's language: \(text.prefix(80))")
        let pictures = try Exporter.images(model)
        XCTAssertEqual(pictures.count, 3)
        XCTAssertTrue(pictures[0].lastPathComponent.hasSuffix(" 01.png"))
        let png = try Data(contentsOf: pictures[0])
        XCTAssertTrue(png.starts(with: [0x89, 0x50, 0x4E, 0x47]))
        model.close()
    }

    func testCompressedAndPDFACopiesComeFromTheCore() async throws {
        let model = try await PartB.loadedModel("chrome-notonaskh-justified-3pages", in: folder)
        let (compressed, report) = try await Exporter.compressed(model, imageDPI: 100, jpegQuality: 70)
        XCTAssertEqual(report.before, model.bytes.count)
        XCTAssertLessThanOrEqual(report.after, report.before)
        let opened = try await Core.open(bytes: Data(contentsOf: compressed))
        let count = await opened.pageCount
        XCTAssertEqual(count, 3)

        let (pdfa, pdfaReport) = try await Exporter.pdfA(model)
        XCTAssertEqual(pdfaReport.level, "2b")
        XCTAssertNil(pdfaReport.refused)
        let bytes = try Data(contentsOf: pdfa)
        XCTAssertNotNil(bytes.range(of: Data("pdfaid:part".utf8)), "PDF/A identification in the XMP")
        struct Args: Encodable { let password: String?; let level: String }
        let validated = try await Core.callStatic(op: "standards.pdfa_validate", args: Args(password: nil, level: "2b"), blobs: [bytes])
        let findings = try XCTUnwrap(validated.object["findings"] as? [String: Any])
        XCTAssertEqual(findings["passed"] as? Bool, true, "\(findings)")
        XCTAssertEqual(pdfaReport.findings?.passed, true)
        model.close()
    }
}
