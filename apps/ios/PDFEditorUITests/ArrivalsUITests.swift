import UIKit
import XCTest

/// Files shared to the app, as the person meets them: one is open when they
/// come in, with the quick options over it; several are at the top of Home,
/// marked new. `-warraqShare <folder>` leaves the files in the Inbox as the
/// share extension does. With WARRAQ_STORE_DIR set, each step is photographed.
@MainActor
final class ArrivalsUITests: XCTestCase {
    /// Where the app started last writes each time its screen did not answer.
    private var holdups: URL?

    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    private func launch(sharing files: [(fixture: String, name: String)], language: String, busy: String = "", without: [String] = []) throws -> XCUIApplication {
        let folder = FileManager.default.temporaryDirectory.appending(path: "shared-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        for file in files {
            let source = try XCTUnwrap(Bundle(for: ArrivalsUITests.self).url(forResource: file.fixture, withExtension: "pdf"))
            try FileManager.default.copyItem(at: source, to: folder.appending(path: "\(file.name).pdf"))
        }
        let holdups = folder.appending(path: "holdups.txt")
        self.holdups = holdups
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
            "-warraqBusy", busy,
        ] + without
        // In the log whether it passes or not: a time-out here is a busy app or a busy Mac.
        addTeardownBlock {
            let held = (try? String(contentsOf: holdups, encoding: .utf8)) ?? "none"
            print("HOLDUPS \(language), \(files.count) shared: \(held.replacingOccurrences(of: "\n", with: "; "))")
        }
        app.launch()
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    /// What the screen says, for a failure read in a log.
    private func onScreen(_ app: XCUIApplication) -> String {
        // Both ends of the list: an iPad's side bar alone filled the first 25,
        // and a failure there did not say what was open beside it.
        let said = app.staticTexts.allElementsBoundByIndex.map(\.label)
        let shown = said.count > 50 ? Array(said.prefix(25) + said.suffix(25)) : said
        return shown.joined(separator: " | ")
    }

    /// In the window and drawn there. Not `isHittable`: a sidebar row answers
    /// to its name with its picture, which never takes a tap itself.
    /// Waited for: a turn of a slow Mac's iPad takes longer than four seconds,
    /// and an element that leaves between two questions fails the test.
    private func inSight(_ element: XCUIElement, in app: XCUIApplication, timeout: TimeInterval = 40) -> Bool {
        wait(timeout) {
            guard let frame = try? element.snapshot().frame, frame.width > 0,
                  let window = try? app.windows.firstMatch.snapshot().frame else { return false }
            return window.contains(CGPoint(x: frame.midX, y: frame.midY))
        }
    }

    private func wait(_ timeout: TimeInterval = 40, _ condition: () -> Bool) -> Bool {
        let deadline = Date(timeIntervalSinceNow: timeout)
        repeat {
            if condition() { return true }
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.5))
        } while Date() < deadline
        return false
    }

    /// The document has the window's whole width.
    private func wholeScreen(_ page: XCUIElement, in app: XCUIApplication) -> Bool {
        wait {
            guard let frame = try? page.snapshot().frame, let window = try? app.windows.firstMatch.snapshot().frame else { return false }
            return frame.width > window.width * 0.9
        }
    }

    /// The window was never laid out again and again without an end. It asks
    /// fewer than 100 times while a file opens and asked thousands of times
    /// when its columns did not settle. Counted, not timed: a slow Mac is not
    /// a fault.
    private func assertSettled() throws {
        let held = try String(contentsOf: XCTUnwrap(holdups), encoding: .utf8).replacingOccurrences(of: "\n", with: "; ")
        let asked = held.matches(of: /laid out ([0-9]+) times/).compactMap { Int($0.1) }
        XCTAssertLessThan(asked.max() ?? 0, 250, "the window settles: \(held)")
    }

    /// Set where tests are asked for by name (`only` in ios-compile.yml).
    private var measuring: Bool { ProcessInfo.processInfo.environment["WARRAQ_MEASURE"] == "1" }

    private func written() -> String { holdups.flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? "" }

    /// The last fingers that reached the app, and its columns after a turn, as
    /// it wrote them down itself. Short: a run's log cuts a long line.
    private func fingers() -> String {
        guard let holdups, let lines = try? String(contentsOf: holdups, encoding: .utf8) else { return "nothing written" }
        return lines.split(separator: "\n").filter { $0.contains("finger") || $0.contains("quick option") || $0.contains("at rest") }.suffix(8).joined(separator: "; ")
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
            // As first seen and a moment later: Autofill came in late once, and
            // pushed the others along under the finger.
            XCTAssertTrue(app.buttons["quick.summarize"].waitForExistence(timeout: 10))
            let first = app.buttons["quick.summarize"].frame
            XCTAssertTrue(app.buttons["quick.autofill"].waitForExistence(timeout: 10))
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 1))
            XCTAssertEqual(app.buttons["quick.summarize"].frame.midX, first.midX, accuracy: 1, "the options stay where they came")
            for option in ["sign", "autofill", "summarize", "ask"] {
                XCTAssertTrue(app.buttons["quick.\(option)"].waitForExistence(timeout: 10), option)
                XCTAssertTrue(app.buttons["quick.\(option)"].isHittable, "\(option) is in sight, not past the edge")
            }
            XCTAssertEqual(element(app, "arrival.notice").exists, language == "ar", "the notification is offered once")
            shot("shared-one-\(language)")

            app.buttons["quick.summarize"].tap()
            let summarized = element(app, "ai.answer").waitForExistence(timeout: 60)
            if !summarized { shot("shared-no-summary-\(language)") }
            XCTAssertTrue(summarized, "the summary starts by itself: \(fingers()); \(onScreen(app))")
            shot("shared-summary-\(language)")
            app.buttons["sheet.done"].firstMatch.tap()

            let sign = app.buttons["quick.sign"]
            XCTAssertTrue(sign.waitForExistence(timeout: 10))
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 1))
            sign.tap()
            XCTAssertTrue(app.navigationBars.element(boundBy: 0).waitForExistence(timeout: 10))
            shot("shared-sign-\(language)")
            app.terminate()
            try assertSettled()
        }
    }

    /// Held upright, an iPad gives a document the whole screen: the shared
    /// one from the start, and one opened again from the Library. The columns
    /// used to be put right while they were being laid out, which left the
    /// document beside the Library (2026-12-31).
    func testADocumentTakesTheWholeScreenOnAnIPad() throws {
        try XCTSkipIf(UIDevice.current.userInterfaceIdiom != .pad, "an iPad's columns")
        XCUIDevice.shared.orientation = .portrait
        for language in ["ar", "en", "ar", "en"] {
            let app = try launch(sharing: [("acroform-pdflib-arabic-fields", "Leave request form")], language: language)
            let page = element(app, "document.page")
            XCTAssertTrue(page.waitForExistence(timeout: 120), "the shared file is on screen")
            XCTAssertGreaterThan(page.frame.width, app.windows.firstMatch.frame.width * 0.9, "the shared file has the whole screen")
            for _ in 1...2 {
                app.buttons["document.close"].firstMatch.tap()
                let again = element(app, "pickUp.Leave request form")
                XCTAssertTrue(again.waitForExistence(timeout: 30), "the Library comes back, the document to go back to beside it: \(fingers()) \(onScreen(app))")
                XCTAssertTrue(element(app, "library.home").exists)
                again.tap()
                XCTAssertTrue(page.waitForExistence(timeout: 60), "opened again")
                RunLoop.current.run(until: Date(timeIntervalSinceNow: 2))
                XCTAssertGreaterThan(page.frame.width, app.windows.firstMatch.frame.width * 0.9, "and it has the whole screen again")
            }
            app.terminate()
            try assertSettled()
        }
    }

    /// The iPad answers as a shared file opens: its window is laid out a few
    /// dozen times, and not thousands. Left alone at each start, because what
    /// a test asks runs on the app's own thread. Without `Main` in
    /// PDFEditorApp.swift four starts in seven went on without end.
    func testTheWindowSettlesAtEveryStartOnAnIPad() throws {
        try XCTSkipIf(UIDevice.current.userInterfaceIdiom != .pad, "an iPad's columns")
        XCUIDevice.shared.orientation = .portrait
        continueAfterFailure = true
        for _ in 1...8 {
            let app = try launch(sharing: [("acroform-pdflib-arabic-fields", "Leave request form")], language: "en")
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 10))
            app.terminate()
            try assertSettled()
        }
    }

    /// The same on a phone with room for the columns: a Pro Max on its side, and
    /// iPhone Duo unfolded. The repair was for iPads alone until 2027-01-02.
    func testTheWindowSettlesOnAPhoneWithColumns() throws {
        try XCTSkipIf(UIDevice.current.userInterfaceIdiom == .pad, "the iPad has its own")
        XCUIDevice.shared.orientation = .landscapeLeft
        addTeardownBlock { await MainActor.run { XCUIDevice.shared.orientation = .portrait } }
        continueAfterFailure = true
        for _ in 1...4 {
            let app = try launch(sharing: [("acroform-pdflib-arabic-fields", "Leave request form")], language: "en")
            XCTAssertTrue(element(app, "document.page").waitForExistence(timeout: 120))
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 6))
            app.terminate()
            try XCTSkipUnless(written().contains("columns are up"), "this phone has no room for columns")
            try assertSettled()
        }
    }

    /// Whether this iOS needs the repair in `Main`: starts with it and without
    /// it, each first as often as the other, and how often the window was laid
    /// out in each. Only the starts as they ship can fail: with it up to
    /// iOS 26, and without it from iOS 27 on.
    func testStartsWithAndWithoutTheLayoutRepair() throws {
        try XCTSkipUnless(measuring, "a measure, for when it is asked for by name")
        let pad = UIDevice.current.userInterfaceIdiom == .pad
        XCUIDevice.shared.orientation = pad ? .portrait : .landscapeLeft
        addTeardownBlock { await MainActor.run { XCUIDevice.shared.orientation = .portrait } }
        continueAfterFailure = true
        var ships = true
        if #available(iOS 27, *) { ships = false }
        for start in 1...6 {
            for repaired in start.isMultiple(of: 2) ? [false, true] : [true, false] {
                let began = Date()
                let app = try launch(sharing: [("acroform-pdflib-arabic-fields", "Leave request form")], language: "en",
                                     without: [repaired ? "-warraqLayoutRepair" : "-warraqNoLayoutRepair"])
                let came = element(app, "document.page").waitForExistence(timeout: 150)
                let seconds = Date().timeIntervalSince(began)
                RunLoop.current.run(until: Date(timeIntervalSinceNow: 6))
                app.terminate()
                let asked = written().matches(of: /laid out ([0-9]+) times/).compactMap { Int($0.1) }.max() ?? 0
                print("HOLDUPS repair \(repaired ? "on" : "off"), start \(start), iOS \(UIDevice.current.systemVersion): "
                    + "laid out \(asked) times at most, file \(came ? "up" : "never up") after \(String(format: "%.1f", seconds)) s, "
                    + (written().contains("columns are up") ? "columns" : "no columns"))
                if repaired == ships { try assertSettled() }
            }
        }
    }

    /// Started on its side, with the Library beside the document; turned
    /// upright the document has the whole screen, turned back all is there.
    func testTurningAnIPadStartedOnItsSide() throws {
        try XCTSkipIf(UIDevice.current.userInterfaceIdiom != .pad, "an iPad's columns")
        XCUIDevice.shared.orientation = .landscapeLeft
        addTeardownBlock { await MainActor.run { XCUIDevice.shared.orientation = .portrait } }
        let app = try launch(sharing: [("acroform-pdflib-arabic-fields", "Leave request form")], language: "en")
        let page = element(app, "document.page")
        XCTAssertTrue(page.waitForExistence(timeout: 120))
        let sidebar = element(app, "sidebar.home")
        XCTAssertTrue(sidebar.waitForExistence(timeout: 20))
        shot("columns-started-on-its-side")
        XCTAssertTrue(inSight(sidebar, in: app), "on its side the sidebar is in sight: \(sidebar.frame)")
        XCUIDevice.shared.orientation = .portrait
        XCTAssertTrue(wholeScreen(page, in: app), "upright the document has the whole screen: \(page.frame)")
        XCUIDevice.shared.orientation = .landscapeLeft
        let back = inSight(sidebar, in: app)
        shot("columns-back-on-its-side")
        XCTAssertTrue(back, "and the sidebar comes back with the room for it: \(fingers()) \(onScreen(app))")
        XCTAssertTrue(page.exists, "beside the document")
        app.terminate()
        try assertSettled()
    }

    /// The Library's columns after the document is put away, the sidebar
    /// opened, and the iPad turned and turned back.
    func testTheLibraryComesBackAfterADocumentOnAnIPad() throws {
        try XCTSkipIf(UIDevice.current.userInterfaceIdiom != .pad, "an iPad's columns")
        XCUIDevice.shared.orientation = .portrait
        addTeardownBlock { await MainActor.run { XCUIDevice.shared.orientation = .portrait } }
        let app = try launch(sharing: [("acroform-pdflib-arabic-fields", "Leave request form")], language: "en")
        XCTAssertTrue(element(app, "document.page").waitForExistence(timeout: 120))
        app.buttons["document.close"].firstMatch.tap()
        let home = element(app, "library.home")
        XCTAssertTrue(home.waitForExistence(timeout: 20))
        XCTAssertTrue(home.isHittable, "Home is in sight")
        shot("columns-library")
        app.navigationBars.buttons.matching(NSPredicate(format: "identifier CONTAINS[c] 'sidebar' OR label CONTAINS[c] 'sidebar'")).firstMatch.tap()
        // Home's own list has rows for the other sections, with their names.
        let sidebar = element(app, "sidebar.home")
        XCTAssertTrue(sidebar.waitForExistence(timeout: 20), "the sidebar opens")
        shot("columns-sidebar")
        XCTAssertTrue(inSight(sidebar, in: app), "over the Library: \(sidebar.frame)")
        sidebar.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCUIDevice.shared.orientation = .landscapeLeft
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 4))
        shot("columns-landscape")
        XCTAssertTrue(inSight(sidebar, in: app), "on its side the sidebar stays in sight: \(sidebar.frame)")
        XCUIDevice.shared.orientation = .portrait
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 4))
        shot("columns-upright-again")
        app.terminate()
        try assertSettled()
    }

    /// One press counts, however busy the app is as the finger comes down: a
    /// quick option in the strip, and Close in the bar. Each pressed once and
    /// never again, so that a press that did nothing is seen.
    func testAPressCountsWhileTheAppIsBusy() throws {
        continueAfterFailure = true
        for busy in ["after", "throughout"] {
            let app = try launch(sharing: [("acroform-pdflib-arabic-fields", "Leave request form")], language: "en", busy: busy)
            XCTAssertTrue(element(app, "document.page").waitForExistence(timeout: 120))
            let ask = app.buttons["quick.ask"].firstMatch
            XCTAssertTrue(ask.waitForExistence(timeout: 30))
            var missed = [String]()
            for time in 1...8 {
                ask.tap()
                let done = app.buttons["sheet.done"].firstMatch
                guard done.waitForExistence(timeout: 15) else {
                    missed.append("Ask AI \(time), \(fingers())")
                    continue
                }
                // Let the sheet come to rest: this is not the press measured.
                RunLoop.current.run(until: Date(timeIntervalSinceNow: 1.5))
                done.tap()
                if !done.waitForNonExistence(timeout: 15) {
                    missed.append("Done \(time), \(fingers())")
                    done.tap()
                    _ = done.waitForNonExistence(timeout: 15)
                }
                RunLoop.current.run(until: Date(timeIntervalSinceNow: 1.5))
            }
            if UIDevice.current.userInterfaceIdiom == .pad {
                let close = app.buttons["document.close"].firstMatch
                let again = element(app, "pickUp.Leave request form")
                for time in 1...8 {
                    close.tap()
                    guard again.waitForExistence(timeout: 15) else {
                        missed.append("Close \(time), \(fingers())")
                        continue
                    }
                    RunLoop.current.run(until: Date(timeIntervalSinceNow: 1.5))
                    again.tap()
                    if !close.waitForExistence(timeout: 15) {
                        missed.append("the document to go back to \(time), \(fingers())")
                        again.tap()
                        XCTAssertTrue(close.waitForExistence(timeout: 30))
                    }
                    RunLoop.current.run(until: Date(timeIntervalSinceNow: 1.5))
                }
            }
            for miss in missed { print("HOLDUPS missed, busy \(busy): \(miss)") }
            print("HOLDUPS busy \(busy): \(missed.count) missed")
            XCTAssertEqual(missed.count, 0, "busy \(busy): \(missed.first ?? "")")
            app.terminate()
        }
    }

    /// The first press after the app starts. Twice the first tap on Summarize
    /// did nothing (iPhone, 2027-01-01), while 80 later presses on a busy app
    /// all counted, and then the first ones after 40 starts on an iPhone and 80
    /// on an iPad (runs 53134793686 and 53290790166). Both times the simulator
    /// had only just started: the workflow waits for a calm Mac now, and a
    /// press that is lost says whether it ever came. Each start is pressed once, half of them as soon as the
    /// strip is there.
    func testTheFirstPressAfterAStartCounts() throws {
        continueAfterFailure = true
        var missed = [String]()
        let starts = measuring ? 40 : 4
        for start in 1...starts {
            let app = try launch(sharing: [("acroform-pdflib-arabic-fields", "Leave request form")], language: "en")
            XCTAssertTrue(element(app, "document.page").waitForExistence(timeout: 120))
            let summarize = app.buttons["quick.summarize"]
            XCTAssertTrue(summarize.waitForExistence(timeout: 30))
            if start.isMultiple(of: 2) {
                RunLoop.current.run(until: Date(timeIntervalSinceNow: 2.5))
                XCTAssertTrue(app.buttons["quick.autofill"].isHittable && summarize.isHittable)
            }
            summarize.tap()
            if !app.buttons["sheet.done"].firstMatch.waitForExistence(timeout: 20) {
                let first = fingers()
                let said = onScreen(app)
                summarize.tap()
                let second = app.buttons["sheet.done"].firstMatch.waitForExistence(timeout: 20)
                missed.append("start \(start)")
                print("HOLDUPS missed first press, start \(start): \(first)")
                print("HOLDUPS missed first press, start \(start): on screen \(said); pressed again: \(second ? "came" : "nothing")")
            }
            app.terminate()
        }
        print("HOLDUPS first press: \(missed.count) of \(starts) missed")
        XCTAssertEqual(missed, [])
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
            try assertSettled()
        }
    }
}
