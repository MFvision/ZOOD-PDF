import UIKit
import XCTest

/// The App Store's pictures: the screens a new person should see first,
/// photographed at the simulator's full resolution as PNG, in Arabic and
/// English, into WARRAQ_STORE_DIR (the "App Store screenshots" workflow sets
/// it; without it every test here is skipped). The documents carry real
/// names, as a person's own library would.
/// Each screen is its own test, so one that cannot be reached does not cost
/// the others.
@MainActor
final class StoreScreenshotTests: XCTestCase {
    private static let languages = [PartBApp.arabic, PartBApp.english]

    override func setUpWithError() throws {
        continueAfterFailure = true
        guard Self.directory != nil else {
            throw XCTSkip("WARRAQ_STORE_DIR is not set; the App Store screenshots workflow sets it")
        }
    }

    private static var directory: String? {
        let directory = ProcessInfo.processInfo.environment["WARRAQ_STORE_DIR"]
        return directory?.isEmpty == false ? directory : nil
    }

    private var isPad: Bool { UIDevice.current.userInterfaceIdiom == .pad }

    /// Papers made for these pictures (`scripts/ios/store-samples.mjs`), never
    /// the test corpus: its pages name the project's old code name, and the
    /// pictures of 0.2.0 showed it in the store. The English pictures show
    /// English papers, all but the guide and the poem: those two are there to
    /// show Arabic.
    private static let guide = "store-guide"
    private static let invoice = "store-invoice"
    private static let report = "store-report"

    private static func paper(_ name: String, _ language: String) -> String {
        language == PartBApp.arabic || name == guide || name == "store-poem" ? name : "\(name)-en"
    }

    /// A library that looks like a person's: those papers under the names a
    /// person would give them, in the run's language.
    private func demoLibrary(_ language: String) throws -> URL {
        let names: [(fixture: String, ar: String, en: String)] = [
            (Self.guide, "دليل الموظف", "Employee guide"),
            (Self.invoice, "فاتورة أكتوبر", "October invoice"),
            (Self.report, "تقرير الربع الثالث", "Q3 report"),
            ("store-leave", "نموذج طلب إجازة", "Leave request form"),
            ("store-quote", "عرض سعر", "Price quote"),
            ("store-poem", "قصيدة", "Poem"),
        ]
        final class Marker {}
        let bundle = Bundle(for: Marker.self)
        let folder = FileManager.default.temporaryDirectory.appending(path: "store-\(language)-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        for entry in names {
            let paper = Self.paper(entry.fixture, language)
            let source = try XCTUnwrap(bundle.url(forResource: paper, withExtension: "pdf"), "\(paper).pdf is in the UI test bundle")
            let name = language == PartBApp.arabic ? entry.ar : entry.en
            try FileManager.default.copyItem(at: source, to: folder.appending(path: "\(name).pdf"))
        }
        return folder
    }

    /// One named document, copied where the app may write it.
    private func named(_ fixture: String, ar: String, en: String, language: String) throws -> URL {
        let source = try PartBApp.copyFixture(Self.paper(fixture, language))
        let target = source.deletingLastPathComponent().appending(path: "\(language == PartBApp.arabic ? ar : en).pdf")
        try FileManager.default.moveItem(at: source, to: target)
        return target
    }

    private func launchHome(_ language: String, appearance: String = "light") throws -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = [
            "-AppleLanguages", "(\(language))",
            "-AppleLocale", language == PartBApp.arabic ? "ar_SA" : "en_US",
            "-language", language,
            "-appearance", appearance,
            "-theme", "zood",
            "-warraqFresh", "1",
            "-warraqImport", try demoLibrary(language).path,
            "-warraqStoreShots", "1",
        ]
        app.launch()
        XCTAssertTrue(app.descendants(matching: .any)["library.home"].firstMatch.waitForExistence(timeout: 60), "the home screen")
        // The thumbnails of the imported files are drawn after the import.
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 6))
        return app
    }

    private func openDocument(_ fixture: String, ar: String, en: String, language: String, appearance: String = "light", extra: [String] = []) throws -> PartBApp {
        let file = try named(fixture, ar: ar, en: en, language: language)
        return try PartBApp.launch(language: language, appearance: appearance, file: file, arguments: ["-theme", "zood", "-warraqFresh", "1", "-warraqStoreShots", "1"] + extra)
    }

    /// What a person's own document looks like: no "not in your library"
    /// strip, no keyboard tip, and on the iPad the document across the
    /// whole screen (the sidebar and the Library folded away).
    private func tidy(_ ui: PartBApp) {
        let app = ui.app
        let strip = app.buttons["document.addToLibrary.strip"]
        if strip.waitForExistence(timeout: 5) {
            let y = strip.frame.midY
            let closes = app.buttons.matching(NSPredicate(format: "label IN %@", ["Close", "إغلاق"])).allElementsBoundByIndex
            if let close = closes.first(where: { abs($0.frame.midY - y) < 30 && $0.isHittable }) { close.tap() }
        }
        if isPad {
            for _ in 0..<3 {
                let width = ui.page.frame.width
                if width > app.frame.width * 0.8 { break }
                let toggle = app.buttons.matching(NSPredicate(format: "identifier == 'ToggleSidebar' OR label IN %@", ["Hide Sidebar", "إخفاء الشريط الجانبي", "Sidebar", "الشريط الجانبي"])).firstMatch
                guard toggle.exists, toggle.isHittable else { break }
                toggle.tap()
                RunLoop.current.run(until: Date(timeIntervalSinceNow: 1))
            }
        }
    }

    /// The keyboard's first-time tip, when it is up.
    private func dismissKeyboardTip(_ app: XCUIApplication) {
        let tip = app.buttons.matching(NSPredicate(format: "label IN %@", ["Continue", "متابعة"])).firstMatch
        if tip.waitForExistence(timeout: 2), tip.isHittable { tip.tap() }
    }

    /// The screen at full resolution, as the App Store takes it.
    private func shot(_ name: String, _ language: String) {
        guard let directory = Self.directory else { return }
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 1.2))
        let data = XCUIScreen.main.screenshot().pngRepresentation
        let device = ProcessInfo.processInfo.environment["WARRAQ_DEVICE_SLUG"] ?? (isPad ? "iPad" : "iPhone")
        let folder = URL(filePath: directory, directoryHint: .isDirectory).appending(path: "\(device)/\(language)", directoryHint: .isDirectory)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try data.write(to: folder.appending(path: "\(name).png"), options: .atomic)
        } catch {
            XCTFail("could not keep \(name): \(error)")
        }
    }

    // MARK: - The screens

    /// The first launch on a fresh CI simulator can time out; this one
    /// takes that cost so the pictures after it do not.
    func test00WarmUp() throws {
        let app = XCUIApplication()
        app.launchArguments = ["-warraqFresh", "1"]
        app.launch()
        _ = app.descendants(matching: .any)["library.home"].firstMatch.waitForExistence(timeout: 120)
        app.terminate()
    }

    func test01Home() throws {
        for language in Self.languages {
            let app = try launchHome(language)
            shot("01-home", language)
            app.terminate()
        }
    }

    func test02HomeDark() throws {
        for language in Self.languages {
            let app = try launchHome(language, appearance: "dark")
            shot("02-home-dark", language)
            app.terminate()
        }
    }

    func test03Read() throws {
        for language in Self.languages {
            let ui = try openDocument(Self.guide, ar: "دليل الموظف", en: "Employee guide", language: language)
            ui.waitForPage(containing: "الفصل")
            tidy(ui)
            shot("03-read", language)
            ui.app.terminate()
        }
    }

    func test04Search() throws {
        for language in Self.languages {
            let ui = try openDocument(Self.guide, ar: "دليل الموظف", en: "Employee guide", language: language)
            ui.waitForPage(containing: "الفصل")
            tidy(ui)
            ui.app.buttons["document.search"].tap()
            dismissKeyboardTip(ui.app)
            ui.type("الفصل", into: "search.field")
            dismissKeyboardTip(ui.app)
            _ = ui.app.buttons["search.count"].waitForExistence(timeout: 20)
            // The hits, without the keyboard over them.
            ui.app.textFields["search.field"].typeText("\n")
            shot("04-search", language)
            ui.app.terminate()
        }
    }

    func test05Markup() throws {
        for language in Self.languages {
            let ui = try openDocument(Self.report, ar: "تقرير الربع الثالث", en: "Q3 report", language: language)
            ui.waitForPage(containing: language == PartBApp.arabic ? "ال" : "quarter")
            tidy(ui)
            ui.app.buttons["document.markup"].tap()
            ui.tapMarkup("markup.highlight")
            // A stroke of the highlighter along the summary's second line. The
            // paper is as wide as the page view, so its height is known.
            let page = ui.page
            if page.waitForExistence(timeout: 10) {
                let width = page.frame.width
                let line = width * 297 / 210 * 0.437
                let corner = page.coordinate(withNormalizedOffset: .zero)
                let a = corner.withOffset(CGVector(dx: width * 0.85, dy: line))
                let b = corner.withOffset(CGVector(dx: width * 0.2, dy: line))
                a.press(forDuration: 0.1, thenDragTo: b, withVelocity: .slow, thenHoldForDuration: 0.1)
            }
            ui.tapMarkup("markup.ink")
            _ = ui.app.buttons["pen.color.red"].waitForExistence(timeout: 10)
            shot("05-markup", language)
            ui.app.terminate()
        }
    }

    func test06Sign() throws {
        for language in Self.languages {
            let ui = try openDocument(Self.invoice, ar: "فاتورة أكتوبر", en: "October invoice", language: language)
            ui.waitForPage(containing: language == PartBApp.arabic ? "فاتورة" : "Invoice")
            tidy(ui)
            ui.app.buttons["document.markup"].tap()
            let canvas = ui.openSignatureCanvas()
            XCTAssertTrue(canvas.waitForExistence(timeout: 10), "the signature canvas")
            // A test's finger only draws straight lines, which in the 0.2.0
            // pictures looked like nobody's signature: the app draws this one
            // (`signedForTheStore`, Debug builds).
            let clear = ui.app.buttons["signature.clear"]
            let deadline = Date(timeIntervalSinceNow: 10)
            while !clear.isEnabled, Date() < deadline { RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.3)) }
            XCTAssertTrue(clear.isEnabled, "a signature is drawn")
            shot("06-sign", language)
            ui.app.terminate()
        }
    }

    func test07Pages() throws {
        for language in Self.languages {
            let ui = try openDocument(Self.report, ar: "تقرير الربع الثالث", en: "Q3 report", language: language)
            ui.waitForPage(containing: language == PartBApp.arabic ? "ال" : "quarter")
            tidy(ui)
            ui.viewControl("document.thumbnails.toggle", menuLabel: language == PartBApp.arabic ? "المصغّرات" : "Thumbnails")
            _ = ui.app.buttons["thumbnail.0"].waitForExistence(timeout: 10)
            shot("07-pages", language)
            ui.app.terminate()
        }
    }

    /// The iPad (and an unfolded iPhone Duo) lays a document out as a book.
    func test08TwoPages() throws {
        guard isPad else { throw XCTSkip("two pages side by side is for the wide screens") }
        for language in Self.languages {
            let ui = try openDocument(Self.report, ar: "تقرير الربع الثالث", en: "Q3 report", language: language, extra: ["-view.layout", "book"])
            ui.waitForPage(containing: language == PartBApp.arabic ? "ال" : "quarter")
            tidy(ui)
            shot("08-two-pages", language)
            ui.app.terminate()
        }
    }

    func test09Tools() throws {
        guard !isPad else { throw XCTSkip("the iPad keeps its sidebar, with the tools on Home") }
        for language in Self.languages {
            let app = try launchHome(language)
            let tools = app.tabBars.buttons.element(boundBy: 3)
            if tools.waitForExistence(timeout: 10) {
                tools.tap()
                shot("09-tools", language)
            }
            app.terminate()
        }
    }

    /// The phone remote for ZOOD PDF on a computer: present, a trackpad,
    /// the clipboard and files sent across.
    func test10Remote() throws {
        for language in Self.languages {
            let app = try launchHome(language)
            if isPad {
                let remote = app.buttons["library.remote"].firstMatch
                if remote.waitForExistence(timeout: 10) { remote.tap() }
            } else {
                let tools = app.tabBars.buttons.element(boundBy: 3)
                if tools.waitForExistence(timeout: 10) { tools.tap() }
                let remote = app.buttons["tools.remote"].firstMatch
                if remote.waitForExistence(timeout: 10) { remote.tap() }
            }
            let done = app.buttons.matching(NSPredicate(format: "label IN %@", ["Done", "تم"])).firstMatch
            _ = done.waitForExistence(timeout: 10)
            shot("10-remote", language)
            app.terminate()
        }
    }

    /// Copy, AirDrop, Mail, Save to Files: the system's share sheet with the PDF.
    func test11Share() throws {
        for language in Self.languages {
            let ui = try openDocument(Self.invoice, ar: "فاتورة أكتوبر", en: "October invoice", language: language)
            ui.waitForPage(containing: language == PartBApp.arabic ? "فاتورة" : "Invoice")
            tidy(ui)
            let share = ui.app.buttons["document.share"].firstMatch
            if !share.waitForExistence(timeout: 3) || !share.isHittable {
                let more = ui.app.buttons["document.more"].firstMatch
                if more.waitForExistence(timeout: 10) { more.tap() }
            }
            let item = ui.app.descendants(matching: .any)["document.share"].firstMatch
            if item.waitForExistence(timeout: 10) { item.tap() }
            // The sheet and its row of actions, drawn.
            let copy = ui.app.descendants(matching: .any).matching(NSPredicate(format: "label IN %@", ["Copy", "نسخ"])).firstMatch
            _ = copy.waitForExistence(timeout: 20)
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 10))
            shot("11-share", language)
            ui.app.terminate()
        }
    }

    func test12Settings() throws {
        for language in Self.languages {
            let app = try launchHome(language)
            let tile = app.descendants(matching: .any)["home.settings"].firstMatch
            let home = app.descendants(matching: .any)["library.home"].firstMatch
            for _ in 0..<10 where !(tile.exists && tile.isHittable) {
                home.swipeUp()
            }
            if tile.exists { tile.tap() }
            _ = app.descendants(matching: .any)["settings.form"].firstMatch.waitForExistence(timeout: 10)
            // The sheet settled, at its full height on the phone.
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 2))
            if !isPad {
                let grabber = app.descendants(matching: .any)["settings.form"].firstMatch
                grabber.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.02))
                    .press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.05)))
            }
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 3))
            shot("12-settings", language)
            app.terminate()
        }
    }
}
