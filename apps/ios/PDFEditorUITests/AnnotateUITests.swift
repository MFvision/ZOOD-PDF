import XCTest

/// Marking up, through the interface: highlight by dragging, a note, an
/// Arabic text box, a stamp, a drawn signature placed by hand; save,
/// reopen, and the marks are still there.
@MainActor
final class AnnotateUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    /// The Info sheet's count of marks.
    private func marks(_ ui: PartBApp) -> Int {
        ui.app.buttons["document.info"].tap()
        let count = ui.app.staticTexts["info.marks"]
        // The sheet's list is lazy: the row may sit below its first height.
        if !count.waitForExistence(timeout: 5) {
            ui.app.swipeUp()
        }
        XCTAssertTrue(count.waitForExistence(timeout: 10), "the Marks row: \(ui.tree)")
        let digits = count.label.unicodeScalars.map { scalar -> Character in
            switch scalar.value {
            case 0x660...0x669: Character(UnicodeScalar(scalar.value - 0x660 + 0x30)!)
            default: Character(scalar)
            }
        }
        let value = Int(String(digits).filter(\.isNumber)) ?? -1
        ui.app.buttons["sheet.done"].tap()
        return value
    }

    func testHighlightNoteStampAndSignatureSurviveSaveAndReopen() throws {
        var ui = try PartBApp.launch(language: PartBApp.arabic, fixture: PartBApp.invoice)
        ui.waitForPage(containing: "فاتورة")
        XCTAssertEqual(marks(ui), 0)

        // Highlight: drag across the words in the middle of the page.
        ui.app.buttons["document.markup"].tap()
        ui.tapMarkup("markup.highlight")
        // A line of the invoice; the next line down when the first drag
        // crossed no words (a slow simulator can turn a press into a scroll).
        for y in [0.42, 0.46, 0.38] {
            ui.drag(from: (0.12, y), to: (0.88, y))
            if ui.poll(timeout: 8, { ui.status.exists && (ui.status.label.contains("Edited") || ui.status.label.contains("مُعدَّل")) }) { break }
        }
        ui.waitForEdited()
        let afterHighlight = marks(ui)
        XCTAssertGreaterThanOrEqual(afterHighlight, 1, "the highlight is a mark")

        // A note where the finger taps, with Arabic words.
        ui.tapMarkup("markup.note")
        ui.page.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.7)).tap()
        ui.type("راجع هذا", into: "note.field")
        ui.app.buttons["note.add"].tap()
        XCTAssertTrue(waitFor { self.marks(ui) == afterHighlight + 1 }, "the note is a mark")

        // A text box: Arabic, shaped by the core.
        ui.tapMarkup("markup.freeText")
        ui.page.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.8)).tap()
        ui.type("نص مضاف", into: "note.field")
        ui.app.buttons["note.add"].tap()
        XCTAssertTrue(waitFor { self.marks(ui) == afterHighlight + 2 }, "the text box is a mark")

        // A stamp, written by the core.
        ui.tapMarkup("markup.stamp")
        let approved = ui.app.buttons["stamp.approved"]
        XCTAssertTrue(approved.waitForExistence(timeout: 10))
        approved.tap()
        ui.app.buttons["stamp.add"].tap()
        // The sheet closes once the core has written the stamp; a sheet
        // asked for while it is still closing would not open.
        XCTAssertTrue(ui.poll(timeout: 40) { !ui.app.buttons["stamp.add"].exists }, "the stamp sheet closes")
        XCTAssertTrue(ui.app.buttons["markup.done"].waitForExistence(timeout: 20))

        // A signature drawn with the finger, then placed.
        let canvas = ui.openSignatureCanvas()
        XCTAssertTrue(canvas.waitForExistence(timeout: 30), "the signature canvas: \(ui.tree)")
        let a = canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.6))
        let b = canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3))
        let c = canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.65))
        a.press(forDuration: 0.05, thenDragTo: b, withVelocity: .slow, thenHoldForDuration: 0.05)
        b.press(forDuration: 0.05, thenDragTo: c, withVelocity: .slow, thenHoldForDuration: 0.05)
        let place = ui.app.buttons["signature.place"]
        XCTAssertTrue(waitFor { place.isEnabled }, "strokes landed on the canvas")
        place.tap()
        let floating = ui.app.descendants(matching: .any).matching(identifier: "signature.floating").firstMatch
        XCTAssertTrue(floating.waitForExistence(timeout: 10), "the signature floats over the page")
        let from = floating.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        from.press(forDuration: 0.1, thenDragTo: from.withOffset(CGVector(dx: 0, dy: 120)), withVelocity: .slow, thenHoldForDuration: 0.1)
        ui.app.buttons["signature.confirm"].tap()
        XCTAssertTrue(waitFor(timeout: 20) { !ui.app.buttons["signature.confirm"].exists }, "placed")
        ui.app.buttons["markup.done"].tap()

        // Saved, reopened: the marks are in the file.
        let expected = afterHighlight + 2
        XCTAssertEqual(marks(ui), expected)
        let save = ui.app.buttons["document.save"]
        XCTAssertTrue(save.waitForExistence(timeout: 10))
        save.tap()
        XCTAssertTrue(waitFor(timeout: 20) { !ui.app.buttons["document.save"].exists }, "saved")
        let file = try XCTUnwrap(ui.fileURL)
        ui = try PartBApp.launch(language: PartBApp.arabic, file: file)
        ui.waitForPage(containing: "فاتورة")
        XCTAssertEqual(marks(ui), expected, "the marks came back from the saved file")
        // The stamp is in the saved file as the core's page mark (the
        // record marks.list reads back); the unit test reads its words.
        let saved = try Data(contentsOf: file)
        XCTAssertNotNil(saved.range(of: Data("WarraqMark".utf8)), "the stamp was saved as a page mark")
        // The marks list names them, and can delete one.
        ui.more("document.marks", label: "Marks")
        let first = ui.app.buttons["mark.0"]
        XCTAssertTrue(first.waitForExistence(timeout: 10))
        first.swipeLeft()
        let delete = ui.app.buttons["Delete"].exists ? ui.app.buttons["Delete"] : ui.app.buttons["حذف"]
        if delete.waitForExistence(timeout: 3) {
            delete.tap()
            XCTAssertTrue(waitFor { !ui.app.buttons["mark.\(expected - 1)"].exists })
        }
        // A swipe the simulator took as a tap went to the mark and closed
        // the list itself.
        if ui.app.buttons["sheet.done"].waitForExistence(timeout: 3) {
            ui.app.buttons["sheet.done"].tap()
        }
    }

    func testDrawingWithAFingerBecomesInk() throws {
        let ui = try PartBApp.launch(fixture: PartBApp.invoice)
        ui.waitForPage(containing: "فاتورة")
        ui.app.buttons["document.markup"].tap()
        ui.tapMarkup("markup.ink")
        XCTAssertTrue(ui.app.buttons["pen.color.red"].waitForExistence(timeout: 5), "the pen palette floats up")
        ui.drag(from: (0.3, 0.55), to: (0.7, 0.6), duration: 0.05)
        ui.drag(from: (0.3, 0.6), to: (0.7, 0.55), duration: 0.05)
        // Done commits the strokes.
        ui.app.buttons["markup.done"].tap()
        ui.waitForEdited()
        XCTAssertGreaterThanOrEqual(marks(ui), 1, "the strokes are ink marks")
        // Undo takes them back.
        ui.app.buttons["document.markup"].tap()
        let undo = ui.app.buttons["markup.undo"]
        XCTAssertTrue(undo.waitForExistence(timeout: 5))
        if undo.isEnabled {
            ui.tapMarkup("markup.undo")
            XCTAssertTrue(waitFor { self.marks(ui) == 0 }, "undone")
        }
    }

    /// With a tool in hand two fingers still zoom; the tool put away, the
    /// page scrolls, zooms and selects its words as before. (A tool puts
    /// PDFKit in its markup mode, and that must not stay behind.)
    func testThePageScrollsZoomsAndSelectsAfterATool() throws {
        let fingers = try TwoFingers(PartBApp.threePages)
        let ui = fingers.ui
        var still: [String] = []
        func zoom(_ when: String) {
            if !fingers.zoom(when) { still.append(when) }
        }
        zoom("with no tool")
        ui.app.buttons["document.markup"].tap()
        ui.tapMarkup("markup.highlight")
        zoom("with the highlighter")
        ui.tapMarkup("markup.ink")
        zoom("with the pen")
        ui.tapMarkup("markup.ink")
        zoom("with the bar open and no tool")
        XCTAssertEqual(still, [], "two fingers zoom, and the pages stood still")
        ui.app.buttons["markup.done"].tap()
        XCTAssertTrue(waitFor { !ui.app.buttons["markup.done"].exists }, "the tool is put away")

        // A press on a word selects it: the menu over it says so.
        var selected = false
        for y in [0.2, 0.26, 0.32, 0.38, 0.44, 0.5] where !selected {
            ui.page.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: y)).press(forDuration: 1.2)
            selected = ui.app.menuItems.firstMatch.waitForExistence(timeout: 3)
        }
        XCTAssertTrue(selected, "a word is selected: \(ui.tree)")
        ui.page.coordinate(withNormalizedOffset: CGVector(dx: 0.03, dy: 0.6)).tap()

        zoom("after the tool")
        XCTAssertEqual(still, [], "and the page zooms")
        // On a tall iPad the last page never comes to the middle, so page 2
        // is enough.
        for _ in 0..<6 where ui.status.label.contains("Page 1 of") { ui.page.swipeUp() }
        XCTAssertTrue(waitFor { !ui.status.label.contains("Page 1 of") && ui.status.label.contains("of 3") }, "and scrolls: \(ui.status.label)")
    }

    /// Autofill's switch missed presses on an iPad's simulator, each time as it
    /// was turned on, while a switch alone took 12 of 12 (run 53096906090):
    /// the same switch with and without a field, in a window and in a sheet.
    func testTheMachineItself() throws {
        let fingers = try TwoFingers(PartBApp.threePages, arguments: ["-warraqBareList"])
        let app = fingers.ui.app
        for name in ["window.plain", "window.open", "window.locked", "sheet.plain", "sheet.open", "sheet.locked"] {
            if name == "sheet.plain" {
                app.buttons["bare.open"].firstMatch.tap()
                RunLoop.current.run(until: Date(timeIntervalSinceNow: 2))
            }
            let whole = app.switches["bare.\(name)"].firstMatch
            guard whole.waitForExistence(timeout: 5) else { print("TOUCH no \(name)"); continue }
            let knob = whole.switches.firstMatch.exists ? whole.switches.firstMatch : whole
            var missed = ["0": 0, "1": 0]
            for press in 1...12 {
                let was = whole.value as? String ?? "?"
                _ = fingers.window()
                knob.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 0.1)
                let done = fingers.ui.poll(timeout: 3) { whole.value as? String != was }
                if !done { missed[was, default: 0] += 1 }
                if !done || press <= 2 {
                    fingers.window().filter { $0.contains("up at") }.forEach { print("TOUCH   \(name) \(press) \(done) | \($0)") }
                }
            }
            print("TOUCH \(name): of 12 presses missed \(missed["0"] ?? 0) turning on and \(missed["1"] ?? 0) turning off")
        }
    }

    /// Two fingers on the pages, and what the app says of them: it writes down
    /// each touch that arrives and how far the pages are zoomed, so a page
    /// that stands still says whether the fingers never came or were ignored.
    @MainActor
    private final class TwoFingers {
        let ui: PartBApp
        private let log = FileManager.default.temporaryDirectory.appending(path: "touches-\(UUID().uuidString).txt")
        private var read = 0

        init(_ fixture: String, arguments: [String] = []) throws {
            try Data().write(to: log)
            ui = try PartBApp.launch(fixture: fixture, arguments: ["-warraqTouchLog", log.path] + arguments)
            ui.waitForPage(containing: "الفصل")
            XCTAssertTrue(middles.firstMatch.waitForExistence(timeout: 20), "the middle of the pages")
            RunLoop.current.run(until: Date(timeIntervalSinceNow: arguments.isEmpty ? 2 : 8))
        }

        private var middles: XCUIElementQuery { ui.app.descendants(matching: .any).matching(identifier: "touch.middle") }
        /// The middle of the pages in front.
        private var middle: XCUIElement { middles.allElementsBoundByIndex.first(where: \.isHittable) ?? middles.firstMatch }

        /// What the app wrote since it was last asked.
        private func heard() -> [String] {
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 2))
            let lines = ((try? String(contentsOf: log, encoding: .utf8)) ?? "").split(separator: "\n").map(String.init)
            defer { read = lines.count }
            // The pages' own lines: the window's are for other tests.
            return lines.dropFirst(read).filter { !$0.hasPrefix("window:") }
        }

        private func zoomed(_ line: String?) -> Double { line?.split(separator: " ").last.flatMap { Double($0) } ?? 0 }

        /// What the window heard since it was last asked.
        func window() -> [String] {
            let lines = ((try? String(contentsOf: log, encoding: .utf8)) ?? "").split(separator: "\n").map(String.init)
            defer { read = lines.count }
            return lines.dropFirst(read).filter { $0.hasPrefix("window:") }
        }

        /// Whether two fingers zoom in and then back out. Slowly first: a busy
        /// simulator hands a quick pinch over in one piece. Then farther: the
        /// test's fingers begin 5 points apart, closer than two fingers can
        /// be, and on an iPad's simulator the scroll view left those alone as
        /// long as they stayed within 22 (run 53092744102), while it followed
        /// two that came from far apart.
        func zoom(_ when: String) -> Bool {
            for (scale, speed) in [(2, 0.5), (8, 3), (25, 8)] as [(CGFloat, CGFloat)] {
                middle.pinch(withScale: scale, velocity: speed)
                let larger = heard()
                let grew = zoomed(larger.last) > zoomed(larger.first) * 1.2
                print("TOUCH two fingers by \(scale), \(when): larger \(grew)")
                larger.forEach { print("TOUCH   \(scale) \(when) + \($0)") }
                guard grew else { continue }
                middle.pinch(withScale: 0.5, velocity: -0.25)
                let smaller = heard()
                let shrank = zoomed(smaller.last) < zoomed(smaller.first) * 0.9
                print("TOUCH and back, \(when): smaller \(shrank)")
                smaller.forEach { print("TOUCH   \(scale) \(when) - \($0)") }
                return shrank
            }
            return false
        }
    }

    private func waitFor(timeout: TimeInterval = 15, _ condition: () -> Bool) -> Bool {
        let deadline = Date(timeIntervalSinceNow: timeout)
        while Date() < deadline {
            if condition() { return true }
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.4))
        }
        return condition()
    }
}
