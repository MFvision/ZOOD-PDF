import PDFKit
import UIKit
import XCTest

/// Every screen a document has on an iPad, opened one after another: what a
/// person needs on it is there, inside the window and answers a tap, held
/// upright and on its side, in Arabic and in English. The iPad has its own
/// arrangement of nearly all of them (bars with an inspector beside the
/// pages, sheets in the middle of the screen, one long toolbar, a Close
/// button), and before 2026-12-31 only part of it had been tried by a test
/// on GitHub's Mac.
///
/// What each saw is printed on a line that starts with BREAK; pictures go to
/// WARRAQ_STORE_DIR.
@MainActor
final class IPadDocumentUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = true
    }

    // MARK: - Helpers

    /// Only on an iPad, and upright to begin with, whatever the test before
    /// left. (Not in setUp, which is not on the main actor.)
    private func onlyOnAnIPad() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "the iPad's own arrangement")
        XCUIDevice.shared.orientation = .portrait
    }

    private func say(_ id: String, _ text: String) {
        print("BREAK ipad-\(id): \(text.replacingOccurrences(of: "\n", with: " / ").prefix(900))")
    }

    private func pause(_ seconds: TimeInterval) {
        RunLoop.current.run(until: Date(timeIntervalSinceNow: seconds))
    }

    private func shot(_ name: String) {
        guard let directory = ProcessInfo.processInfo.environment["WARRAQ_STORE_DIR"], !directory.isEmpty else { return }
        pause(0.6)
        let folder = URL(filePath: directory, directoryHint: .isDirectory)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: folder.appending(path: "ipad-\(name).png"))
    }

    private func element(_ ui: PartBApp, _ id: String) -> XCUIElement {
        ui.app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    private func turn(_ ui: PartBApp, _ orientation: UIDeviceOrientation) {
        XCUIDevice.shared.orientation = orientation
        let wide = orientation.isLandscape
        let turned = ui.poll(timeout: 15) {
            let window = ui.app.windows.firstMatch.frame
            return (window.width > window.height) == wide
        }
        XCTAssertTrue(turned, "the window turns with the iPad: \(ui.app.windows.firstMatch.frame)")
        pause(1)
    }

    /// Where `id` stands if a person cannot use it: absent, outside the
    /// window, or under something. Nil when it can be used.
    private func trouble(_ ui: PartBApp, _ id: String, timeout: TimeInterval = 15) -> String? {
        let it = element(ui, id)
        guard it.waitForExistence(timeout: timeout) else { return "\(id) is not there" }
        if ui.poll(timeout: 6, { it.isHittable && ui.app.windows.firstMatch.frame.insetBy(dx: -1, dy: -1).contains(it.frame) }) { return nil }
        return "\(id) cannot be reached: \(it.frame) in \(ui.app.windows.firstMatch.frame), can be tapped \(it.isHittable)"
    }

    /// Looks at the screen that is open: each of `ids` can be used, nothing
    /// speaks English to an Arabic reader, no code is shown.
    private func look(_ ui: PartBApp, _ name: String, language: String, needs ids: [String], words read: Bool = true) {
        let troubles = ids.compactMap { trouble(ui, $0) }
        shot("\(name)-\(language)")
        XCTAssertTrue(troubles.isEmpty, "\(name) (\(language)): \(troubles.joined(separator: "; "))")
        var said: [String] = []
        if read {
            let texts = words(on: ui)
            if language == PartBApp.arabic {
                said = texts.filter { isEnglish($0) }.sorted()
                XCTAssertTrue(said.isEmpty, "\(name) speaks English in the Arabic app: \(said.joined(separator: " | "))")
            } else {
                // The iPad is not an iPhone.
                said = texts.filter { $0.contains("this iPhone") || $0.contains("the iPhone") }.sorted()
                XCTAssertTrue(said.isEmpty, "\(name) calls the iPad an iPhone: \(said.joined(separator: " | "))")
            }
            let codes = texts.filter { $0.range(of: #"\bE_[A-Z]+|CoreError|error \d"#, options: .regularExpression) != nil }
            XCTAssertTrue(codes.isEmpty, "\(name) shows a code: \(codes)")
        }
        say("screen", "\(name) \(language): \(troubles.isEmpty ? "all in reach" : troubles.joined(separator: "; "))\(said.isEmpty ? "" : "; words: \(said.joined(separator: " | "))")")
    }

    /// Every text and button on the screen, taken in one look: asked one at a
    /// time, a list of a hundred of them takes minutes.
    private func words(on ui: PartBApp) -> Set<String> {
        guard let whole = try? ui.app.snapshot() else {
            XCTFail("the screen could not be read")
            return []
        }
        var found = Set<String>()
        var left: [any XCUIElementSnapshot] = [whole]
        while let one = left.popLast() {
            if [.staticText, .button].contains(one.elementType), !one.label.isEmpty { found.insert(one.label) }
            left.append(contentsOf: one.children)
        }
        return found
    }

    /// Two words or more in Latin letters with no Arabic among them.
    private func isEnglish(_ text: String) -> Bool {
        guard text.contains(" "), !["ZOOD PDF", "Google Drive", "Apple Intelligence"].contains(text) else { return false }
        return !text.unicodeScalars.contains { (0x0600...0x06FF).contains($0.value) }
            && text.range(of: "[a-z]{2,}", options: .regularExpression) != nil
    }

    /// Taps `id` where it can be tapped; what was in the way is a failure.
    @discardableResult
    private func press(_ ui: PartBApp, _ id: String) -> Bool {
        if let why = trouble(ui, id) {
            XCTFail("to press: \(why)")
            say("press", why)
            return false
        }
        element(ui, id).tap()
        return true
    }

    private func cancel(_ ui: PartBApp) {
        // The sheet may still be on its way in, with the keyboard.
        var button: XCUIElement?
        _ = ui.poll(timeout: 15) {
            button = ui.app.buttons.matching(NSPredicate(format: "label IN %@", ["Cancel", "إلغاء"])).allElementsBoundByIndex.last { $0.isHittable }
            return button != nil
        }
        XCTAssertNotNil(button, "a way out: \(ui.tree)")
        button?.tap()
    }

    /// A stamp from the markup bar: a change that needs no finger on the page.
    private func stamp(_ ui: PartBApp) {
        press(ui, "document.markup")
        ui.tapMarkup("markup.stamp")
        press(ui, "stamp.approved")
        press(ui, "stamp.add")
        XCTAssertTrue(ui.poll(timeout: 40) { !ui.app.buttons["stamp.add"].exists }, "the stamp is written: \(ui.tree)")
        ui.settle()
        press(ui, "markup.done")
        ui.waitForEdited()
    }

    private func save(_ ui: PartBApp) throws -> PDFDocument {
        let save = ui.app.buttons["document.save"].firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 20), "Save is offered: \(ui.tree)")
        save.tap()
        XCTAssertTrue(ui.poll(timeout: 30) { !save.exists }, "saved")
        return try XCTUnwrap(PDFDocument(url: try XCTUnwrap(ui.fileURL)), "the saved file opens")
    }

    // MARK: - Every screen of a document

    func testEveryScreenOfADocumentUprightInArabic() throws {
        try onlyOnAnIPad()
        try walk(language: PartBApp.arabic, appearance: "dark", orientation: .portrait)
    }

    func testEveryScreenOfADocumentOnItsSideInEnglish() throws {
        try onlyOnAnIPad()
        try walk(language: PartBApp.english, appearance: "light", orientation: .landscapeLeft)
    }

    private func walk(language: String, appearance: String, orientation: UIDeviceOrientation) throws {
        func start() throws -> PartBApp {
            let ui = try PartBApp.launch(language: language, appearance: appearance, fixture: PartBApp.outlines,
                                         arguments: ["-warraqFresh", "1", "-warraqFakeAI", "1"])
            ui.waitForPage(containing: "الفصل")
            turn(ui, orientation)
            return ui
        }
        var ui = try start()

        /// One screen: opened, looked at, closed. Whatever went wrong on it
        /// does not reach the next: the document is opened again.
        func screen(_ name: String, needs ids: [String], words: Bool = true, open: () -> Void, close: () -> Void) throws {
            open()
            look(ui, name, language: language, needs: ids, words: words)
            close()
            let back = ui.app.buttons["document.more"]
            if !ui.poll(timeout: 15, { back.exists && back.isHittable }) {
                shot("\(name)-\(language)-stuck")
                say("screen", "\(name) \(language): does not go away")
                XCTFail("\(name) closes and the document is there again: \(ui.tree)")
                ui.app.terminate()
                ui = try start()
            }
        }

        // The toolbar: twelve buttons side by side, each in reach.
        look(ui, "toolbar", language: language, needs: [
            "document.close", "document.search", "document.markup", "document.edit", "document.pages", "document.thumbnails.toggle",
            "document.readAloud", "document.ai", "document.more", "document.share", "document.info",
        ])

        try screen("find", needs: ["search.field", "search.done"]) { press(ui, "document.search") } close: { press(ui, "search.done") }
        try screen("thumbnails", needs: ["thumbnail.0", "thumbnail.1"]) { press(ui, "document.thumbnails.toggle") } close: { press(ui, "document.thumbnails.toggle") }
        try screen("goto", needs: ["goto.field", "goto.go"]) {
            ui.more("document.goto", label: language == PartBApp.arabic ? "الانتقال إلى صفحة…" : "Go to page…")
        } close: { cancel(ui) }
        try screen("outline", needs: ["outline.list", "sheet.done"]) { ui.more("document.outline") } close: { press(ui, "sheet.done") }
        // Its rows are the file's own words.
        try screen("info", needs: ["document.infoList", "sheet.done"], words: false) { press(ui, "document.info") } close: { press(ui, "sheet.done") }
        try screen("marks", needs: ["sheet.done"]) { ui.more("document.marks") } close: { press(ui, "sheet.done") }

        // Markup, with its pages beside it, its palette and its three sheets.
        try screen("markup", needs: ["markup.done", "markup.freeText", "markup.highlight", "thumbnail.0"]) { press(ui, "document.markup") } close: {
            ui.tapMarkup("markup.ink")
            look(ui, "pen", language: language, needs: ["pen.palette", "pen.pen", "pen.eraser", "pen.color.red", "markup.done"])
            ui.tapMarkup("markup.ink")
            ui.tapMarkup("markup.stamp")
            look(ui, "stamp", language: language, needs: ["stamp.approved", "stamp.void", "stamp.add", "stamp.cancel"])
            press(ui, "stamp.cancel")
            ui.tapMarkup("markup.crop")
            look(ui, "crop", language: language, needs: ["crop.handle.top", "crop.handle.bottom", "crop.allPages", "crop.apply"])
            cancel(ui)
            _ = ui.openSignatureCanvas()
            look(ui, "signature", language: language, needs: ["signature.place", "signature.cancel"])
            press(ui, "signature.cancel")
            ui.settle()
            press(ui, "markup.done")
        }

        // Edit PDF, with what the page holds beside it, in its three modes.
        try screen("edit", needs: ["edit.done", "edit.mode.text", "edit.inspector", "edit.paragraph.0"]) { press(ui, "document.edit") } close: {
            press(ui, "edit.mode.pictures")
            look(ui, "edit-pictures", language: language, needs: ["edit.picture.add", "edit.inspector.addPicture", "edit.done"])
            press(ui, "edit.mode.links")
            look(ui, "edit-links", language: language, needs: ["edit.inspector", "edit.done"])
            press(ui, "edit.done")
        }
        try screen("page-marks", needs: ["marks.kind", "marks.preview", "marks.add", "marks.cancel"]) {
            ui.more("document.pageMarks")
            // The page is drawn with the mark on it once there is one.
            let words = element(ui, "marks.watermark.text")
            XCTAssertTrue(ui.bringUp(words), "the watermark's words: \(ui.tree)")
            words.tap()
            words.typeText("1")
            ui.bringDown(element(ui, "marks.preview"))
        } close: { press(ui, "marks.cancel") }

        // Redact, with its list beside the pages and its two sheets.
        try screen("redact", needs: ["redact.done", "redact.find", "redact.hidden", "redact.list"]) { ui.more("document.redact") } close: {
            press(ui, "redact.find")
            look(ui, "redact-find", language: language, needs: ["redact.find.query", "redact.find.close"])
            // Under the patterns, at the end of the sheet's list.
            XCTAssertTrue(ui.bringUp(ui.app.buttons["redact.find.go"]), "Find is in reach: \(ui.tree)")
            press(ui, "redact.find.close")
            press(ui, "redact.hidden")
            look(ui, "redact-hidden", language: language, needs: ["hidden.check", "hidden.close"])
            press(ui, "hidden.close")
            press(ui, "redact.done")
        }

        // Prepare form, with its inspector beside the pages, and Fill form.
        try screen("prepare-form", needs: ["form.done", "form.kind.text", "form.detect", "form.inspector"]) { ui.more("document.prepareForm") } close: { press(ui, "form.done") }
        try screen("fill-form", needs: ["fill.none", "fill.cancel"]) { ui.more("document.fillForm") } close: { press(ui, "fill.cancel") }

        try screen("pages", needs: ["pages.cell.0", "pages.cell.2", "pages.rotate", "pages.insert", "pages.more", "pages.delete", "pages.done"]) {
            press(ui, "document.pages")
        } close: { press(ui, "pages.done") }
        try screen("export", needs: ["export.pdf", "export.word", "sheet.done"]) { ui.more("document.export") } close: {
            XCTAssertTrue(ui.bringUp(ui.app.buttons["export.cloud"]), "the last way out of Export is in reach: \(ui.tree)")
            shot("export-end-\(language)")
            press(ui, "sheet.done")
        }
        try screen("protect", needs: ["protect.password", "protect.confirm", "protect.cancel", "sheet.done"]) { ui.more("document.protect") } close: {
            XCTAssertTrue(ui.bringUp(ui.app.buttons["protect.set"]), "Protect is in reach: \(ui.tree)")
            press(ui, "protect.cancel")
        }
        try screen("compare", needs: ["compare.files", "compare.close"]) { ui.more("document.compare") } close: { press(ui, "compare.close") }
        try screen("signatures", needs: ["signatures.none", "signatures.sign", "sheet.done"]) { ui.more("document.signatures") } close: {
            press(ui, "signatures.sign")
            look(ui, "sign", language: language, needs: ["sign.noIdentity", "sign.import", "sign.cancel"])
            press(ui, "sign.cancel")
            press(ui, "sheet.done")
        }
        try screen("ai", needs: ["ai.task", "ai.run", "sheet.done"]) { press(ui, "document.ai") } close: { press(ui, "sheet.done") }
        try screen("read-aloud", needs: ["readAloud.playPause", "readAloud.previous", "readAloud.next", "readAloud.stop"], words: false) {
            press(ui, "document.readAloud")
        } close: {
            // The first time, a tip about voices can be over it.
            let tip = ui.app.alerts.firstMatch
            if tip.exists { tip.buttons.firstMatch.tap() }
            press(ui, "readAloud.stop")
        }

        // To the computer: the remote's screen, with the file in hand.
        try screen("send-to-computer", needs: []) { ui.more("document.sendToComputer") } close: {
            pause(2)
            let out = ui.app.buttons.matching(NSPredicate(format: "label IN %@", ["Done", "Close", "تم", "إغلاق"])).allElementsBoundByIndex.last { $0.isHittable }
            XCTAssertNotNil(out, "a way back from the remote: \(ui.tree)")
            out?.tap()
        }
        // The system's own share sheet: a popover on the button.
        press(ui, "document.share")
        let activities = ui.app.descendants(matching: .any).matching(NSPredicate(format: "identifier CONTAINS 'ActivityList' OR identifier CONTAINS 'UIActivityContentView'")).firstMatch
        let shared = activities.waitForExistence(timeout: 20)
        shot("share-\(language)")
        say("screen", "share \(language): the share sheet came \(shared)")
        XCTAssertTrue(shared, "Share opens the system's sheet: \(ui.tree)")
        XCTAssertEqual(ui.app.state, .runningForeground, "the app is still there after every screen")
    }

    // MARK: - Leaving with work not saved

    /// Close is the iPad's own button. With a change not saved it asks; each
    /// answer does what it says.
    func testCloseAsksAboutUnsavedWork() throws {
        try onlyOnAnIPad()
        for keep in [true, false] {
            let ui = try PartBApp.launch(fixture: PartBApp.invoice, arguments: ["-warraqFresh", "1"])
            ui.waitForPage(containing: "فاتورة")
            let url = try XCTUnwrap(ui.fileURL)
            let before = try Data(contentsOf: url)
            stamp(ui)
            press(ui, "document.close")
            let asked = ui.app.alerts.firstMatch.waitForExistence(timeout: 15)
            shot("close-asks-\(keep ? "save" : "discard")")
            XCTAssertTrue(asked, "Close asks what becomes of the change: \(ui.tree)")
            let words = keep ? ["Save"] : ["Don’t Save", "Don't Save"]
            let answer = ui.app.alerts.firstMatch.buttons.matching(NSPredicate(format: "label IN %@", words)).firstMatch
            XCTAssertTrue(answer.waitForExistence(timeout: 5), "the answer \(words[0]): \(ui.tree)")
            guard answer.exists else { continue }
            answer.tap()
            pause(keep ? 5 : 3)
            let after = try Data(contentsOf: url)
            say("close-unsaved", "asked \(asked), answered \(words[0]): the file changed \(after != before), still begins with what it was \(after.starts(with: before))")
            if keep {
                XCTAssertNotNil(after.range(of: Data("WarraqMark".utf8)), "Save put the stamp in the file")
                XCTAssertTrue(after.starts(with: before), "added to the original, not written over it")
            } else {
                XCTAssertEqual(after, before, "Don’t Save leaves the file as it was")
            }
            XCTAssertFalse(ui.page.exists, "the document is closed")
            ui.app.terminate()
        }
    }

    // MARK: - Turning the iPad with something in hand

    func testATurnOfTheIPadKeepsTheToolAndThePage() throws {
        try onlyOnAnIPad()
        let ui = try PartBApp.launch(fixture: PartBApp.outlines, arguments: ["-warraqFresh", "1"])
        ui.waitForPage(containing: "الفصل")
        ui.more("document.goto", label: "Go to page…")
        ui.type("3", into: "goto.field")
        press(ui, "goto.go")
        ui.waitForStatus(containing: "Page 3 of 3")

        for (name, open, bar, beside, done) in [
            ("markup", "document.markup", "markup.highlight", "thumbnail.0", "markup.done"),
            ("edit", "document.edit", "edit.mode.text", "edit.inspector", "edit.done"),
            ("redact", "document.redact", "redact.find", "redact.list", "redact.done"),
            ("prepare", "document.prepareForm", "form.detect", "form.inspector", "form.done"),
        ] {
            if ui.app.buttons[open].exists { press(ui, open) } else { ui.more(open) }
            for orientation in [UIDeviceOrientation.landscapeLeft, .portrait] {
                turn(ui, orientation)
                let lost = [bar, beside, done].compactMap { trouble(ui, $0) }
                shot("turn-\(name)-\(orientation.isLandscape ? "side" : "upright")")
                let status = ui.status.exists ? ui.status.label : "-"
                say("turn", "\(name), \(orientation.isLandscape ? "on its side" : "upright"): \(lost.isEmpty ? "all there" : lost.joined(separator: "; ")); \(status)")
                XCTAssertTrue(lost.isEmpty, "\(name) is whole after a turn: \(lost)")
                XCTAssertTrue(status.contains("Page 3 of 3"), "the page is still the third: \(status)")
            }
            press(ui, done)
            ui.settle()
        }
    }

    /// However little room the columns leave it, the bar says which document is
    /// open, on which page, and that it has been changed: on its side with the
    /// sidebar brought back by hand, which is the narrowest it gets, then
    /// upright. With Save, so one button more. What the bar has no room for is
    /// in More.
    func testTheBarAlwaysSaysWhichDocumentIsOpen() throws {
        try onlyOnAnIPad()
        addTeardownBlock { await MainActor.run { XCUIDevice.shared.orientation = .portrait } }
        for language in [PartBApp.english, PartBApp.arabic] {
            let name = language == PartBApp.arabic ? "نموذج طلب إجازة" : "Leave request form"
            let copy = try PartBApp.copyFixture(PartBApp.outlines)
            let file = copy.deletingLastPathComponent().appending(path: "\(name).pdf")
            try FileManager.default.moveItem(at: copy, to: file)
            let ui = try PartBApp.launch(language: language, file: file, arguments: ["-warraqFresh", "1"])
            ui.waitForPage(containing: "الفصل")
            turn(ui, .landscapeLeft)
            stamp(ui)
            assertTheBarNames(name, ui, "on its side (\(language))")
            shot("bar-side-\(language)")

            if ui.app.windows.firstMatch.frame.width >= 1150 {
                let words = NSPredicate(format: "identifier CONTAINS[c] 'sidebar' OR label CONTAINS[c] 'sidebar' OR label CONTAINS 'الشريط الجانبي'")
                let toggle = ui.app.navigationBars.buttons.matching(words).firstMatch
                guard toggle.waitForExistence(timeout: 15) else {
                    let there = ui.app.navigationBars.buttons.allElementsBoundByIndex.map { "\($0.identifier) '\($0.label)' \($0.frame)" }
                    XCTFail("a button for the sidebar (\(language)): \(there)")
                    continue
                }
                toggle.tap()
                let row = element(ui, "sidebar.home")
                let window = ui.app.windows.firstMatch.frame
                XCTAssertTrue(ui.poll(timeout: 20) { row.exists && window.contains(CGPoint(x: row.frame.midX, y: row.frame.midY)) },
                              "the sidebar comes back (\(language)): \(ui.tree)")
                pause(1)
                assertTheBarNames(name, ui, "with the sidebar (\(language))", clearOf: row.frame)
                shot("bar-sidebar-\(language)")
                // What left the bar can still be reached.
                if !ui.app.buttons["document.pages"].exists {
                    ui.more("document.pages", label: language == PartBApp.arabic ? "الصفحات" : "Pages")
                    XCTAssertTrue(element(ui, "pages.grid").waitForExistence(timeout: 20), "Pages opens from More (\(language)): \(ui.tree)")
                    press(ui, "pages.done")
                    ui.settle()
                }
            }
            turn(ui, .portrait)
            assertTheBarNames(name, ui, "upright (\(language))")
            shot("bar-upright-\(language)")
            ui.app.terminate()
        }
    }

    /// The name, the page and "Edited" stand in the bar, inside the window,
    /// with no button over them, and Save beside them.
    private func assertTheBarNames(_ name: String, _ ui: PartBApp, _ when: String, clearOf sidebar: CGRect? = nil) {
        XCTAssertTrue(ui.app.buttons["document.save"].firstMatch.waitForExistence(timeout: 20), "\(when): Save is there: \(ui.tree)")
        let status = ui.status
        let there = status.waitForExistence(timeout: 15)
        shot("bar-check")
        XCTAssertTrue(there, "\(when): the page is in the bar: \(ui.tree)")
        guard there else { return }
        XCTAssertTrue(status.label.contains("Edited") || status.label.contains("مُعدَّل"), "\(when): \(status.label)")
        let window = ui.app.windows.firstMatch.frame
        let place = status.frame
        let titles = ui.app.staticTexts.matching(NSPredicate(format: "label == %@", name)).allElementsBoundByIndex.map(\.frame)
        let title = titles.first { abs($0.midX - place.midX) < 20 && $0.maxY <= place.minY + 4 }
        say("bar", "\(when): window \(Int(window.width)), page \(Int(ui.page.frame.width)), '\(status.label)' \(place), name \(title.map { "\($0)" } ?? "nowhere of \(titles)")")
        guard let title else {
            XCTFail("\(when): the name stands over the page: \(titles), \(place)")
            return
        }
        // Whole, not "L…".
        XCTAssertGreaterThan(title.width, 80, "\(when): the name can be read")
        let buttons = ui.app.navigationBars.buttons.allElementsBoundByIndex.filter { $0.identifier.hasPrefix("document.") }
        for frame in [title, place] {
            XCTAssertTrue(window.contains(frame), "\(when): inside the window: \(frame)")
            if let sidebar { XCTAssertFalse(frame.intersects(CGRect(x: sidebar.minX, y: 0, width: sidebar.width, height: window.height)), "\(when): not under the sidebar: \(frame), \(sidebar)") }
            for button in buttons {
                XCTAssertFalse(button.frame.insetBy(dx: 2, dy: 2).intersects(frame), "\(when): \(button.identifier) \(button.frame) lies over \(frame)")
            }
        }
    }

    func testATurnOfTheIPadKeepsWhatIsBeingTyped() throws {
        try onlyOnAnIPad()
        let ui = try PartBApp.launch(fixture: PartBApp.threePages, arguments: ["-warraqFresh", "1"])
        ui.waitForPage(containing: "الفصل")
        // Words in Edit PDF.
        press(ui, "document.edit")
        press(ui, "edit.paragraph.0")
        let field = ui.app.textViews["edit.field"]
        XCTAssertTrue(field.waitForExistence(timeout: 20), "the field opens over the paragraph: \(ui.tree)")
        if field.exists {
            _ = ui.poll(timeout: 10) { (field.value(forKey: "hasKeyboardFocus") as? Bool) == true }
            field.typeText(" ZQX")
            turn(ui, .landscapeLeft)
            shot("turn-typing")
            let kept = field.exists && ((field.value as? String) ?? "").contains("ZQX")
            say("turn-typing", "words typed in Edit, then the iPad turned: kept \(kept)")
            XCTAssertTrue(kept, "the words typed are still in the field")
            turn(ui, .portrait)
            if ui.app.buttons["edit.cancel"].exists { press(ui, "edit.cancel") }
        }
        press(ui, "edit.done")
        // A form in a sheet.
        ui.more("document.protect")
        ui.type("1234", into: "protect.password")
        turn(ui, .landscapeLeft)
        ui.type("1234", into: "protect.confirm")
        XCTAssertTrue(ui.bringUp(ui.app.buttons["protect.set"]), "Protect is in reach with the keyboard up: \(ui.tree)")
        shot("turn-protect")
        let ready = ui.app.buttons["protect.set"].isEnabled
        say("turn-typing", "a password typed, the iPad turned, typed again: Protect can be pressed \(ready)")
        XCTAssertTrue(ready, "the first password was kept through the turn")
    }

    // MARK: - The work itself, on the iPad's own screens

    func testPagesAreAddedTurnedTakenOutAndSplitFromTheGrid() throws {
        try onlyOnAnIPad()
        let ui = try PartBApp.launch(fixture: PartBApp.threePages, arguments: ["-warraqFresh", "1"])
        ui.waitForPage(containing: "الفصل الأول")
        press(ui, "document.pages")
        press(ui, "pages.cell.0")
        press(ui, "pages.insert")
        press(ui, "pages.insertBlank")
        XCTAssertTrue(ui.poll(timeout: 30) { ui.app.buttons["pages.cell.3"].exists }, "a blank page makes four: \(ui.tree)")
        press(ui, "pages.more")
        press(ui, "pages.rotateLeft")
        _ = ui.poll(timeout: 20) { ui.app.buttons["pages.more"].isHittable }
        pause(2)
        press(ui, "pages.more")
        press(ui, "pages.extract")
        XCTAssertNil(trouble(ui, "produced.list", timeout: 30), "the page taken out is offered")
        shot("pages-extracted")
        press(ui, "sheet.done")
        press(ui, "pages.more")
        press(ui, "pages.split")
        let split = ui.app.alerts.buttons["Split"].firstMatch
        XCTAssertTrue(split.waitForExistence(timeout: 10), "how many pages to a file: \(ui.tree)")
        if split.exists { split.tap() }
        XCTAssertNil(trouble(ui, "produced.list", timeout: 40), "the files are offered")
        shot("pages-split")
        press(ui, "sheet.done")
        press(ui, "pages.done")
        ui.waitForEdited()
        let saved = try save(ui)
        let turns = (0..<saved.pageCount).map { saved.page(at: $0)?.rotation ?? -1 }
        let second = saved.page(at: 1)?.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        say("pages", "a blank page after the first and the first turned left: \(saved.pageCount) pages, turned \(turns), the second holds '\(second.prefix(40))'")
        XCTAssertEqual(turns, [270, 0, 0, 0])
        XCTAssertTrue(second.isEmpty, "the blank page is the second")
    }

    func testAPageIsCroppedFromTheMarkupBar() throws {
        try onlyOnAnIPad()
        let ui = try PartBApp.launch(fixture: PartBApp.invoice, arguments: ["-warraqFresh", "1"])
        ui.waitForPage(containing: "فاتورة")
        press(ui, "document.markup")
        ui.tapMarkup("markup.crop")
        let missing = trouble(ui, "crop.handle.top")
        if missing != nil {
            // Once it did not come, and the log could not say what was on
            // screen instead (2027-01-01).
            shot("crop-missing")
            for line in ui.app.debugDescription.split(separator: "\n").prefix(220) { print("TOUCH | \(line.trimmingCharacters(in: .whitespaces).prefix(200))") }
        }
        XCTAssertNil(missing, "the crop's top edge")
        let top = element(ui, "crop.handle.top")
        let from = top.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        from.press(forDuration: 0.1, thenDragTo: from.withOffset(CGVector(dx: 0, dy: 60)), withVelocity: .slow, thenHoldForDuration: 0.2)
        shot("crop-dragged")
        XCTAssertTrue(top.exists, "dragging the edge does not throw the sheet away")
        press(ui, "crop.apply")
        ui.settle()
        press(ui, "markup.done")
        ui.waitForEdited()
        let page = try XCTUnwrap(try save(ui).page(at: 0))
        let kept = page.bounds(for: .cropBox)
        let whole = page.bounds(for: .mediaBox)
        say("crop", "the top edge pulled down: \(kept) of \(whole)")
        XCTAssertLessThan(kept.height, 841, "less of the page is shown")
        XCTAssertEqual(kept.width, 595, accuracy: 2, "its width is as it was")
        XCTAssertLessThan(kept.maxY, 841, "what went is the top")
    }

    /// Each marking tool, over the page: which leave a mark? (The question of
    /// whether a finger reaches the tools at all is `PageTouchTests`'.)
    func testEveryMarkingToolLeavesAMark() throws {
        try onlyOnAnIPad()
        var without: [String] = []
        for tool in ["highlight", "underline", "strikeout", "ink", "rectangle", "ellipse", "arrow"] {
            let ui = try PartBApp.launch(fixture: PartBApp.invoice, arguments: ["-warraqFresh", "1"])
            ui.waitForPage(containing: "فاتورة")
            press(ui, "document.markup")
            if ["rectangle", "ellipse", "arrow"].contains(tool) { ui.tapMarkup("markup.shapes") }
            if ["rectangle", "ellipse", "arrow"].contains(tool) {
                press(ui, "markup.\(tool)")
            } else {
                ui.tapMarkup("markup.\(tool)")
            }
            for y in [0.3, 0.36, 0.42] { ui.drag(from: (0.2, y), to: (0.8, y + 0.02)) }
            press(ui, "markup.done")
            let made = ui.poll(timeout: 8) { ui.app.buttons["document.save"].exists }
            shot("tool-\(tool)")
            guard made else {
                without.append(tool)
                continue
            }
            let saved = try save(ui)
            let marks = saved.page(at: 0)?.annotations.filter { $0.type != "Link" && $0.type != "Widget" }.map { $0.type ?? "?" } ?? []
            say("marking", "\(tool): \(marks)")
            if marks.isEmpty { without.append(tool) }
            ui.app.terminate()
        }
        say("marking", "tools that left no mark: \(without)")
        XCTAssertTrue(without.isEmpty, "these leave no mark on the page: \(without)")
    }

    // MARK: - Two pages side by side

    func testTwoPagesSideBySide() throws {
        try onlyOnAnIPad()
        let ui = try PartBApp.launch(language: PartBApp.arabic, fixture: PartBApp.threePages, arguments: ["-warraqFresh", "1"])
        ui.waitForPage(containing: "الفصل")
        turn(ui, .landscapeLeft)
        ui.more("layout.book", label: "صفحتان متقابلتان")
        // Kept for every document: put back whatever happens here.
        defer { ui.more("layout.continuous", label: "متواصل") }
        ui.more("document.goto", label: "الانتقال إلى صفحة…")
        ui.type("2", into: "goto.field")
        press(ui, "goto.go")
        pause(2)
        shot("two-pages-ar")
        let status = ui.status.exists ? ui.status.label : "-"
        say("two-pages", "gone to the second page of three: \(status)")
        XCTAssertTrue(["2", "٢"].contains { status.contains("صفحة \($0)") }, "the second page is the one shown: \(status)")
        // Not "can be tapped": its middle is the gap between the two pages.
        let whole = ui.app.windows.firstMatch.frame
        let pages = ui.page.frame.intersection(whole)
        XCTAssertTrue(ui.page.exists && pages.width > 600 && pages.height > 600, "the pages are on screen: \(pages) in \(whole)")
    }

    // MARK: - The keyboard's shortcuts

    /// Each shortcut does what its menu says. (⌘⌥R and ⌘⌥P each stood for
    /// two commands until 2026-12-31: Redact and Prepare form have ⌘⇧R and
    /// ⌘⇧P since.)
    func testTheKeyboardShortcuts() throws {
        try onlyOnAnIPad()
        let ui = try PartBApp.launch(fixture: PartBApp.outlines, arguments: ["-warraqFresh", "1"])
        ui.waitForPage(containing: "الفصل")
        var wrong: [String] = []
        func key(_ name: String, _ key: String, _ flags: XCUIElement.KeyModifierFlags, opens id: String, close: () -> Void) {
            ui.app.typeKey(key, modifierFlags: flags)
            let opened = element(ui, id).waitForExistence(timeout: 8)
            shot("key-\(name)")
            say("keys", "\(name): \(opened ? "opens" : "does not open") \(id)")
            guard opened else {
                wrong.append(name)
                // Whatever came instead is put away.
                for other in ["redact.done", "form.done", "sheet.done", "pages.done"] where ui.app.buttons[other].exists { ui.app.buttons[other].tap() }
                return
            }
            close()
            ui.settle()
        }
        key("find", "f", .command, opens: "search.field") { press(ui, "search.done") }
        key("go-to-page", "g", [.command, .option], opens: "goto.field") { cancel(ui) }
        key("thumbnails", "t", [.command, .option], opens: "thumbnail.0") { press(ui, "document.thumbnails.toggle") }
        key("pages", "p", [.command, .option], opens: "pages.grid") { press(ui, "pages.done") }
        key("export", "e", [.command, .shift], opens: "export.list") { press(ui, "sheet.done") }
        key("protect", "l", [.command, .shift], opens: "protect.password") { press(ui, "protect.cancel") }
        key("redact", "r", [.command, .shift], opens: "redact.find") { press(ui, "redact.done") }
        key("prepare-form", "p", [.command, .shift], opens: "form.detect") { press(ui, "form.done") }
        key("signatures", "d", [.command, .shift], opens: "signatures.none") { press(ui, "sheet.done") }
        key("reader-mode", "r", [.command, .option], opens: "document.reader") { ui.app.typeKey("r", modifierFlags: [.command, .option]) }
        XCTAssertTrue(wrong.isEmpty, "these shortcuts do not do what the menu says: \(wrong)")
    }

    // MARK: - Printing

    /// The print panel needs a place to point at on an iPad.
    func testPrintingOpensTheSystemsPanel() throws {
        try onlyOnAnIPad()
        let ui = try PartBApp.launch(fixture: PartBApp.invoice, arguments: ["-warraqFresh", "1"])
        ui.waitForPage(containing: "فاتورة")
        ui.more("document.export")
        let row = ui.app.buttons["export.print"]
        XCTAssertTrue(ui.bringUp(row), "Print is in reach: \(ui.tree)")
        row.tap()
        // The panel names the printer it would use, or that there is none.
        let panel = ui.app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] 'Printer' OR label == 'Print Options' OR label CONTAINS[c] 'Copies'")).firstMatch
        let came = panel.waitForExistence(timeout: 20)
        shot("print")
        say("print", "the system's print panel came \(came)")
        XCTAssertTrue(came, "Print opens the system's panel: \(ui.tree)")
        XCTAssertEqual(ui.app.state, .runningForeground, "the app is still there")
    }
}
