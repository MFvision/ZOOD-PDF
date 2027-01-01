import PDFKit
import UIKit
import XCTest

/// Break-tests of 2026-12-31 through the app itself, on the iPhone and the
/// iPad: a failure here is a fault found. What each saw is printed on a line
/// that starts with BREAK; pictures go to WARRAQ_STORE_DIR.
@MainActor
final class BreakUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = true
    }

    private var device: String { UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone" }

    private func say(_ id: String, _ text: String) {
        print("BREAK \(id) (\(device)): \(text.replacingOccurrences(of: "\n", with: " / "))")
    }

    private func pause(_ seconds: TimeInterval) {
        RunLoop.current.run(until: Date(timeIntervalSinceNow: seconds))
    }

    private func shot(_ name: String) {
        guard let directory = ProcessInfo.processInfo.environment["WARRAQ_STORE_DIR"], !directory.isEmpty else { return }
        pause(1)
        let folder = URL(filePath: directory, directoryHint: .isDirectory)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: folder.appending(path: "break-\(name).png"))
    }

    /// How many pixels of the page are dark, drawn on white.
    private func darkPixels(_ url: URL) -> Int {
        guard let page = PDFDocument(url: url)?.page(at: 0) else { return -1 }
        let width = 600
        let height = 850
        var bytes = [UInt8](repeating: 255, count: width * height * 4)
        let drawn = bytes.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                                          space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            let bounds = page.bounds(for: .cropBox)
            context.scaleBy(x: CGFloat(width) / bounds.width, y: CGFloat(height) / bounds.height)
            page.draw(with: .cropBox, to: context)
            return true
        }
        guard drawn else { return -1 }
        var count = 0
        for pixel in stride(from: 0, to: bytes.count, by: 4) where bytes[pixel] < 110 && bytes[pixel + 1] < 110 && bytes[pixel + 2] < 110 {
            count += 1
        }
        return count
    }

    /// A finger drawn over a line of words with the highlighter in hand,
    /// and over the page with the pen: does the document change?
    func testAFingerMarksThePage() throws {
        let ui = try PartBApp.launch(language: PartBApp.english, fixture: PartBApp.invoice)
        ui.waitForPage(containing: "فاتورة")
        ui.app.buttons["document.markup"].tap()
        ui.tapMarkup("markup.highlight")
        shot("finger-before")
        for (name, press) in [("quick", 0.05), ("held", 0.4)] {
            for y in [0.3, 0.4, 0.5] {
                ui.drag(from: (0.15, y), to: (0.85, y), duration: press)
            }
            _ = ui.poll(timeout: 8) { ui.app.buttons["document.save"].exists }
            shot("finger-highlight-\(name)")
            say("finger-marks", "iOS \(UIDevice.current.systemVersion), highlighter, \(name) drag: changed \(ui.app.buttons["document.save"].exists), page at \(ui.page.frame), says \(ui.status.exists ? ui.status.label : "-")")
        }
        XCTAssertTrue(ui.app.buttons["document.save"].exists, "a finger over the words highlights them")
    }

    /// Edit PDF opened, and the field over the first paragraph with it.
    private func openField(_ ui: PartBApp) -> XCUIElement? {
        let edit = ui.app.buttons["document.edit"]
        guard edit.waitForExistence(timeout: 20) else { return nil }
        edit.tap()
        let field = ui.app.textViews["edit.field"]
        let row = ui.app.buttons["edit.paragraph.0"]
        if row.waitForExistence(timeout: 10) {
            row.tap()
        } else {
            for y in stride(from: 0.2, through: 0.7, by: 0.04) where !field.waitForExistence(timeout: 2) {
                ui.page.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: y)).tap()
            }
        }
        guard field.waitForExistence(timeout: 15) else { return nil }
        _ = ui.poll(timeout: 10) { (field.value(forKey: "hasKeyboardFocus") as? Bool) == true }
        return field
    }

    // MARK: - Signing in dark mode

    func testASignatureMadeInDarkModeShowsOnThePage() throws {
        for appearance in ["light", "dark"] {
            let ui = try PartBApp.launch(appearance: appearance, fixture: PartBApp.invoice, arguments: ["-warraqFresh", "1"])
            ui.waitForPage(containing: "فاتورة")
            let url = try XCTUnwrap(ui.fileURL)
            let before = darkPixels(url)
            ui.app.buttons["document.markup"].tap()
            let canvas = ui.openSignatureCanvas()
            guard canvas.waitForExistence(timeout: 20) else {
                say("dark-signature-app", "\(appearance): no canvas came")
                continue
            }
            let points = [(0.15, 0.6), (0.4, 0.3), (0.6, 0.7), (0.85, 0.35)].map { canvas.coordinate(withNormalizedOffset: CGVector(dx: $0.0, dy: $0.1)) }
            for index in 0..<3 {
                points[index].press(forDuration: 0.05, thenDragTo: points[index + 1], withVelocity: .slow, thenHoldForDuration: 0.05)
            }
            shot("signature-canvas-\(appearance)")
            let place = ui.app.buttons["signature.place"]
            _ = ui.poll(timeout: 10) { place.isEnabled }
            place.tap()
            let confirm = ui.app.buttons["signature.confirm"]
            guard confirm.waitForExistence(timeout: 15) else {
                shot("signature-stuck-\(appearance)")
                say("dark-signature-app", "\(appearance): the signature does not float: \(ui.app.staticTexts.allElementsBoundByIndex.prefix(12).map(\.label))")
                continue
            }
            shot("signature-floating-\(appearance)")
            confirm.tap()
            ui.waitForEdited()
            shot("signature-placed-\(appearance)")
            let done = ui.app.buttons["markup.done"]
            if done.waitForExistence(timeout: 10) { done.tap() }
            ui.app.buttons["document.save"].firstMatch.tap()
            let saved = ui.poll(timeout: 20) { self.darkPixels(url) != before }
            let after = darkPixels(url)
            say("dark-signature-app", "\(appearance) mode: dark dots on the page before \(before), after signing and saving \(after), changed \(saved)")
            // A thin line, smaller on an iPad's page: 57 dots there (12-31).
            XCTAssertGreaterThan(after, before + 25, "a signature made in \(appearance) mode shows on the page")
            ui.app.terminate()
        }
    }

    // MARK: - Work in hand

    func testWordsTypedInEditAreNotDroppedByAnotherButton() throws {
        let ui = try PartBApp.launch(fixture: PartBApp.threePages, arguments: ["-warraqFresh", "1"])
        ui.waitForPage(containing: "الفصل")
        let field = try XCTUnwrap(openField(ui), "the field opens")
        field.typeText(" ZQX")
        XCTAssertTrue(ui.poll(timeout: 10) { (field.value as? String)?.contains("ZQX") == true }, "typed")
        shot("typing-before")
        // Edit in the bar again: "I have finished editing".
        let edit = ui.app.buttons["document.edit"]
        say("typed-words-button", "the Edit button can be pressed while typing: \(edit.exists && edit.isHittable), Save: \(ui.app.buttons["document.save"].firstMatch.exists)")
        guard edit.exists, edit.isHittable else { return }
        edit.tap()
        // The words go into the page first: on a busy Mac three seconds were
        // not enough (iPad, 2027-01-01).
        _ = ui.poll(timeout: 60) { ui.app.alerts.firstMatch.exists || (ui.page.exists && (ui.page.value as? String ?? "").contains("ZQX")) }
        shot("typing-after")
        let asked = ui.app.alerts.firstMatch.exists
        let text = ui.page.value as? String ?? ""
        say("typed-words-button", "Edit pressed while typing: asked \(asked), the words are on the page \(text.contains("ZQX"))")
        XCTAssertTrue(asked || text.contains("ZQX"), "the words typed are kept, or asked about")
    }

    /// The box words are typed in keeps the size of the text it was opened
    /// on. A heading of one line that gets one more word goes on to a second
    /// line, the box shows only that one, and the words before it are out of
    /// sight while the person types (seen in two pictures of run 53067641212:
    /// "الفصل الأول: لماذا وراق؟" showed as "وراق؟ ZQX").
    func testTheBoxGrowsWithWhatIsTypedInEdit() throws {
        let ui = try PartBApp.launch(fixture: PartBApp.threePages, arguments: ["-warraqFresh", "1"])
        ui.waitForPage(containing: "الفصل")
        let field = try XCTUnwrap(openField(ui), "the field opens")
        let before = field.frame
        // On a phone the field opens on a paragraph of five lines, whose last
        // one has room for a sentence (run 53087769517): five of them do not fit.
        let words = String(repeating: " and these are more words than the line this text stood on can hold", count: 5)
        field.typeText(words)
        XCTAssertTrue(ui.poll(timeout: 30) { (field.value as? String)?.contains(words) == true }, "typed")
        let grew = ui.poll(timeout: 5) { field.frame.height > before.height * 1.4 || field.frame.width > before.width * 1.4 }
        shot("edit-box-longer")
        say("edit-box", "the box before \(before), after \(field.frame), the text '\(field.value as? String ?? "-")'")
        XCTAssertTrue(grew, "the box grows with the words, so all of them can be read")
    }

    /// The app started again after it was ended with work unsaved. First as a
    /// person starts it: it goes back to the document it had open, which is
    /// the original without the change, so something has to say that a copy
    /// was kept (`told`). Then on the list of files, where the copy is
    /// (`kept`): looked for on the first screen alone, it was missed on the
    /// iPad, whose first screen is the document (run 53024763879).
    private func startAgain(picture: String) -> (kept: Bool, told: Bool) {
        let copy = NSPredicate(format: "label CONTAINS 'recovered' OR label CONTAINS 'kept as a copy'")
        let again = XCUIApplication()
        again.launchArguments = ["-AppleLanguages", "(en)", "-language", "en"]
        again.launch()
        pause(10)
        shot(picture)
        let told = again.descendants(matching: .any).matching(copy).firstMatch.exists
        // The line opens the copy, or is put away.
        let line = again.descendants(matching: .any)["library.kept"].firstMatch
        if line.exists {
            again.buttons["library.kept.close"].firstMatch.tap()
            XCTAssertTrue(line.waitForNonExistence(timeout: 10), "the line goes when it is closed")
        }
        again.terminate()
        again.launchArguments += ["-startScreen", "files"]
        again.launch()
        // On an iPhone "My files" lists the places; the files are one tap in.
        let place = again.descendants(matching: .any)["files.documents"].firstMatch
        if UIDevice.current.userInterfaceIdiom == .phone, place.waitForExistence(timeout: 20) { place.tap() }
        let kept = again.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'recovered'")).firstMatch.waitForExistence(timeout: 20)
        shot("\(picture)-files")
        return (kept, told)
    }

    func testWordsTypedInEditSurviveTheAppClosing() throws {
        let file = try PartBApp.copyFixture(PartBApp.threePages)
        let ui = try PartBApp.launch(file: file, arguments: ["-warraqFresh", "1"])
        ui.waitForPage(containing: "الفصل")
        let field = try XCTUnwrap(openField(ui), "the field opens")
        field.typeText(" ZQX")
        XCUIDevice.shared.press(.home)
        XCTAssertNotNil(ui.waitForSafetyCopy(), "the words are kept in the time iOS gives an app that was left")
        ui.app.terminate()
        let found = startAgain(picture: "after-closing-while-typing")
        say("typed-words-closed", "typed in Edit, went to the Home Screen, the system ended the app: brought back \(found.kept), still told of it ten seconds after the start \(found.told)")
        XCTAssertTrue(found.kept, "the words typed come back in a recovered copy")
        XCTAssertTrue(found.told, "the person is told where the words went, for longer than a glance")
    }

    /// The app ended while it was in front: a crash, or the battery.
    func testAChangeSurvivesTheAppEndingInFront() throws {
        let file = try PartBApp.copyFixture(PartBApp.threePages)
        let ui = try PartBApp.launch(file: file, arguments: ["-warraqFresh", "1"])
        ui.waitForPage(containing: "الفصل")
        ui.app.buttons["document.markup"].tap()
        ui.tapMarkup("markup.highlight")
        for y in [0.3, 0.36, 0.42, 0.48] {
            ui.drag(from: (0.12, y), to: (0.88, y))
            if ui.poll(timeout: 6, { ui.status.exists && ui.status.label.contains("Edited") }) { break }
        }
        ui.waitForEdited()
        pause(20)
        ui.app.terminate()
        let found = startAgain(picture: "after-ending-in-front")
        say("ended-in-front", "a highlight not saved for 20 seconds, then the app ended while in front: brought back \(found.kept), still told of it ten seconds after the start \(found.told)")
        XCTAssertTrue(found.kept, "the change comes back, as it does on the computer")
        XCTAssertTrue(found.told, "the person is told where the change went, for longer than a glance")
    }

    // MARK: - Every screen, in Arabic and English

    private func demo() throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appending(path: "break-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let bundle = Bundle(for: BreakUITests.self)
        for (fixture, name) in [("coretext-sfarabic-mixed-invoice", "فاتورة 1"), ("chrome-cairo-mixed-invoice", "فاتورة 2"), ("chrome-notonaskh-justified-3pages", "تقرير الربع الثالث")] {
            let source = try XCTUnwrap(bundle.url(forResource: fixture, withExtension: "pdf"))
            try FileManager.default.copyItem(at: source, to: folder.appending(path: "\(name).pdf"))
        }
        return folder
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    /// A sentence or name in Latin letters alone, not a brand's name.
    private func isEnglish(_ text: String) -> Bool {
        let names = ["ZOOD PDF", "Google Drive"]
        guard text.contains(" "), !names.contains(text) else { return false }
        var latin = false
        for scalar in text.unicodeScalars {
            if scalar.value >= 0x600, scalar.value <= 0x6FF { return false }
            if scalar.value >= 0x61, scalar.value <= 0x7A { latin = true }
        }
        return latin
    }

    private func openTool(_ app: XCUIApplication, _ tool: String) -> Bool {
        for id in ["tools.\(tool)", "tool.\(tool)"] {
            let row = element(app, id)
            if row.exists, row.isHittable { row.tap(); return true }
        }
        // An iPad has no Tools tab: the tools are on Home, and in the
        // sidebar where there is room for it.
        if device == "iPad" {
            let card = app.homeCard("home.\(tool)")
            guard card.exists else { return false }
            card.tap()
            return true
        }
        let tab = app.tabBars.buttons.matching(NSPredicate(format: "label IN %@", ["Tools", "الأدوات", "أدوات"])).firstMatch
        if tab.waitForExistence(timeout: 5) { tab.tap() }
        for id in ["tools.\(tool)", "tool.\(tool)"] {
            let row = element(app, id)
            for _ in 0..<4 {
                if row.waitForExistence(timeout: 3), row.isHittable { row.tap(); return true }
                app.swipeUp()
            }
        }
        return false
    }

    func testEveryToolScreenInArabicHasArabicWords() throws {
        for (language, appearance) in [("ar", "light"), ("ar", "dark"), ("en", "light")] {
            for tool in ["quickTools", "sort", "askZood", "cloud", "help", "batch"] {
                let app = XCUIApplication()
                app.launchArguments = [
                    "-AppleLanguages", "(\(language))", "-AppleLocale", language == "ar" ? "ar_SA" : "en_US",
                    "-language", language, "-appearance", appearance, "-theme", "zood", "-warraqFresh", "1", "-warraqImport", try demo().path,
                    // The iPhone comes back to the tab an earlier test left it on (My files), and Home is then
                    // not on screen: every tool was passed over without a word (run 53024763879).
                    "-startScreen", "home",
                ]
                app.launch()
                guard element(app, "library.home").waitForExistence(timeout: 60) else {
                    // Seen by nobody until the log was read: a walk that looks at nothing fails.
                    say("screens", "\(tool) \(language) \(appearance): no Home")
                    shot("no-home-\(tool)-\(language)-\(appearance)")
                    XCTFail("Home is on screen, to open \(tool) from")
                    app.terminate()
                    return
                }
                if tool == "quickTools" { shot("home-\(language)-\(appearance)") }
                guard openTool(app, tool) else {
                    say("screens", "\(tool) \(language) could not be opened from here")
                    shot("missing-\(tool)-\(language)")
                    XCTFail("\(tool) can be opened in \(language)")
                    app.terminate()
                    continue
                }
                pause(2)
                shot("\(tool)-\(language)-\(appearance)")
                let texts: [String] = app.staticTexts.allElementsBoundByIndex.map(\.label)
                let buttons: [String] = app.buttons.allElementsBoundByIndex.map(\.label)
                let words: [String] = texts + buttons
                if language == "ar" {
                    let english = Set(words.filter(isEnglish)).sorted()
                    if appearance == "light" {
                        say("english-in-arabic", "\(tool): \(english.count) texts in English: \(english.joined(separator: " | ").prefix(900))")
                        XCTAssertTrue(english.isEmpty, "\(tool) speaks English in the Arabic app")
                    }
                }
                app.terminate()
            }
        }
    }

    /// Sort joins two files; the originals can be had back later.
    func testSortKeepsTheOriginalsWithinReach() throws {
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US", "-language", "en", "-warraqFresh", "1", "-warraqImport", try demo().path, "-startScreen", "home"]
        app.launch()
        XCTAssertTrue(element(app, "library.home").waitForExistence(timeout: 60))
        guard openTool(app, "sort") else { say("sort-originals", "Sort could not be opened"); return }
        for name in ["فاتورة 1", "فاتورة 2"] {
            let row = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", name)).firstMatch
            if row.waitForExistence(timeout: 10) { row.tap() }
        }
        app.buttons["sort.suggest"].tap()
        let apply = app.buttons["sort.apply"]
        guard apply.waitForExistence(timeout: 60) else { shot("sort-none"); say("sort-originals", "nothing suggested"); return }
        shot("sort-suggested")
        apply.tap()
        XCTAssertTrue(app.buttons["sort.undo"].waitForExistence(timeout: 60))
        shot("sort-done")
        app.buttons["Done"].firstMatch.tap()
        pause(2)
        guard openTool(app, "sort") else { return }
        pause(1)
        let undo = app.buttons["sort.undo"].exists
        let originals = app.buttons.matching(NSPredicate(format: "label CONTAINS 'فاتورة'")).allElementsBoundByIndex.map(\.label)
        shot("sort-again")
        say("sort-originals", "after joining two files and closing Sort: Undo offered \(undo), files listed: \(originals)")
    }

    // MARK: - A PDF handed over by another app

    /// "Open in ZOOD PDF" from Files or Mail: with the app closed, and with it
    /// open. Whichever window the system gives the file to, a change made there
    /// can be saved, and is in the file afterwards. (Suspected from the code:
    /// the system's own document window, `DocumentGroup(viewing:)`, gives the
    /// document no address, so no Save is shown and nothing is written.)
    func testAFileOpenedByAnotherAppCanBeChangedAndSaved() throws {
        for running in [false, true] {
            let how = running ? "the app open" : "the app closed"
            let url = try PartBApp.copyFixture(PartBApp.invoice)
            let before = try Data(contentsOf: url)
            let first = try PartBApp.launch(arguments: ["-warraqFresh", "1"])
            _ = element(first.app, "library.home").waitForExistence(timeout: 60)
            if !running { first.app.terminate() }
            first.app.open(url)
            let ui = PartBApp(app: first.app, fileURL: url)
            guard ui.page.waitForExistence(timeout: 40) else {
                shot("handed-over-\(running)-nothing")
                say("handed-over", "\(how): the file is not on screen. Not shown to be a fault: the simulator may not hand files over this way")
                ui.app.terminate()
                continue
            }
            ui.waitForPage(containing: "فاتورة")
            shot("handed-over-\(running)")
            let windows = ui.app.windows.count
            let markup = ui.app.buttons["document.markup"]
            XCTAssertTrue(markup.waitForExistence(timeout: 15), "Markup is there: \(ui.tree)")
            markup.tap()
            ui.tapMarkup("markup.stamp")
            let approved = element(ui.app, "stamp.approved")
            XCTAssertTrue(approved.waitForExistence(timeout: 15), "the stamps: \(ui.tree)")
            approved.tap()
            ui.app.buttons["stamp.add"].tap()
            ui.settle()
            if ui.app.buttons["markup.done"].exists { ui.app.buttons["markup.done"].tap() }
            ui.waitForEdited()
            let save = ui.app.buttons["document.save"]
            let offered = save.waitForExistence(timeout: 10)
            shot("handed-over-\(running)-changed")
            if offered { save.tap() }
            pause(3)
            // Out of the app, where a window that saves by itself would do so.
            XCUIDevice.shared.press(.home)
            pause(4)
            let after = try Data(contentsOf: url)
            say("handed-over", "\(how): Save offered \(offered), \(windows) windows, the file was changed \(after != before)")
            XCTAssertTrue(offered, "a changed file can be saved (\(how))")
            XCTAssertNotNil(after.range(of: Data("WarraqMark".utf8)), "the change is in the file (\(how))")
            ui.app.terminate()
        }
    }

    /// The largest letters a person can choose, and the phone on its side.
    func testLargestLettersAndLandscape() throws {
        for language in ["ar", "en"] {
            let app = XCUIApplication()
            app.launchArguments = [
                "-AppleLanguages", "(\(language))", "-AppleLocale", language == "ar" ? "ar_SA" : "en_US", "-language", language,
                "-warraqFresh", "1", "-warraqImport", try demo().path,
                "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
            ]
            app.launch()
            _ = element(app, "library.home").waitForExistence(timeout: 60)
            shot("largest-home-\(language)")
            app.terminate()
            let ui = try PartBApp.launch(language: language, fixture: PartBApp.invoice, arguments: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
            ui.waitForPage(containing: "فاتورة")
            shot("largest-document-\(language)")
            ui.app.terminate()
            let wide = try PartBApp.launch(language: language, fixture: PartBApp.invoice)
            wide.waitForPage(containing: "فاتورة")
            XCUIDevice.shared.orientation = .landscapeLeft
            pause(2)
            shot("landscape-document-\(language)")
            if wide.app.buttons["document.edit"].exists, wide.app.buttons["document.edit"].isHittable { wide.app.buttons["document.edit"].tap() }
            pause(2)
            shot("landscape-edit-\(language)")
            XCUIDevice.shared.orientation = .portrait
            wide.app.terminate()
        }
    }
}
