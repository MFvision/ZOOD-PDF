import UIKit
import XCTest

/// Pictures of the Library's screens for a design check: Home for someone
/// with documents, My documents with a folder, a file's menu, Move, Select,
/// the Undo banner, Recently deleted and the phone remote's start — on the
/// iPhone and the iPad, in Arabic and English. Into WARRAQ_STORE_DIR (the
/// "Library pictures" workflow sets it; without it every test is skipped).
/// Each step also checks the screen is there, so it doubles as a UI test of
/// the new Library.
@MainActor
final class LibraryAuditTests: XCTestCase {
    private static let languages = [PartBApp.arabic, PartBApp.english]

    override func setUpWithError() throws {
        continueAfterFailure = true
        guard Self.directory != nil else {
            throw XCTSkip("WARRAQ_STORE_DIR is not set; the Library pictures workflow sets it")
        }
    }

    private static var directory: String? {
        let directory = ProcessInfo.processInfo.environment["WARRAQ_STORE_DIR"]
        return directory?.isEmpty == false ? directory : nil
    }

    private var isPad: Bool { UIDevice.current.userInterfaceIdiom == .pad }

    private func demoLibrary(_ language: String) throws -> URL {
        let names: [(fixture: String, ar: String, en: String)] = [
            ("variant-arabic-metadata-outlines-annots", "نظام حماية حقوق المؤلف", "Copyright law"),
            ("coretext-sfarabic-mixed-invoice", "فاتورة أكتوبر", "October invoice"),
            ("chrome-notonaskh-justified-3pages", "تقرير الربع الثالث", "Q3 report"),
            ("acroform-pdflib-arabic-fields", "نموذج طلب إجازة", "Leave request form"),
        ]
        final class Marker {}
        let bundle = Bundle(for: Marker.self)
        let folder = FileManager.default.temporaryDirectory.appending(path: "audit-\(language)-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        for entry in names {
            guard let source = bundle.url(forResource: entry.fixture, withExtension: "pdf") else { continue }
            try FileManager.default.copyItem(at: source, to: folder.appending(path: "\(language == PartBApp.arabic ? entry.ar : entry.en).pdf"))
        }
        return folder
    }

    private func launch(_ language: String) throws -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = [
            "-AppleLanguages", "(\(language))",
            "-AppleLocale", language == PartBApp.arabic ? "ar_SA" : "en_US",
            "-language", language,
            "-appearance", "light",
            "-theme", "zood",
            "-warraqFresh", "1",
            "-warraqImport", try demoLibrary(language).path,
        ]
        app.launch()
        XCTAssertTrue(element(app, "library.home").waitForExistence(timeout: 90), "the home screen")
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 5))
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    @discardableResult
    private func tap(_ app: XCUIApplication, _ id: String, timeout: TimeInterval = 15) -> Bool {
        let target = element(app, id)
        var found = target.waitForExistence(timeout: timeout)
        // What is below the fold is scrolled to; a lazy grid has not even
        // made it until then.
        var swipes = 0
        while !(found && target.isHittable) && swipes < 6 {
            swipeLibrary(app)
            swipes += 1
            found = target.waitForExistence(timeout: 1)
        }
        guard found, target.isHittable else {
            XCTFail("\(id) is not there")
            return false
        }
        target.tap()
        return true
    }

    /// Scrolls the Library's own pane. On the iPad the middle of the screen
    /// is the document's pane, so a swipe there moves the wrong one.
    private func swipeLibrary(_ app: XCUIApplication, up: Bool = true) {
        for id in ["library.home", "library.grid"] {
            let pane = element(app, id)
            if pane.exists {
                if up { pane.swipeUp() } else { pane.swipeDown() }
                return
            }
        }
        if up { app.swipeUp() } else { app.swipeDown() }
    }

    /// Back in the Library's pane, by its own Back button.
    private func back(_ app: XCUIApplication) {
        let named = app.buttons["BackButton"].firstMatch
        if named.exists && named.isHittable {
            named.tap()
        } else {
            let first = app.navigationBars.buttons.firstMatch
            if first.exists { first.tap() }
        }
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 1))
    }

    /// The way into a section on the iPad: the sidebar's row when the
    /// sidebar is showing, else Home's own row of the same name (held
    /// upright the sidebar is put away, and its rows cannot be pressed).
    private func sectionRow(_ app: XCUIApplication, _ name: String) -> XCUIElement? {
        let rows = app.descendants(matching: .any).matching(identifier: "sidebar.\(name)")
        _ = rows.firstMatch.waitForExistence(timeout: 5)
        for _ in 0..<5 {
            if let row = rows.allElementsBoundByIndex.first(where: { $0.isHittable }) { return row }
            swipeLibrary(app)
        }
        return nil
    }

    /// The document's page is on screen, not in a pane that is put away.
    /// (Not `isHittable`: the pen's layer lies over the page.)
    private func documentIsShown(_ app: XCUIApplication) -> Bool {
        let page = element(app, "document.page")
        guard page.waitForExistence(timeout: 20) else { return false }
        let shown = page.frame.intersection(app.frame)
        return shown.width > 200 && shown.height > 200
    }

    /// A button by its label in either language.
    private func button(_ app: XCUIApplication, _ labels: [String]) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label IN %@", labels)).firstMatch
    }

    private func shot(_ name: String, _ language: String) {
        guard let directory = Self.directory else { return }
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 1.2))
        let data = XCUIScreen.main.screenshot().pngRepresentation
        let device = ProcessInfo.processInfo.environment["WARRAQ_DEVICE_SLUG"] ?? (isPad ? "iPad" : "iPhone")
        let folder = URL(filePath: directory, directoryHint: .isDirectory).appending(path: "\(device)/\(language)", directoryHint: .isDirectory)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try? data.write(to: folder.appending(path: "\(name).png"), options: .atomic)
    }

    func test00WarmUp() throws {
        let app = XCUIApplication()
        app.launchArguments = ["-warraqFresh", "1"]
        app.launch()
        _ = element(app, "library.home").waitForExistence(timeout: 120)
        app.terminate()
    }

    func test01Library() throws {
        for language in Self.languages {
            let app = try launch(language)
            let arabic = language == PartBApp.arabic
            shot("01-home", language)
            swipeLibrary(app)
            shot("02-home-below", language)

            // My documents.
            if isPad {
                if let row = sectionRow(app, "documents") { row.tap() } else { XCTFail("My documents from the iPad's Library") }
            } else {
                let tab = app.tabBars.buttons.matching(NSPredicate(format: "label IN %@", ["My files", "ملفاتي"])).firstMatch
                if tab.waitForExistence(timeout: 10) { tab.tap() }
                tap(app, "files.documents")
            }
            XCTAssertTrue(element(app, "library.grid").waitForExistence(timeout: 15), "My documents")
            shot("03-documents", language)

            // A new folder.
            tap(app, "documents.newFolder")
            tap(app, "documents.newFolder.make")
            let folderName = arabic ? "مجلد جديد" : "New folder"
            XCTAssertTrue(element(app, "folder.\(folderName)").waitForExistence(timeout: 10), "the new folder's card")
            shot("04-folder", language)

            // A file's menu from its More button, then Move to the folder.
            let invoiceName = arabic ? "فاتورة أكتوبر" : "October invoice"
            if tap(app, "document.more.\(invoiceName)") {
                RunLoop.current.run(until: Date(timeIntervalSinceNow: 1))
                shot("05-menu", language)
                let move = button(app, ["Move to…", "نقل إلى…"])
                if move.waitForExistence(timeout: 5) {
                    move.tap()
                    RunLoop.current.run(until: Date(timeIntervalSinceNow: 1))
                    shot("06-move", language)
                    tap(app, "move.\(folderName)")
                    RunLoop.current.run(until: Date(timeIntervalSinceNow: 1))
                    shot("07-moved", language)
                } else {
                    XCTFail("Move to… in the menu")
                }
            }

            // The same menu on a long press of a file that is fully in view.
            swipeLibrary(app, up: false)
            let pressed = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'document.' AND NOT identifier BEGINSWITH 'document.more.'")).firstMatch
            if pressed.waitForExistence(timeout: 5) {
                pressed.press(forDuration: 1.3)
                let rename = button(app, ["Rename…", "إعادة التسمية…"])
                XCTAssertTrue(rename.waitForExistence(timeout: 5), "a long press shows the file's menu")
                shot("07b-long-press", language)
                if rename.exists {
                    // Out of the menu by one of its own lines: Rename asks
                    // for the name, and Cancel leaves the file as it was.
                    // (A tap beside the menu does not always close it on
                    // the iPad.)
                    rename.tap()
                    let cancel = app.alerts.buttons.matching(NSPredicate(format: "identifier != 'documents.rename.done'")).firstMatch
                    if cancel.waitForExistence(timeout: 5) {
                        shot("07c-rename", language)
                        cancel.tap()
                    } else {
                        XCTFail("Rename asks for the new name")
                    }
                } else if !element(app, "library.grid").exists {
                    // The press opened the document instead.
                    back(app)
                }
                RunLoop.current.run(until: Date(timeIntervalSinceNow: 1))
            }

            // Select two, then delete them: the Undo banner.
            tap(app, "documents.arrange")
            let select = button(app, ["Select", "تحديد"])
            if select.waitForExistence(timeout: 5) { select.tap() }
            for name in arabic ? ["قصيدة", "نموذج طلب إجازة", "تقرير الربع الثالث"] : ["Poem", "Leave request form", "Q3 report"] {
                let cell = element(app, "document.\(name)")
                if cell.exists && cell.isHittable { cell.tap() }
            }
            shot("08-select", language)
            if tap(app, "documents.select.delete") {
                let confirm = element(app, "documents.delete.confirm")
                if confirm.waitForExistence(timeout: 5) { confirm.tap() }
                XCTAssertTrue(element(app, "library.undo").waitForExistence(timeout: 5), "Undo on the banner")
                shot("09-undo", language)
            } else {
                // Out of Select, so the steps below start from the list.
                let done = element(app, "documents.select.done")
                if done.exists { done.tap() }
            }

            // Recently deleted, and back.
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 7))
            if tap(app, "documents.bin") {
                XCTAssertTrue(element(app, "library.bin").waitForExistence(timeout: 10))
                shot("10-bin", language)
                back(app)
            }

            // Inside the folder, in the Library's own pane.
            if tap(app, "folder.\(folderName)") {
                RunLoop.current.run(until: Date(timeIntervalSinceNow: 1))
                shot("11-inside-folder", language)
                // The file moved there opens, and on the iPad Close puts it away.
                if tap(app, "document.\(invoiceName)", timeout: 5) {
                    XCTAssertTrue(documentIsShown(app), "a document in a folder opens on screen")
                    shot("13-opened-from-folder", language)
                    if isPad {
                        if tap(app, "document.close") {
                            XCTAssertTrue(element(app, "library.grid").waitForExistence(timeout: 10), "Close brings the Library back")
                            shot("14-closed", language)
                        }
                    } else {
                        back(app)
                    }
                }
            }

            // The iPad: Home's "See all" opens My documents in the Library's
            // pane, and a document from there opens beside it (it used to
            // take the document's pane and hide what was opened).
            if isPad {
                // Out of the folder and My documents, back to Home.
                for _ in 0..<4 where !element(app, "library.home").exists { back(app) }
                XCTAssertTrue(element(app, "library.home").waitForExistence(timeout: 5), "Back leads to Home")
                shot("15-home-after", language)
                if tap(app, "home.seeAll.documents", timeout: 5) {
                    XCTAssertTrue(element(app, "library.grid").waitForExistence(timeout: 10), "See all opens My documents")
                    shot("16-see-all", language)
                    let remainingName = arabic ? "نظام حماية حقوق المؤلف" : "Copyright law"
                    if tap(app, "document.\(remainingName)", timeout: 5) {
                        XCTAssertTrue(documentIsShown(app), "a document from See all opens on screen")
                        shot("17-opened-from-see-all", language)
                        tap(app, "document.close")
                        RunLoop.current.run(until: Date(timeIntervalSinceNow: 1))
                        shot("18-closed-again", language)
                    }
                }
            }
            app.terminate()
        }
    }

    func test02Remote() throws {
        for language in Self.languages {
            let app = try launch(language)
            swipeLibrary(app)
            swipeLibrary(app)
            if tap(app, "home.remote", timeout: 2) {
                RunLoop.current.run(until: Date(timeIntervalSinceNow: 2))
                shot("12-remote", language)
            }
            app.terminate()
        }
    }
}
