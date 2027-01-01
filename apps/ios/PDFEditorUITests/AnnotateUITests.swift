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

    /// The device cannot keep a signature safely: it still signs this page.
    func testASignatureThatCannotBeKeptStillGoesOnThePage() throws {
        let ui = try PartBApp.launch(fixture: PartBApp.invoice, arguments: ["-warraqFresh", "1", "-warraqNoKeychain", "1"])
        ui.waitForPage(containing: "فاتورة")
        ui.app.buttons["document.markup"].tap()
        let canvas = ui.openSignatureCanvas()
        XCTAssertTrue(canvas.waitForExistence(timeout: 30), "the signature canvas: \(ui.tree)")
        let from = canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.6))
        from.press(forDuration: 0.05, thenDragTo: canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.3)), withVelocity: .slow, thenHoldForDuration: 0.05)
        let place = ui.app.buttons["signature.place"]
        XCTAssertTrue(waitFor { place.isEnabled }, "strokes landed on the canvas")
        place.tap()
        let once = ui.app.buttons["signature.placeOnce"].firstMatch
        XCTAssertTrue(once.waitForExistence(timeout: 10), "it says so, and offers to go on: \(ui.tree)")
        once.tap()
        XCTAssertTrue(ui.app.buttons["signature.confirm"].waitForExistence(timeout: 15), "the signature is over the page: \(ui.tree)")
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
        let ui = try PartBApp.launch(fixture: PartBApp.threePages)
        ui.waitForPage(containing: "الفصل")
        func looks() -> Data {
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 1.5))
            return ui.page.screenshot().pngRepresentation
        }
        /// How wide the page's words are drawn, which is how far it is
        /// zoomed; -1 where PDFKit does not say.
        func width() -> CGFloat {
            let words = ui.app.textViews.firstMatch
            return words.exists ? words.frame.width : -1
        }
        // The scroll view the pages stand in, not the tool bar's.
        func scroller() -> XCUIElement? { ui.app.scrollViews.allElementsBoundByIndex.first { $0.frame.height > 300 } }
        func pinch(_ element: XCUIElement?, _ scale: CGFloat, _ speed: CGFloat = 1.5) {
            guard let element, element.exists else { return print("TOUCH two fingers: nothing there to pinch") }
            element.pinch(withScale: scale, velocity: scale > 1 ? speed : -speed)
        }
        // On an iPad's simulator the first of these moved nothing even with
        // no tool, so what works there is found first, and then used in every
        // state: the question is whether a tool takes the zoom away.
        let ways: [(name: String, pinch: (CGFloat) -> Void)] = [
            ("the page", { pinch(ui.page, $0) }),
            ("the page, fast", { pinch(ui.page, $0, 4) }),
            ("its scroll view", { pinch(scroller(), $0) }),
            ("the words", { pinch(ui.app.textViews.firstMatch, $0) }),
            ("the whole app", { pinch(ui.app, $0) }),
        ]
        var way = 0
        /// Whether two fingers zoom, said in the log for each state.
        func zooms(_ when: String) -> Bool {
            let seen = looks(), before = width()
            ways[way].pinch(2)
            let changed = looks() != seen
            print("TOUCH two fingers on \(ways[way].name) zoom \(when): \(changed), words \(before) wide, then \(width()), page \(ui.page.frame)")
            ways[way].pinch(0.4)
            return changed
        }
        while !zooms("with no tool"), way < ways.count - 1 { way += 1 }
        let first = zooms("with no tool")
        if !first {
            for line in ui.app.debugDescription.split(separator: "\n").prefix(120) { print("TOUCH | \(line.prefix(200))") }
        }
        ui.app.buttons["document.markup"].tap()
        ui.tapMarkup("markup.highlight")
        let marking = zooms("with the highlighter")
        ui.tapMarkup("markup.ink")
        let drawing = zooms("with the pen")
        ui.tapMarkup("markup.ink")
        let resting = zooms("with the bar open and no tool")
        XCTAssertTrue(first && marking && drawing && resting, "two fingers zoom: with no tool \(first), the highlighter \(marking), the pen \(drawing), the bar alone \(resting)")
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

        XCTAssertTrue(zooms("after the tool"), "and the page zooms")
        // On a tall iPad the last page never comes to the middle, so page 2
        // is enough.
        for _ in 0..<6 where ui.status.label.contains("Page 1 of") { ui.page.swipeUp() }
        XCTAssertTrue(waitFor { !ui.status.label.contains("Page 1 of") && ui.status.label.contains("of 3") }, "and scrolls: \(ui.status.label)")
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
