import XCTest

/// Exporting, through the interface: Word, text, a compressed copy and
/// PDF/A — each file read back where the app copied it, the Arabic
/// checked in the Word file's XML.
@MainActor
final class ExportUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    /// The share row of the file just made, by its identifier or its name.
    private func ready(_ ext: String, in ui: PartBApp) -> XCUIElement {
        ui.app.buttons.matching(NSPredicate(format: "identifier == %@ OR label ENDSWITH %@", "export.share.\(ext)", ".\(ext)")).firstMatch
    }

    /// Waits for the file just made, then for its row. The row is at the top,
    /// over the formats: with eleven formats the list has been scrolled down
    /// to the one that was tapped, so the top is brought back into view —
    /// once the file is there, or the list would be pulled for nothing.
    private func waitForFile(_ ext: String, in ui: PartBApp, folder: URL, timeout: TimeInterval) -> Bool {
        let made = ui.poll(timeout: timeout) {
            ((try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []).contains { $0.hasSuffix(".\(ext)") }
        }
        return made && ui.bringDown(ready(ext, in: ui))
    }

    func testWordTextCompressedAndPDFA() throws {
        let outDir = FileManager.default.temporaryDirectory.appending(path: "export-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)
        let ui = try PartBApp.launch(fixture: PartBApp.invoice, arguments: ["-warraqExportDir", outDir.path])
        ui.waitForPage(containing: "فاتورة")
        ui.more("document.export", label: "Export…")

        ui.tapRow("export.word")
        XCTAssertTrue(waitForFile("docx", in: ui, folder: outDir, timeout: 60), "the Word file is ready: \(ui.tree)")
        let docx = try Data(contentsOf: outDir.appending(path: "\(PartBApp.invoice).docx"))
        XCTAssertTrue(docx.starts(with: [0x50, 0x4B, 0x03, 0x04]), "a zip")
        // Stored entries: the XML is readable as it is, and holds the Arabic.
        XCTAssertNotNil(docx.range(of: Data("فاتورة ضريبية مبسطة".utf8)), "the Arabic round-trips into Word")
        XCTAssertNotNil(docx.range(of: Data("<w:bidi/>".utf8)))

        ui.tapRow("export.text")
        XCTAssertTrue(waitForFile("txt", in: ui, folder: outDir, timeout: 60), "the text file is ready: \(ui.tree)")
        let text = try String(contentsOf: outDir.appending(path: "\(PartBApp.invoice).txt"), encoding: .utf8)
        XCTAssertTrue(text.contains("فاتورة ضريبية مبسطة"))

        ui.tapRow("export.compressed")
        let choice = ui.app.buttons["Pictures at 150 dpi"]
        XCTAssertTrue(choice.waitForExistence(timeout: 10))
        choice.tap()
        XCTAssertTrue(waitForFile("pdf", in: ui, folder: outDir, timeout: 90), "the compressed copy is ready: \(ui.tree)")
        XCTAssertTrue(ui.app.staticTexts["export.note"].waitForExistence(timeout: 5))

        ui.tapRow("export.pdfa")
        let note = ui.app.staticTexts["export.note"]
        let archived = outDir.appending(path: "\(PartBApp.invoice) – PDFA.pdf")
        XCTAssertTrue(ui.poll(timeout: 90) { FileManager.default.fileExists(atPath: archived.path) }, "the PDF/A copy is made: \(ui.tree)")
        XCTAssertTrue(ui.bringDown(note), "and a word on it: \(ui.tree)")
        let predicate = NSPredicate(format: "label CONTAINS %@", "PDF/A")
        XCTAssertEqual(XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: predicate, object: note)], timeout: 90), .completed, note.label)
        let pdfa = try Data(contentsOf: outDir.appending(path: "\(PartBApp.invoice) – PDFA.pdf"))
        XCTAssertNotNil(pdfa.range(of: Data("pdfaid:part".utf8)))

        ui.tapRow("export.images")
        XCTAssertTrue(waitForFile("png", in: ui, folder: outDir, timeout: 60), "the page as a picture: \(ui.tree)")
        ui.app.buttons["sheet.done"].tap()
        try? FileManager.default.removeItem(at: outDir)
    }
}
