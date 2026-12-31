import UIKit
import XCTest

/// The screens that spoke English to an Arabic reader (2026-12-31), opened in
/// Arabic: the tour, Help and its guides, and the tools of the Library. The
/// words themselves are checked without a Mac (scripts/ios/check-arabic.py);
/// this looks at what the app puts on the screen. With WARRAQ_STORE_DIR set,
/// each screen is photographed.
@MainActor
final class ArabicScreensUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = true
    }

    private func launch(tour: Bool = false, language: String = "ar", more: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = [
            "-AppleLanguages", "(\(language))", "-AppleLocale", language == "ar" ? "ar_SA" : "en_US", "-language", language,
            "-appearance", "light", "-theme", "zood", "-warraqFresh", "1",
        ] + (tour ? ["-warraqOnboarding", "show"] : []) + more
        app.launch()
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    private func pause(_ seconds: TimeInterval) {
        RunLoop.current.run(until: Date(timeIntervalSinceNow: seconds))
    }

    /// Two words or more in Latin letters with no Arabic among them, other than a name.
    private func isEnglish(_ text: String) -> Bool {
        guard !["ZOOD PDF", "Google Drive", "Apple Intelligence"].contains(text), text.contains(" ") else { return false }
        // The version line of a problem report is for whoever reads the report.
        guard text.range(of: "^ZOOD PDF [0-9.]+ \\([0-9]+\\), core ", options: .regularExpression) == nil else { return false }
        return !text.unicodeScalars.contains { (0x0600...0x06FF).contains($0.value) }
            && text.range(of: "[a-z]{2,}", options: .regularExpression) != nil
    }

    /// Every text and button on the screen, read in one go: asked for one at
    /// a time they took minutes, and on the iPad the question timed out.
    private func readWords(on app: XCUIApplication) throws -> [String] {
        var found: [String] = []
        var waiting: [any XCUIElementSnapshot] = [try app.snapshot()]
        while let next = waiting.popLast() {
            if next.elementType == .staticText || next.elementType == .button { found.append(next.label) }
            waiting += next.children
        }
        return found
    }

    private func look(_ app: XCUIApplication, _ name: String) throws {
        pause(1.5)
        let words = try readWords(on: app)
        let english = Set(words.filter(isEnglish)).sorted()
        XCTAssertTrue(english.isEmpty, "\(name) speaks English in the Arabic app: \(english.joined(separator: " | "))")
        XCTAssertFalse(words.isEmpty, "\(name) shows something")
        photograph("arabic-\(name)")
    }

    private func photograph(_ name: String) {
        guard let directory = ProcessInfo.processInfo.environment["WARRAQ_STORE_DIR"], !directory.isEmpty else { return }
        let folder = URL(filePath: directory, directoryHint: .isDirectory)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: folder.appending(path: "\(name).png"))
    }

    private func open(_ tool: String, in app: XCUIApplication) -> Bool {
        // The iPhone's Tools tab, the iPad's side bar, and its Home when an
        // iPad held upright has put the side bar away.
        let phone = app.tabBars.firstMatch.exists
        let ids = phone ? ["tools.\(tool)"] : ["tool.\(tool)", "home.\(tool)"]
        func tap() -> Bool {
            for id in ids where element(app, id).exists && element(app, id).isHittable {
                element(app, id).tap()
                return true
            }
            return false
        }
        if tap() { return true }
        let tab = app.tabBars.buttons["الأدوات"].firstMatch
        if phone, tab.waitForExistence(timeout: 5) { tab.tap() }
        for _ in 0..<5 {
            pause(1)
            if tap() { return true }
            // On the iPad the middle of the window can be the document's
            // column: a swipe there leaves Home where it was.
            if phone { app.swipeUp() } else { element(app, "library.home").swipeUp() }
        }
        return false
    }

    func testTheToolsSpeakArabic() throws {
        for tool in ["quickTools", "sort", "askZood", "cloud"] {
            let app = launch()
            XCTAssertTrue(element(app, "library.home").waitForExistence(timeout: 90), "Home")
            XCTAssertTrue(open(tool, in: app), "\(tool) can be opened")
            try look(app, tool)
            app.terminate()
        }
    }

    func testHelpSpeaksArabic() throws {
        let app = launch()
        XCTAssertTrue(element(app, "library.home").waitForExistence(timeout: 90), "Home")
        XCTAssertTrue(open("help", in: app), "Help can be opened")
        try look(app, "help")
        app.staticTexts["الفتح من OneDrive أو Google Drive"].firstMatch.tap()
        try look(app, "help-guide")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        pause(1)
        let report = element(app, "help.report")
        for _ in 0..<4 where !(report.exists && report.isHittable) { app.swipeUp() }
        try look(app, "help-end")
        report.tap()
        try look(app, "help-report")
    }

    /// With the largest letters a person can choose, a button's word stays in
    /// one piece: broken over two lines, the button stands taller than it is
    /// wide, and Arabic's joined letters come apart.
    func testTheLargestLettersKeepWordsWhole() throws {
        let largest = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        let folder = FileManager.default.temporaryDirectory.appending(path: "letters-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let source = try XCTUnwrap(Bundle(for: Self.self).url(forResource: PartBApp.invoice, withExtension: "pdf"))
        for name in ["فاتورة 1", "فاتورة 2"] { try FileManager.default.copyItem(at: source, to: folder.appending(path: "\(name).pdf")) }
        func isWhole(_ button: XCUIElement, _ name: String) {
            XCTAssertGreaterThan(button.frame.width, button.frame.height, "\(name) (\(button.label)) is broken over lines: \(button.frame)")
        }
        for language in ["ar", "en"] {
            let app = launch(language: language, more: ["-warraqImport", folder.path] + largest)
            XCTAssertTrue(element(app, "library.home").waitForExistence(timeout: 90), "Home")
            let index = app.buttons.matching(NSPredicate(format: "identifier IN {'library.stopIndexing', 'library.indexNow'}")).firstMatch
            XCTAssertTrue(index.waitForExistence(timeout: 30), "the line about the index")
            isWhole(index, "the index's button")
            let all = element(app, "home.seeAll.documents")
            XCTAssertTrue(all.waitForExistence(timeout: 30), "See all")
            isWhole(all, "See all")
            photograph("largest-home-\(language)")
            app.terminate()
            let one = try PartBApp.launch(language: language, fixture: PartBApp.invoice, arguments: largest)
            let add = one.app.buttons["document.addToLibrary.strip"]
            XCTAssertTrue(add.waitForExistence(timeout: 60), "the strip that offers to keep the file")
            isWhole(add, "Add")
            photograph("largest-document-\(language)")
            one.app.terminate()
        }
    }

    func testTheTourSpeaksArabic() throws {
        let app = launch(tour: true)
        XCTAssertTrue(element(app, "onboarding").waitForExistence(timeout: 90), "the tour")
        for page in 0..<12 {
            try look(app, "tour-\(page)")
            let next = app.buttons["onboarding.next"]
            guard next.exists else { break }
            next.tap()
        }
        XCTAssertTrue(app.buttons["onboarding.done"].exists, "the tour comes to its end")
    }
}
