import UIKit
import XCTest

/// What part B's UI tests share: launching the app in a language and
/// appearance on a corpus file copied where the app can save it, waiting
/// for the page, driving the More menu, and photographing the screen.
@MainActor
struct PartBApp {
    let app: XCUIApplication
    /// The file the app opened: a copy of a corpus file in the runner's
    /// temporary folder, which the app reads and writes on the simulator.
    let fileURL: URL?

    static let arabic = "ar"
    static let english = "en"
    static let invoice = "coretext-sfarabic-mixed-invoice"
    static let threePages = "chrome-notonaskh-justified-3pages"
    static let outlines = "variant-arabic-metadata-outlines-annots"

    private final class Marker {}

    /// A corpus file copied into a folder of its own; nil for none.
    static func copyFixture(_ name: String) throws -> URL {
        let source = try XCTUnwrap(Bundle(for: Marker.self).url(forResource: name, withExtension: "pdf"), "\(name).pdf is in the UI test bundle")
        let folder = FileManager.default.temporaryDirectory.appending(path: "partb-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let destination = folder.appending(path: "\(name).pdf")
        try FileManager.default.copyItem(at: source, to: destination)
        return destination
    }

    /// Launches on `file` (already copied) or on a fresh copy of `fixture`.
    static func launch(language: String = english, appearance: String = "light", fixture: String? = nil, file: URL? = nil, arguments: [String] = []) throws -> PartBApp {
        let app = XCUIApplication()
        app.launchArguments = [
            "-AppleLanguages", "(\(language))",
            "-AppleLocale", language == arabic ? "ar_SA" : "en_US",
            "-language", language,
            "-appearance", appearance,
        ] + arguments
        var url = file
        if url == nil, let fixture {
            url = try copyFixture(fixture)
        }
        if let url {
            app.launchArguments += ["-warraqOpen", url.path]
        }
        app.launch()
        return PartBApp(app: app, fileURL: url)
    }

    var isPad: Bool { UIDevice.current.userInterfaceIdiom == .pad }

    /// The page view, with the core's text of the page as its value.
    var page: XCUIElement { app.descendants(matching: .any).matching(identifier: "document.page").firstMatch }

    /// The accessibility tree, for a failure's message.
    var tree: String {
        String(app.debugDescription.prefix(6000))
    }

    /// Waits for the page view and for the core's text to arrive on it.
    @discardableResult
    func waitForPage(containing word: String, timeout: TimeInterval = 40) -> String {
        XCTAssertTrue(page.waitForExistence(timeout: timeout), "the page view appears: \(tree)")
        let deadline = Date(timeIntervalSinceNow: timeout)
        while Date() < deadline {
            if let value = page.value as? String, value.contains(word) { return value }
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.3))
        }
        XCTFail("the page's text never held \(word): \(page.value ?? "")")
        return page.value as? String ?? ""
    }

    /// The toolbar's state line (the front-most one, when a sheet has its own).
    var status: XCUIElement { app.staticTexts.matching(identifier: "document.status").firstMatch }

    /// Waits for the toolbar's status, or the page element's label, to
    /// hold `text` ("Page 2 of 3", "of 2").
    func waitForStatus(containing text: String, timeout: TimeInterval = 20) {
        let found = poll(timeout: timeout) {
            let element = self.status
            if element.exists, element.label.contains(text) { return true }
            let page = self.page
            return page.exists && page.label.contains(text)
        }
        XCTAssertTrue(found, "status holds \(text): \(status.exists ? status.label : "no status") \(found ? "" : tree)")
    }

    /// A button of the markup bar. The bar scrolls when it is wider than
    /// the space it has (a phone in either direction, an iPad beside the
    /// thumbnails), so the button is brought into the window before it is
    /// asked to take a tap.
    @discardableResult
    func tapMarkup(_ identifier: String) -> XCUIElement {
        settle()
        let button = app.buttons[identifier]
        let bar = app.descendants(matching: .any).matching(identifier: "markup.bar").firstMatch
        for attempt in 0..<2 {
            guard poll(timeout: attempt == 0 ? 20 : 10, { button.exists }) else {
                // The bar is gone: markup ended. Markup is a switch, so it
                // is asked for again only when the bar is really absent.
                let markup = app.buttons["document.markup"]
                if !app.buttons["markup.done"].exists, markup.exists, markup.isHittable { markup.tap() }
                continue
            }
            let screen = app.windows.firstMatch.frame
            var tries = 0
            // Off the edge (a frame outside the window), the bar is
            // scrolled — one way in Arabic and the other in English.
            while !screen.insetBy(dx: 2, dy: 0).contains(button.frame), bar.exists, tries < 8 {
                if button.frame.minX < screen.minX + 2 { bar.swipeRight() } else { bar.swipeLeft() }
                tries += 1
            }
            if poll(timeout: 10, { button.exists && button.isHittable }) { break }
        }
        XCTAssertTrue(poll(timeout: 10) { button.exists && button.isHittable }, "markup button \(identifier): \(tree)")
        button.tap()
        return button
    }

    /// A button of a tool's own bar. The bar's tools scroll inside it (Apply
    /// and Done stay beside it), so the button is dragged into the bar by as
    /// much as it is away: a swipe carries on by itself and went past it.
    func tapBar(_ identifier: String, in barIdentifier: String) {
        let button = app.buttons[identifier]
        let bar = app.descendants(matching: .any).matching(identifier: barIdentifier).firstMatch
        XCTAssertTrue(poll(timeout: 20) { button.exists }, "\(identifier) is in the bar: \(tree)")
        var moves: [String] = []
        for _ in 0..<8 {
            guard bar.exists else { break }
            let (at, room) = (button.frame, bar.frame)
            if at.minX >= room.minX + 2, at.maxX <= room.maxX - 2 { break }
            var away = at.midX - room.midX
            if abs(away) < 40 { away = away < 0 ? -40 : 40 }
            let part = min(max(away / max(room.width, 1), -0.7), 0.7) / 2
            moves.append("\(Int(at.minX))")
            bar.coordinate(withNormalizedOffset: CGVector(dx: 0.5 + part, dy: 0.5))
                .press(forDuration: 0.05, thenDragTo: bar.coordinate(withNormalizedOffset: CGVector(dx: 0.5 - part, dy: 0.5)),
                       withVelocity: .slow, thenHoldForDuration: 0.2)
        }
        if poll(timeout: 10, { button.exists && button.isHittable }) {
            button.tap()
            return
        }
        // On an iPhone the test tool says now and then that a button which
        // stands in the bar, with nothing over it, cannot be pressed. A finger
        // put there reached it each time it was tried (6 of 6, twice against
        // the tool's word, run 53134963590). So the finger is put there, and
        // what the button does is for the test to see.
        let at: CGRect = button.exists ? button.frame : .zero
        let room: CGRect = bar.exists ? bar.frame : .zero
        let covered = app.sheets.firstMatch.exists || app.alerts.firstMatch.exists
        // Apply and Done stand beside the part that scrolls.
        let scrolls = bar.buttons[identifier].exists
        let inBar = scrolls ? (at.minX >= room.minX && at.maxX <= room.maxX) : (at.minX >= room.maxX - 1 || at.maxX <= room.minX + 1)
        let there = button.exists && button.isEnabled && inBar && !covered
        XCTAssertTrue(there, "\(identifier) is in its place; it was at \(moves.joined(separator: ", ")), now \(at), bar \(room), page \(page.exists ? "\(page.frame)" : "gone"), covered \(covered): \(tree)")
        print("TYPED \(identifier) is said not to take a finger; one is put on it")
        button.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    }

    /// "Edited" in the status or on the page element, in either language.
    func waitForEdited(timeout: TimeInterval = 30) {
        let words = ["Edited", "مُعدَّل"]
        let found = poll(timeout: timeout) {
            // Asked in one question: the line can be made anew between asking
            // whether it is there and what it says (iOS 26.2, 2026-12-31).
            let says = NSPredicate(format: "identifier == 'document.status' AND (label CONTAINS %@ OR label CONTAINS %@)", words[0], words[1])
            if self.app.staticTexts.matching(says).firstMatch.exists { return true }
            let page = self.page
            return page.exists && words.contains(where: { page.label.contains($0) })
        }
        // What the screen said instead, first: a run's log keeps one line.
        let said = found ? [] : app.alerts.allElementsBoundByIndex.flatMap { $0.staticTexts.allElementsBoundByIndex.map(\.label) }
        if !found, let directory = ProcessInfo.processInfo.environment["WARRAQ_STORE_DIR"], !directory.isEmpty {
            try? FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
            try? XCUIScreen.main.screenshot().pngRepresentation
                .write(to: URL(filePath: directory).appending(path: "not-edited-\(Int(Date().timeIntervalSince1970)).png"))
        }
        XCTAssertTrue(found, "the document says edited: \(status.exists ? status.label : "no status") alerts: \(said) \(found ? "" : tree)")
    }

    /// Waits for the app's safety copy, after it was left: iOS gives an app
    /// about thirty seconds to finish then, and a busy Mac used more than the
    /// four a test gave it (2027-01-01). The app's folder lies beside the
    /// tests' own on a simulator. Answers how long it took, nil for never.
    func waitForSafetyCopy(timeout: TimeInterval = 25) -> TimeInterval? {
        let left = Date()
        let homes = URL(filePath: NSHomeDirectory()).deletingLastPathComponent()
        func there() -> Bool {
            let apps = (try? FileManager.default.contentsOfDirectory(at: homes, includingPropertiesForKeys: nil)) ?? []
            return apps.contains { home in
                let walker = FileManager.default.enumerator(at: home.appending(path: "Library/Application Support/Unsaved"), includingPropertiesForKeys: nil)
                return (walker?.allObjects as? [URL] ?? []).contains { $0.pathExtension == "pdf" }
            }
        }
        let found = poll(timeout: timeout, there)
        let took = Date().timeIntervalSince(left)
        print("TYPED safety copy after leaving: \(found ? "kept in \(String(format: "%.1f", took)) s" : "none in \(Int(timeout)) s")")
        return found ? took : nil
    }

    /// Runs `condition` every few hundred milliseconds until it holds.
    @discardableResult
    func poll(timeout: TimeInterval = 15, _ condition: () -> Bool) -> Bool {
        let deadline = Date(timeIntervalSinceNow: timeout)
        while Date() < deadline {
            if condition() { return true }
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.3))
        }
        return condition()
    }

    /// Taps a row of a list, scrolling to it when it is below the fold.
    func tapRow(_ identifier: String) {
        let row = app.buttons[identifier]
        var tries = 0
        while !row.exists, tries < 4 {
            app.swipeUp()
            tries += 1
        }
        XCTAssertTrue(row.waitForExistence(timeout: 5), "row \(identifier)")
        row.tap()
    }

    /// Waits for any sheet to finish closing: a sheet asked for while
    /// another is still on its way out does not open, and a tap on a
    /// control under a closing sheet is lost.
    func settle() {
        let sheetControls = ["sheet.done", "stamp.add", "signature.place", "goto.go", "note.add", "crop.apply", "export.share.pdf", "stamp.cancel", "signature.cancel", "sign.cancel", "protect.cancel"]
        _ = poll(timeout: 20) { sheetControls.allSatisfy { !self.app.buttons[$0].exists } }
        // A sheet's buttons leave the tree as it starts to close; the screen
        // under it takes taps again only once it has gone, and SwiftUI opens
        // the next sheet only then (on iPad the second one did not open).
        let done = app.buttons["markup.done"]
        if !poll(timeout: 20, { !done.exists || done.isHittable }) {
            // A menu still open swallows every tap through its dismiss
            // region; the Escape key closes it.
            app.typeKey(XCUIKeyboardKey.escape, modifierFlags: [])
            _ = poll(timeout: 10) { !done.exists || done.isHittable }
        }
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.5))
    }

    /// Opens the More menu and taps the item with `identifier` (or, when
    /// the menu item carries none, the one labelled `label`).
    func more(_ identifier: String, label: String? = nil) {
        settle()
        let more = app.buttons["document.more"]
        XCTAssertTrue(more.waitForExistence(timeout: 10))
        more.tap()
        var item = app.buttons[identifier]
        if !item.waitForExistence(timeout: 3), let label {
            item = app.buttons[label]
        }
        XCTAssertTrue(item.waitForExistence(timeout: 5), "menu item \(identifier)")
        item.tap()
    }

    /// Taps a control: on iPhone the bottom bar's, on iPad the More menu's.
    func viewControl(_ identifier: String, menuLabel: String) {
        settle()
        let button = app.buttons[identifier]
        if button.waitForExistence(timeout: 3), button.isHittable {
            button.tap()
        } else {
            more(identifier, label: menuLabel)
        }
    }

    /// The signature's canvas: PencilKit's view or the SwiftUI element
    /// around it, whichever accessibility exposes.
    var signatureCanvas: XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier IN %@", ["signature.pkcanvas", "signature.canvas"])).firstMatch
    }

    /// Opens the signature sheet from the markup bar at its canvas. The
    /// signature is kept (encrypted) across launches, so on a simulator that
    /// has run this before the sheet opens on the kept one, with no canvas:
    /// "Draw a new one" brings the canvas. The bar's button is asked again
    /// only when no sheet came up (it lies under an open sheet).
    func openSignatureCanvas() -> XCUIElement {
        let canvas = signatureCanvas
        let drawNew = app.buttons["signature.new"]
        for _ in 0..<2 {
            tapMarkup("markup.signature")
            if poll(timeout: 8, { canvas.exists || drawNew.exists }) { break }
        }
        if !canvas.exists, drawNew.waitForExistence(timeout: 2) {
            drawNew.tap()
        }
        return canvas
    }

    /// A drag across the page view, from and to fractions of its size.
    func drag(from: (Double, Double), to: (Double, Double), duration: TimeInterval = 0.05) {
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the page view is there to drag on: \(tree)")
        // The bars and (on iPad) the thumbnail strip move the pages as they
        // arrive: drag once the page has stopped moving.
        var last = page.frame
        _ = poll(timeout: 10) {
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.4))
            let now = self.page.frame
            defer { last = now }
            return now == last && now.width > 0
        }
        let start = page.coordinate(withNormalizedOffset: CGVector(dx: from.0, dy: from.1))
        let end = page.coordinate(withNormalizedOffset: CGVector(dx: to.0, dy: to.1))
        start.press(forDuration: duration, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.1)
    }

    /// A new phone covers the keys with a tip the first time its keyboard is
    /// up: they are there to be found, and a finger on them types nothing.
    /// (Looked for since a box "lost" the first words typed on a new phone,
    /// run 53050040904.)
    @discardableResult
    static func passKeyboardTip(_ app: XCUIApplication) -> Bool {
        let tip = app.buttons.matching(NSPredicate(format: "label IN %@", ["Continue", "متابعة"])).firstMatch
        guard tip.waitForExistence(timeout: 2), tip.isHittable else { return false }
        tip.tap()
        return true
    }

    /// The text that a field takes; the keyboard follows the app's language.
    func type(_ text: String, into identifier: String) {
        let field = app.textFields[identifier].exists ? app.textFields[identifier] : (app.secureTextFields[identifier].exists ? app.secureTextFields[identifier] : app.textViews[identifier])
        XCTAssertTrue(field.waitForExistence(timeout: 10), "field \(identifier)")
        // A field that took the keyboard by itself needs no tap, and the
        // keyboard on its way in can lie over it for a moment.
        let ready = { (field.value(forKey: "hasKeyboardFocus") as? Bool) == true }
        if !poll(timeout: 1, ready) {
            _ = poll(timeout: 10) { field.isHittable }
            field.tap()
        }
        field.typeText(text)
    }

    /// Writes the screen at half size as a JPEG into `directory`, when a
    /// directory was given (scripts/ios/build.sh gives one).
    func screenshot(_ name: String, in directory: String?) throws {
        guard let directory, !directory.isEmpty else { return }
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.6))
        let image = XCUIScreen.main.screenshot().image
        let size = CGSize(width: image.size.width / 2, height: image.size.height / 2)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let small = UIGraphicsImageRenderer(size: size, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }
        let data = try XCTUnwrap(small.jpegData(compressionQuality: 0.72))
        let folder = URL(filePath: directory, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try data.write(to: folder.appending(path: "\(name).jpg"), options: .atomic)
    }

    static var screenshotDirectory: String? {
        let directory = ProcessInfo.processInfo.environment["WARRAQ_SCREENSHOT_DIR"]
        return directory?.isEmpty == false ? directory : nil
    }

    static var deviceSlug: String {
        ProcessInfo.processInfo.environment["WARRAQ_DEVICE_SLUG"] ?? (UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone")
    }
}
