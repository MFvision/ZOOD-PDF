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
        guard target.waitForExistence(timeout: timeout) else {
            XCTFail("\(id) is not there")
            return false
        }
        if !target.isHittable { app.swipeUp() }
        target.tap()
        return true
    }

    /// A row of the iPad's sidebar. Home's own rows into the sections carry
    /// the same names, so the sidebar's is asked for as a cell first.
    private func sidebarRow(_ app: XCUIApplication, _ name: String) -> XCUIElement {
        let cell = app.cells["sidebar.\(name)"].firstMatch
        if cell.waitForExistence(timeout: 5) { return cell }
        let inside = app.cells.descendants(matching: .any)["sidebar.\(name)"].firstMatch
        if inside.exists { return inside }
        return element(app, "sidebar.\(name)")
    }

    /// The document is on screen, where a finger reaches it.
    private func documentIsShown(_ app: XCUIApplication) -> Bool {
        let page = element(app, "document.page")
        return page.waitForExistence(timeout: 20) && page.isHittable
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
            app.swipeUp()
            shot("02-home-below", language)

            // My documents.
            if isPad {
                sidebarRow(app, "documents").tap()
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
            app.swipeDown()
            let pressed = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'document.' AND NOT identifier BEGINSWITH 'document.more.'")).firstMatch
            if pressed.waitForExistence(timeout: 5) {
                pressed.press(forDuration: 1.3)
                let rename = button(app, ["Rename…", "إعادة التسمية…"])
                XCTAssertTrue(rename.waitForExistence(timeout: 5), "a long press shows the file's menu")
                shot("07b-long-press", language)
                // Out of the menu, or out of the document if the press opened it.
                if rename.exists {
                    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.08)).tap()
                } else if !element(app, "library.grid").exists {
                    app.navigationBars.buttons.firstMatch.tap()
                }
                RunLoop.current.run(until: Date(timeIntervalSinceNow: 1))
            }

            // Select two, then delete them: the Undo banner.
            tap(app, "documents.arrange")
            let select = button(app, ["Select", "تحديد"])
            if select.waitForExistence(timeout: 5) { select.tap() }
            for name in arabic ? ["قصيدة", "نموذج طلب إجازة", "تقرير الربع الثالث"] : ["Poem", "Leave request form", "Q3 report"] {
                let cell = element(app, "document.\(name)")
                if cell.exists { cell.tap() }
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
                app.navigationBars.buttons.firstMatch.tap()
                RunLoop.current.run(until: Date(timeIntervalSinceNow: 1))
            }

            // Inside the folder, in the Library's own pane.
            if tap(app, "folder.\(folderName)") {
                RunLoop.current.run(until: Date(timeIntervalSinceNow: 1))
                shot("11-inside-folder", language)
                // The file moved there opens, and on the iPad Close puts it away.
                let moved = element(app, "document.\(invoiceName)")
                if moved.waitForExistence(timeout: 5) {
                    moved.tap()
                    XCTAssertTrue(documentIsShown(app), "a document in a folder opens on screen")
                    shot("13-opened-from-folder", language)
                    if isPad {
                        if tap(app, "document.close") {
                            XCTAssertTrue(element(app, "library.grid").waitForExistence(timeout: 10), "Close brings the Library back")
                            shot("14-closed", language)
                        }
                    } else {
                        app.navigationBars.buttons.firstMatch.tap()
                    }
                }
            }

            // The iPad: Home's "See all" opens My documents in the Library's
            // pane, and a document from there opens beside it (it used to
            // take the document's pane and hide what was opened).
            if isPad {
                sidebarRow(app, "home").tap()
                RunLoop.current.run(until: Date(timeIntervalSinceNow: 1))
                shot("15-home-after", language)
                var seeAll = element(app, "home.seeAll.documents")
                if !seeAll.waitForExistence(timeout: 5) { seeAll = button(app, ["See all", "عرض الكل"]) }
                if seeAll.waitForExistence(timeout: 5) {
                    seeAll.tap()
                    XCTAssertTrue(element(app, "library.grid").waitForExistence(timeout: 10), "See all opens My documents")
                    shot("16-see-all", language)
                    let remainingName = arabic ? "نظام حماية حقوق المؤلف" : "Copyright law"
                    let remaining = element(app, "document.\(remainingName)")
                    if remaining.waitForExistence(timeout: 5) {
                        remaining.tap()
                        XCTAssertTrue(documentIsShown(app), "a document from See all opens on screen")
                        shot("17-opened-from-see-all", language)
                        tap(app, "document.close")
                        RunLoop.current.run(until: Date(timeIntervalSinceNow: 1))
                        shot("18-closed-again", language)
                    } else {
                        XCTFail("the remaining document under See all")
                    }
                } else {
                    XCTFail("See all on Home's My documents row")
                }
            }
            app.terminate()
        }
    }

    func test02Remote() throws {
        for language in Self.languages {
            let app = try launch(language)
            app.swipeUp()
            app.swipeUp()
            if tap(app, "home.remote") {
                RunLoop.current.run(until: Date(timeIntervalSinceNow: 2))
                shot("12-remote", language)
            }
            app.terminate()
        }
    }
}
