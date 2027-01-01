import UIKit
import XCTest

/// Files shared to the app, as the person meets them: one is open when they
/// come in, with the quick options over it; several are at the top of Home,
/// marked new. `-warraqShare <folder>` leaves the files in the Inbox as the
/// share extension does. With WARRAQ_STORE_DIR set, each step is photographed.
@MainActor
final class ArrivalsUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    private func launch(sharing files: [(fixture: String, name: String)], language: String, trying: String = "", importing: URL? = nil) throws -> XCUIApplication {
        let folder = FileManager.default.temporaryDirectory.appending(path: "shared-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        for file in files {
            let source = try XCTUnwrap(Bundle(for: ArrivalsUITests.self).url(forResource: file.fixture, withExtension: "pdf"))
            try FileManager.default.copyItem(at: source, to: folder.appending(path: "\(file.name).pdf"))
        }
        let holdups = folder.appending(path: "holdups.txt")
        let app = XCUIApplication()
        app.launchArguments = [
            "-AppleLanguages", "(\(language))",
            "-AppleLocale", language == "ar" ? "ar_SA" : "en_US",
            "-language", language,
            "-appearance", "light",
            "-theme", "zood",
            "-warraqFresh", "1",
            "-arrivalNoticeOffered", language == "ar" ? "NO" : "YES",
            "-warraqShare", folder.path,
            "-warraqHoldups", holdups.path,
        ]
        if let importing { app.launchArguments += ["-warraqImport", importing.path] }
        if !trying.isEmpty { app.launchArguments += ["-warraqTry", trying] }
        // In the log whether it passes or not: a time-out here is a busy app or a busy Mac.
        addTeardownBlock {
            let held = (try? String(contentsOf: holdups, encoding: .utf8)) ?? "none"
            print("HOLDUPS \(trying) \(language), \(files.count) shared: \(held.replacingOccurrences(of: "\n", with: "; "))")
        }
        app.launch()
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    /// What the screen says, for a failure read in a log.
    private func onScreen(_ app: XCUIApplication) -> String {
        app.staticTexts.allElementsBoundByIndex.prefix(25).map(\.label).joined(separator: " | ")
    }

    private func shot(_ name: String) {
        guard let directory = ProcessInfo.processInfo.environment["WARRAQ_STORE_DIR"], !directory.isEmpty else { return }
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 1.2))
        let folder = URL(filePath: directory, directoryHint: .isDirectory)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: folder.appending(path: "\(name).png"))
    }

    func testOneSharedFileIsOpenWithItsQuickOptions() throws {
        for language in ["ar", "en"] {
            let app = try launch(sharing: [("acroform-pdflib-arabic-fields", language == "ar" ? "نموذج طلب إجازة" : "Leave request form")], language: language)
            XCTAssertTrue(element(app, "document.page").waitForExistence(timeout: 90), "the shared file is on screen")
            XCTAssertTrue(app.buttons["quick.autofill"].waitForExistence(timeout: 10))
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 1))
            for option in ["sign", "autofill", "summarize", "ask"] {
                XCTAssertTrue(app.buttons["quick.\(option)"].waitForExistence(timeout: 10), option)
                XCTAssertTrue(app.buttons["quick.\(option)"].isHittable, "\(option) is in sight, not past the edge")
            }
            XCTAssertEqual(element(app, "arrival.notice").exists, language == "ar", "the notification is offered once")
            shot("shared-one-\(language)")

            app.buttons["quick.summarize"].tap()
            XCTAssertTrue(element(app, "ai.answer").waitForExistence(timeout: 60), "the summary starts by itself: \(onScreen(app))")
            shot("shared-summary-\(language)")
            app.buttons["sheet.done"].firstMatch.tap()

            let sign = app.buttons["quick.sign"]
            XCTAssertTrue(sign.waitForExistence(timeout: 10))
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 1))
            sign.tap()
            XCTAssertTrue(app.navigationBars.element(boundBy: 0).waitForExistence(timeout: 10))
            shot("shared-sign-\(language)")
            app.terminate()
        }
    }

    /// Which one change lets the iPad's screen settle as a shared file opens.
    func testWhatKeepsTheScreenBusy() throws {
        try XCTSkipIf(UIDevice.current.userInterfaceIdiom != .pad, "seen on the iPad alone")
        continueAfterFailure = true
        // Files being read into the index: Home changes beside the document.
        let library = FileManager.default.temporaryDirectory.appending(path: "library-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: library, withIntermediateDirectories: true)
        for fixture in ["coretext-sfarabic-mixed-invoice", "chrome-notonaskh-justified-3pages"] {
            let source = try XCTUnwrap(Bundle(for: ArrivalsUITests.self).url(forResource: fixture, withExtension: "pdf"))
            for k in 1...5 { try FileManager.default.copyItem(at: source, to: library.appending(path: "\(fixture)-\(k).pdf")) }
        }
        for _ in 1...3 {
            for change in ["beside", "beside,nofocus", "beside,nosearch", "beside,nobar", "beside,notitle"] {
                let app = try launch(sharing: [("acroform-pdflib-arabic-fields", "Leave request form")], language: "en", trying: change, importing: library)
                // Nothing is asked of the app: a question to it takes its time too.
                RunLoop.current.run(until: Date(timeIntervalSinceNow: 20))
                app.terminate()
            }
        }
        // On its side all three columns stand beside each other.
        XCUIDevice.shared.orientation = .landscapeLeft
        for change in ["side", "side,nofocus", "side", "side,nofocus"] {
            let app = try launch(sharing: [("acroform-pdflib-arabic-fields", "Leave request form")], language: "en", trying: change, importing: library)
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 20))
            app.terminate()
        }
        XCUIDevice.shared.orientation = .portrait
    }

    /// The Library's columns after the document is put away, the sidebar
    /// opened, and the iPad turned and turned back.
    func testTheColumnsAfterADocument() throws {
        try XCTSkipIf(UIDevice.current.userInterfaceIdiom != .pad, "seen on the iPad alone")
        continueAfterFailure = true
        let app = try launch(sharing: [("acroform-pdflib-arabic-fields", "Leave request form")], language: "en", trying: "ready")
        XCTAssertTrue(element(app, "document.page").waitForExistence(timeout: 90))
        shot("columns-document")
        app.buttons["document.close"].firstMatch.tap()
        XCTAssertTrue(element(app, "library.home").waitForExistence(timeout: 20))
        shot("columns-library")
        print("HOLDUPS buttons: \(app.navigationBars.buttons.allElementsBoundByIndex.prefix(12).map { "\($0.identifier)|\($0.label)" })")
        app.navigationBars.buttons.matching(NSPredicate(format: "identifier CONTAINS[c] 'sidebar' OR label CONTAINS[c] 'sidebar'")).firstMatch.tap()
        XCTAssertTrue(element(app, "sidebar.recents").waitForExistence(timeout: 20))
        shot("columns-sidebar")
        element(app, "sidebar.recents").tap()
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 2))
        shot("columns-recents")
        XCUIDevice.shared.orientation = .landscapeLeft
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 4))
        shot("columns-landscape")
        XCUIDevice.shared.orientation = .portrait
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 4))
        shot("columns-upright-again")
        app.terminate()
    }

    func testSeveralSharedFilesAreAtTheTopOfHome() throws {
        for language in ["ar", "en"] {
            let arabic = language == "ar"
            let app = try launch(sharing: [
                ("coretext-sfarabic-mixed-invoice", arabic ? "فاتورة أكتوبر" : "October invoice"),
                ("chrome-notonaskh-justified-3pages", arabic ? "تقرير الربع الثالث" : "Q3 report"),
            ], language: language)
            XCTAssertTrue(element(app, "home.justAdded").waitForExistence(timeout: 90))
            let first = app.buttons["justAdded.\(arabic ? "فاتورة أكتوبر" : "October invoice")"]
            XCTAssertTrue(first.waitForExistence(timeout: 10))
            shot("shared-several-\(language)")
            app.buttons["justAdded.options.\(arabic ? "فاتورة أكتوبر" : "October invoice")"].tap()
            let summarize = app.buttons["justAdded.summarize"]
            XCTAssertTrue(summarize.waitForExistence(timeout: 10))
            shot("shared-several-options-\(language)")
            summarize.tap()
            XCTAssertTrue(element(app, "ai.answer").waitForExistence(timeout: 60), "opened, and summarized: \(onScreen(app))")
            app.terminate()
        }
    }
}
