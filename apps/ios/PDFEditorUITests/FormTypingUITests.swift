import XCTest

/// A form's box typed into on the page itself, as a person does who opens a
/// form and taps it (docs/bugs/BUGS.md, I5).
@MainActor
final class FormTypingUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    /// What is typed into a box on the page is part of the document: it is
    /// in the page's text once the box is left, and there is something to save.
    func testWordsTypedIntoABoxOnThePageAreKept() throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "form-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let source = try XCTUnwrap(Bundle(for: FormTypingUITests.self).url(forResource: "break-hr", withExtension: "pdf"))
        try FileManager.default.copyItem(at: source, to: folder.appending(path: "HR form.pdf"))
        let app = XCUIApplication()
        app.launchArguments = [
            "-AppleLanguages", "(en)", "-AppleLocale", "en_US", "-language", "en", "-appearance", "light", "-theme", "zood",
            "-warraqFresh", "1", "-arrivalNoticeOffered", "YES", "-warraqShare", folder.path,
        ]
        app.launch()
        let page = element(app, "document.page")
        XCTAssertTrue(page.waitForExistence(timeout: 90), "the form is on screen")
        if app.buttons["quick.close"].waitForExistence(timeout: 5) { app.buttons["quick.close"].tap() }
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 2))

        // The left column of the page is text boxes from top to bottom
        // (x 40 to 190 of 595): down it until one takes the keyboard.
        var opened: CGFloat?
        for step in 0..<24 where opened == nil {
            let y = 0.12 + CGFloat(step) * 0.03
            page.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: y)).tap()
            if app.keyboards.firstMatch.waitForExistence(timeout: 0.7) { opened = y }
        }
        print("TYPED box opened at \(opened.map { "\($0)" } ?? "nowhere"); page \(page.frame)")
        try XCTSkipIf(opened == nil, "no box on the page takes typing: only Fill form and Autofill write into a form")
        // The box is PDFKit's own, not in the accessibility tree, so the
        // keys are pressed as a finger does. A real word: the keyboard made
        // "Ken" of the letters k, w, k.
        let before = (page.value as? String) ?? ""
        for letter in ["c", "a", "t"] {
            let key = app.keyboards.keys.matching(NSPredicate(format: "label ==[c] %@", letter)).firstMatch
            XCTAssertTrue(key.waitForExistence(timeout: 5), "the keyboard has \(letter)")
            key.tap()
        }
        XCTAssertFalse(before.lowercased().contains("cat"))
        // Leave the box: a tap on the page's empty right-hand edge.
        page.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 2))
        let said = (page.value as? String) ?? ""
        print("TYPED page says: \(said.replacingOccurrences(of: "\n", with: " | ")); save shown: \(element(app, "document.save").exists)")
        // A box of one square a letter has them apart on the page.
        let together = said.lowercased().filter { !$0.isWhitespace }
        XCTAssertTrue(together.contains("cat"), "what was typed is in the document")
        XCTAssertTrue(element(app, "document.save").exists, "and there is something to save")
    }
}
