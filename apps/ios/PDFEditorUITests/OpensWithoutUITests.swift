import XCTest

/// What is made of a protected file opens without its password, and the
/// person is told where they see the file (L26): the export, the pages taken
/// out, and the pages put into a document that asks for no password.
@MainActor
final class OpensWithoutUITests: XCTestCase {
    private static let locked = "variant-encrypted-aes256"

    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    private func openLocked(_ language: String, arguments: [String] = []) throws -> PartBApp {
        let ui = try PartBApp.launch(language: language, fixture: Self.locked, arguments: arguments)
        let field = ui.app.secureTextFields["document.password"]
        XCTAssertTrue(field.waitForExistence(timeout: 40), "it asks for its password: \(ui.tree)")
        field.tap()
        // In Arabic the keyboard that comes up is the Arabic one, which has no
        // key for these letters: nothing was typed, and the page never came.
        // A person goes to the next keyboard; so does this. An empty field's
        // value is its placeholder's words, so the dots are counted.
        func dots() -> Int { (field.value as? String ?? "").filter { "•●".contains($0) }.count }
        for attempt in 0..<4 {
            field.typeText("warraq")
            if ui.poll(timeout: 3, { dots() == 6 }) { break }
            // What the keyboard has is asked of itself: on an iPad the key was
            // not found by the two names it had before (run 53291024613).
            let keys = ui.app.keyboards.buttons.allElementsBoundByIndex.filter(\.exists)
            let focus = field.value(forKey: "hasKeyboardFocus") as? Bool
            print("TYPED password: \(dots()) of 6 letters, attempt \(attempt + 1), focus \(focus.map { "\($0)" } ?? "unknown"), keyboards \(ui.app.keyboards.count), its buttons \(keys.map { "\($0.identifier)/\($0.label)" })")
            if dots() > 0 { field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 12)) }
            let names = ["Next keyboard", "لوحة المفاتيح التالية"]
            let next = ui.app.buttons.matching(NSPredicate(format: "label IN %@ OR identifier IN %@", names, names)).firstMatch
            if next.exists {
                next.tap()
            } else if let other = keys.first(where: { "\($0.identifier) \($0.label)".localizedCaseInsensitiveContains("next") || $0.label.contains("التالي") }) {
                other.tap()
            }
            if focus == false { field.tap() }
        }
        XCTAssertEqual(dots(), 6, "the password is typed: \(field.value ?? "")")
        ui.app.buttons["document.password.open"].tap()
        if !ui.page.waitForExistence(timeout: 30) {
            // What stands there instead, in one line: a log keeps no more.
            let said = ui.app.staticTexts.allElementsBoundByIndex.prefix(12).map(\.label)
            let buttons = ui.app.buttons.allElementsBoundByIndex.prefix(20).map { "\($0.identifier)/\($0.label)" }
            print("TYPED password, no page: \(said) | \(buttons) | alerts \(ui.app.alerts.count), sheets \(ui.app.sheets.count)")
        }
        ui.waitForPage(containing: "الفصل الأول")
        return ui
    }

    private func words(_ identifier: String, in ui: PartBApp) -> XCUIElement {
        ui.app.staticTexts.matching(identifier: identifier).firstMatch
    }

    /// A row of the bar's menu, by its identifier or its words: iOS does not
    /// always hand a menu's identifiers on.
    private func pick(_ identifier: String, or label: String, in ui: PartBApp) {
        let row = ui.app.buttons.matching(NSPredicate(format: "identifier == %@ OR label == %@", identifier, label)).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "\(identifier): \(ui.tree)")
        row.tap()
    }

    private func takeOutTheFirstPage(_ ui: PartBApp, extract: String) {
        ui.settle()
        ui.app.buttons["document.pages"].tap()
        let first = ui.app.buttons["pages.cell.0"]
        XCTAssertTrue(first.waitForExistence(timeout: 15), ui.tree)
        first.tap()
        ui.app.buttons["pages.more"].firstMatch.tap()
        pick("pages.extract", or: extract, in: ui)
        XCTAssertTrue(ui.app.buttons["produced.keep"].waitForExistence(timeout: 30), "the new file: \(ui.tree)")
    }

    func testAnExportAndPagesTakenOutSayTheyOpenWithoutAPassword() throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "bare-\(UUID().uuidString)", directoryHint: .isDirectory)
        let ui = try openLocked(PartBApp.english, arguments: ["-warraqExportDir", folder.path])
        ui.more("document.export", label: "Export…")
        ui.tapRow("export.text")
        XCTAssertTrue(ui.poll(timeout: 60) { ((try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []).contains { $0.hasSuffix(".txt") } },
                      "the text file is made")
        let exported = words("export.opensWithout", in: ui)
        XCTAssertTrue(ui.bringDown(exported), "said under the file: \(ui.tree)")
        XCTAssertEqual(exported.label, "“\(Self.locked)” asks for a password. What was taken from it opens without one.")
        // The PDF as it stands keeps its password.
        ui.tapRow("export.pdf")
        XCTAssertTrue(ui.poll(timeout: 30) { !exported.exists }, "nothing is said of the PDF itself: \(ui.tree)")
        ui.app.buttons["sheet.done"].tap()

        takeOutTheFirstPage(ui, extract: "Extract selected pages")
        let taken = words("produced.opensWithout", in: ui)
        XCTAssertTrue(taken.waitForExistence(timeout: 5), "said beside the new file: \(ui.tree)")
        XCTAssertEqual(taken.label, "“\(Self.locked)” asks for a password. What was taken from it opens without one.")
    }

    func testPagesTakenOutSayItInArabic() throws {
        let ui = try openLocked(PartBApp.arabic)
        takeOutTheFirstPage(ui, extract: "استخراج الصفحات المحددة")
        let taken = words("produced.opensWithout", in: ui)
        XCTAssertTrue(taken.waitForExistence(timeout: 5), "said beside the new file: \(ui.tree)")
        // The marks around a name that keep it in its own direction, unseen.
        let label = taken.label.filter { !"\u{2066}\u{2067}\u{2068}\u{2069}".contains($0) }
        XCTAssertEqual(label, "يطلب «\(Self.locked)» كلمة مرور، أما ما أُخذ منه فيُفتح من دونها.")
    }

    func testPagesPutIntoAnOpenDocumentSayTheyOpenWithoutAPassword() throws {
        let file = try PartBApp.copyFixture(Self.locked)
        let ui = try PartBApp.launch(fixture: PartBApp.invoice, arguments: ["-warraqInsert", file.path])
        ui.waitForPage(containing: "فاتورة")
        ui.app.buttons["document.pages"].tap()
        XCTAssertTrue(ui.app.buttons["pages.cell.0"].waitForExistence(timeout: 15), ui.tree)
        ui.app.buttons["pages.insert"].firstMatch.tap()
        pick("pages.insertFile", or: "Pages from a PDF…", in: ui)
        let alert = ui.app.alerts.firstMatch
        XCTAssertTrue(alert.waitForExistence(timeout: 20), "it asks for the password: \(ui.tree)")
        let field = alert.secureTextFields.firstMatch
        field.tap()
        field.typeText("warraq")
        alert.buttons["Insert"].tap()
        XCTAssertTrue(ui.app.buttons["pages.cell.3"].waitForExistence(timeout: 30), "its pages are in: \(ui.tree)")
        let said = words("pages.opensWithout", in: ui)
        XCTAssertTrue(said.waitForExistence(timeout: 5), "said over the pages: \(ui.tree)")
        XCTAssertEqual(said.label, "“\(Self.locked).pdf” asks for a password. Its pages in “\(PartBApp.invoice)” open without one.")
        // Read, and put away.
        ui.app.buttons["pages.opensWithout.close"].tap()
        XCTAssertTrue(ui.poll(timeout: 10) { !said.exists })
    }
}
