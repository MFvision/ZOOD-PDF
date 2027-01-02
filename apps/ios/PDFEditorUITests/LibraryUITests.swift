import XCTest

/// The Library through the interface, on the simulator: a small corpus is
/// imported into My documents and indexed (the scan through Vision), an
/// Arabic word is searched without its tashkeel, a hit opens the document
/// at its page; tags and rules; the widgets' data is written. Screenshots
/// of the search and the tags go to docs/design/ios/ when
/// WARRAQ_SCREENSHOT_DIR says where.
@MainActor
final class LibraryUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    /// The UI test bundle's folder holds the corpus PDFs; the app copies
    /// its PDFs into Documents on launch (`-warraqImport`).
    private var corpus: String {
        get throws {
            try XCTUnwrap(Bundle(for: LibraryUITests.self).resourceURL).path
        }
    }

    private func launch(language: String = "ar", appearance: String = "light", importCorpus: Bool = true, extra: [String] = []) throws -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = [
            "-AppleLanguages", "(\(language))",
            "-AppleLocale", language == "ar" ? "ar_SA" : "en_US",
            "-language", language,
            "-appearance", appearance,
            "-warraqFresh", "1",
        ] + extra
        if importCorpus {
            app.launchArguments += ["-warraqImport", try corpus]
        }
        // The app writes down the fingers that reach it: whether a switch that
        // did not turn was never pressed or did not answer.
        let notes = FileManager.default.temporaryDirectory.appending(path: "holdups-\(UUID().uuidString).txt")
        holdups = notes
        app.launchArguments += ["-warraqHoldups", notes.path]
        app.launch()
        return app
    }

    private var holdups: URL?

    /// The last fingers that reached the app.
    private func fingers() -> String {
        guard let holdups, let lines = try? String(contentsOf: holdups, encoding: .utf8) else { return "nothing written" }
        return lines.split(separator: "\n").filter { $0.contains("finger") }.suffix(6).joined(separator: "; ")
    }

    /// Waits until the index holds `count` documents (the status line's
    /// accessibility value is the plain number).
    private func waitForIndex(in app: XCUIApplication, count: Int, timeout: TimeInterval = 420) {
        // While a run reads, the line shows its progress and Stop; the count
        // appears once it is done. The Mac is shared, so the wait is long.
        XCTAssertTrue(app.descendants(matching: .any)["library.indexStatus"].waitForExistence(timeout: 120), "the index status line is there")
        let status = app.staticTexts["library.indexedCount"]
        let indexed = NSPredicate(format: "value.integerValue >= %d", count)
        // Looked at every half minute, and written down when it has moved: seven minutes went by on an
        // iPad with fewer than five files read, and the failure did not tell a
        // slow reading from one that stood still (run 53095007260, 2027-01-01).
        var (said, last): ([String], String?) = ([], nil)
        let started = Date()
        while Date().timeIntervalSince(started) < timeout {
            let done = XCTNSPredicateExpectation(predicate: indexed, object: status)
            if XCTWaiter().wait(for: [done], timeout: 30) == .completed { return }
            let line = app.descendants(matching: .any)["library.indexStatus"].staticTexts.allElementsBoundByIndex.map(\.label).joined(separator: ", ")
            if line != last { said.append("\(Int(Date().timeIntervalSince(started))) s: \(line)") }
            last = line
        }
        XCTFail("\(count) files are not read after \(Int(timeout)) s. \(said.joined(separator: " | "))")
    }

    private func search(_ query: String, in app: XCUIApplication) {
        let field = app.searchFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 20), "the search field is above the documents")
        field.tap()
        field.typeText(query)
        XCTAssertTrue(app.staticTexts["search.total"].waitForExistence(timeout: 30), "results appear")
    }

    func testIndexesTheCorpusSearchesArabicWithoutTashkeelAndOpensAHitAtItsPage() throws {
        let app = try launch()
        waitForIndex(in: app, count: 5)

        // The invoice's word, without tashkeel and with a haa for the taa marbuta.
        search("فاتوره", in: app)
        let firstHit = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'search.hit.'")).firstMatch
        XCTAssertTrue(firstHit.waitForExistence(timeout: 30), "a line matched")
        XCTAssertTrue(app.descendants(matching: .any)["search.document.coretext-sfarabic-mixed-invoice"].exists
            || app.descendants(matching: .any)["search.document.chrome-cairo-mixed-invoice"].exists, "an invoice answered")

        // A hit past the first page proves "at its page"; the first page otherwise.
        let hits = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'search.hit.'"))
        var chosen = firstHit
        var page = 1
        for i in 0..<min(hits.count, 30) {
            let hit = hits.element(boundBy: i)
            if let n = Int(hit.identifier.replacingOccurrences(of: "search.hit.", with: "")), n > 1 {
                chosen = hit
                page = n
                break
            }
        }
        chosen.tap()
        let pageView = app.otherElements["document.page"]
        XCTAssertTrue(pageView.waitForExistence(timeout: 30), "the document opened")
        let status = app.staticTexts["document.status"]
        XCTAssertTrue(status.waitForExistence(timeout: 20))
        // The toolbar's status and the page view's label both name the page.
        let shown = NSPredicate(format: "label CONTAINS %@ OR label CONTAINS %@", "\(page)", Self.arabicDigits("\(page)"))
        let named = app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'document.status' OR identifier == 'document.page'")).matching(shown).firstMatch
        XCTAssertTrue(named.waitForExistence(timeout: 20), "opened at page \(page): status '\(status.label)', page '\(pageView.label)'")

    }

    func testAScanIsFoundThroughTextRecognitionAndScansOnlyFiltersToIt() throws {
        let app = try launch(language: "en")
        waitForIndex(in: app, count: 5)
        // The last line of the scan, which Vision reads. (It asked for "the",
        // a word the page does not hold, and was skipped every time.)
        search("business", in: app)
        showScansOnly(in: app)
        // The results narrow after a moment; then every document heading is the scan.
        let headings = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'search.document.'"))
        let onlyTheScan = NSPredicate { _, _ in
            let ids = (0..<headings.count).map { headings.element(boundBy: $0).identifier }
            return !ids.isEmpty && ids.allSatisfy { $0 == "search.document.scan-arial-200dpi-bilevel" }
        }
        let anyHit = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'search.hit.'")).firstMatch
        XCTAssertTrue(anyHit.waitForExistence(timeout: 30), "the scan is found by a word on it: \(app.staticTexts["search.total"].label)")
        expectation(for: onlyTheScan, evaluatedWith: nil)
        waitForExpectations(timeout: 30)
    }

    private func showScansOnly(in app: XCUIApplication) {
        app.buttons["search.filters"].tap()
        let scansOnly = app.switches["filters.scannedOnly"]
        XCTAssertTrue(scansOnly.waitForExistence(timeout: 10))
        // The row's own switch, once, and then what it says a moment later:
        // read at once it still said "off", and a second tap undid the first.
        let control = scansOnly.switches.firstMatch
        if control.exists { control.tap() } else { scansOnly.tap() }
        let on = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == '1'"), object: scansOnly)
        XCTAssertEqual(XCTWaiter().wait(for: [on], timeout: 10), .completed, "Scans only is on: \(scansOnly.value ?? "nothing"), the row at \(scansOnly.frame), its switch at \(control.exists ? control.frame : .zero), \(fingers())")
        app.buttons["sheet.done"].tap()
    }

    /// Asked while the files are still being read: the list fills in by
    /// itself once they are. It stayed as it was first answered.
    func testWhatIsReadAfterTheSearchJoinsTheResults() throws {
        let app = try launch(language: "en")
        search("business", in: app)
        // Scans only, so that the row is not under the fold.
        showScansOnly(in: app)
        let scan = app.descendants(matching: .any)["search.document.scan-arial-200dpi-bilevel"]
        print("LIBRARY search while reading: the scan listed at once \(scan.exists), \(app.staticTexts["search.total"].label)")
        XCTAssertTrue(scan.waitForExistence(timeout: 420), "the scan joins the results once it is read: \(app.staticTexts["search.total"].label)")
    }

    func testTagsAndRulesThroughTheInterface() throws {
        let app = try launch(language: "ar")
        waitForIndex(in: app, count: 5)
        openTags(in: app)
        app.buttons["tags.rules"].tap()
        app.buttons["rules.add"].tap()
        let tag = app.textFields["rule.tag"]
        XCTAssertTrue(tag.waitForExistence(timeout: 10))
        tag.tap()
        tag.typeText("فواتير")
        let words = app.textFields["rule.words"]
        words.tap()
        words.typeText("فاتورة")
        app.buttons["rule.save"].tap()
        XCTAssertTrue(app.buttons["rules.rule.فواتير"].waitForExistence(timeout: 10), "the rule is listed")
        app.buttons["sheet.done"].firstMatch.tap()
        // The rule tagged the invoices: the tag heads a section.
        let heading = app.staticTexts.matching(NSPredicate(format: "identifier == 'tags.tag.فواتير'")).firstMatch
        XCTAssertTrue(heading.waitForExistence(timeout: 20) || app.otherElements["tags.tag.فواتير"].waitForExistence(timeout: 5), "the tag appears with its documents")
    }

    /// The home screen: every action card is there, and starring a document
    /// from its ⋯ menu puts it in the Starred row and section.
    func testHomeCardsAndStarring() throws {
        let app = try launch(language: "en")
        waitForIndex(in: app, count: 5)
        for id in ["home.open", "home.scan", "home.create", "home.combine", "home.search", "home.settings"] {
            // The cards are a lazy grid: the later ones are made as the
            // home is scrolled to them.
            XCTAssertTrue(app.homeCard(id, timeout: 10).exists, "\(id) is on the home screen")
        }
        XCTAssertFalse(app.descendants(matching: .any)["home.row.starred"].exists, "nothing starred yet")
        // The rows are below the cards; a lazy row is built when scrolled to.
        // The card's context menu (a long press) carries the same items as
        // its ⋯ menu.
        let card = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'document.'")).firstMatch
        for _ in 0..<4 where !card.exists {
            app.swipeUp()
        }
        XCTAssertTrue(card.waitForExistence(timeout: 10), "a document's card is in the My documents row")
        let name = String(card.identifier.dropFirst("document.".count))
        card.press(forDuration: 1.5)
        let star = app.buttons["home.star.\(name)"].firstMatch
        let starByLabel = app.buttons["Star"].firstMatch
        if star.waitForExistence(timeout: 5) { star.tap() } else { XCTAssertTrue(starByLabel.waitForExistence(timeout: 5), "the Star item is in the menu"); starByLabel.tap() }
        XCTAssertTrue(app.descendants(matching: .any)["home.row.starred"].waitForExistence(timeout: 10), "the Starred row appeared")
        openSection("starred", in: app)
        XCTAssertTrue(app.descendants(matching: .any)["library.grid"].waitForExistence(timeout: 20), "the Starred section opened")
        let listed = app.descendants(matching: .any)["starred.\(name)"]
        XCTAssertTrue(listed.waitForExistence(timeout: 20), "the Starred section lists \(name)")
        // Back home (the sidebar on iPad, the back button on iPhone); the
        // Search card opens the search field.
        if app.buttons["sidebar.home"].exists {
            app.buttons["sidebar.home"].tap()
        } else if app.cells["sidebar.home"].exists {
            app.cells["sidebar.home"].tap()
        } else {
            app.navigationBars.buttons.firstMatch.tap()
        }
        // The home was left scrolled at its rows: back to the cards.
        let searchCard = app.buttons["home.search"]
        for _ in 0..<5 where !searchCard.exists {
            app.swipeDown()
        }
        XCTAssertTrue(searchCard.waitForExistence(timeout: 10), "the Search card is on the home")
        searchCard.tap()
        XCTAssertTrue(app.searchFields.firstMatch.waitForExistence(timeout: 10))
    }

    private func openTags(in app: XCUIApplication) {
        openSection("tags", in: app)
        XCTAssertTrue(app.descendants(matching: .any)["library.tags"].waitForExistence(timeout: 10), "the Tags screen is shown")
    }

    /// Opens a section from the sidebar (iPad) or its row (iPhone, below
    /// the home's rows).
    private func openSection(_ name: String, in app: XCUIApplication) {
        let any = app.descendants(matching: .any)["sidebar.\(name)"].firstMatch
        for _ in 0..<6 where !any.exists {
            app.swipeUp()
        }
        let sidebar = app.buttons["sidebar.\(name)"]
        let cell = app.cells["sidebar.\(name)"]
        if sidebar.waitForExistence(timeout: 5) {
            sidebar.tap()
        } else if cell.waitForExistence(timeout: 5) {
            cell.tap()
        } else {
            XCTAssertTrue(any.waitForExistence(timeout: 10), "the \(name) section is listed")
            any.tap()
        }
    }

    func testScreenshots() throws {
        guard let directory = ProcessInfo.processInfo.environment["WARRAQ_SCREENSHOT_DIR"], !directory.isEmpty else {
            throw XCTSkip("WARRAQ_SCREENSHOT_DIR is not set; scripts/ios/build.sh sets it")
        }
        let device = ProcessInfo.processInfo.environment["WARRAQ_DEVICE_SLUG"]
            ?? (UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone")
        for combo in [("ar", "light"), ("en", "dark")] {
            let suffix = "\(combo.0)-\(combo.1)-\(device)"
            var app = try launch(language: combo.0, appearance: combo.1)
            waitForIndex(in: app, count: 5)
            try Screenshots.save(app, as: "home-\(suffix)", in: directory)
            openTags(in: app)
            try Screenshots.save(app, as: "library-tags-\(suffix)", in: directory)
            // A fresh launch for the search, so nothing of the Tags screen is left.
            app = try launch(language: combo.0, appearance: combo.1)
            waitForIndex(in: app, count: 5)
            // "Warraq" is in the invoice's text; "invoice" is only in its name.
            search(combo.0 == "ar" ? "فاتوره" : "Warraq", in: app)
            _ = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'search.hit.'")).firstMatch.waitForExistence(timeout: 30)
            try Screenshots.save(app, as: "library-search-\(suffix)", in: directory)
            app.buttons["search.filters"].tap()
            _ = app.switches["filters.scannedOnly"].waitForExistence(timeout: 10)
            try Screenshots.save(app, as: "library-filters-\(suffix)", in: directory)
            app.buttons["sheet.done"].tap()
        }
    }

    static func arabicDigits(_ digits: String) -> String {
        String(digits.map { ch -> Character in
            guard let value = ch.wholeNumberValue else { return ch }
            return Character(UnicodeScalar(0x0660 + value)!)
        })
    }
}

/// Reads the shared container the way the widgets do, from the test.
enum AppGroupProbe {
    static var container: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group.app.warraq")
    }

    static func searches() -> [String] {
        guard let container, let data = try? Data(contentsOf: container.appending(path: "searches.json")),
              let list = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else { return [] }
        return list.compactMap { $0["query"] as? String }
    }
}

/// Screenshots at half size as JPEG, the same way LaunchTests keeps them.
enum Screenshots {
    @MainActor
    static func save(_ app: XCUIApplication, as name: String, in directory: String) throws {
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.6))
        let image = XCUIScreen.main.screenshot().image
        let size = CGSize(width: image.size.width / 2, height: image.size.height / 2)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let small = UIGraphicsImageRenderer(size: size, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }
        let data = try XCTUnwrap(small.jpegData(compressionQuality: 0.82))
        let folder = URL(filePath: directory, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try data.write(to: folder.appending(path: "\(name).jpg"), options: .atomic)
    }
}
