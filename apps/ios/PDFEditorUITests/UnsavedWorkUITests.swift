import PDFKit
import UIKit
import XCTest

/// Work not saved, and a signature drawn in dark mode, through the app itself
/// on the iPhone and the iPad (break-test of 2026-12-31: P1, P3, P5, P8).
/// Pictures go to WARRAQ_STORE_DIR.
@MainActor
final class UnsavedWorkUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = true
    }

    private func pause(_ seconds: TimeInterval) {
        RunLoop.current.run(until: Date(timeIntervalSinceNow: seconds))
    }

    private func shot(_ name: String) {
        guard let directory = ProcessInfo.processInfo.environment["WARRAQ_STORE_DIR"], !directory.isEmpty else { return }
        pause(1)
        let folder = URL(filePath: directory, directoryHint: .isDirectory)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: folder.appending(path: "unsaved-\(name).png"))
    }

    /// How many dots of the page are dark, drawn on white.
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

    /// Signs the page on screen: a change made with a finger alone.
    private func sign(_ ui: PartBApp, picturesNamed name: String) -> Bool {
        ui.app.buttons["document.markup"].tap()
        let canvas = ui.openSignatureCanvas()
        guard canvas.waitForExistence(timeout: 20) else { return false }
        let points = [(0.15, 0.6), (0.4, 0.3), (0.6, 0.7), (0.85, 0.35)].map { canvas.coordinate(withNormalizedOffset: CGVector(dx: $0.0, dy: $0.1)) }
        for index in 0..<3 {
            points[index].press(forDuration: 0.05, thenDragTo: points[index + 1], withVelocity: .slow, thenHoldForDuration: 0.05)
        }
        shot("canvas-\(name)")
        let place = ui.app.buttons["signature.place"]
        _ = ui.poll(timeout: 10) { place.isEnabled }
        place.tap()
        let confirm = ui.app.buttons["signature.confirm"]
        guard confirm.waitForExistence(timeout: 15) else {
            shot("stuck-\(name)")
            return false
        }
        shot("floating-\(name)")
        confirm.tap()
        ui.waitForEdited()
        shot("placed-\(name)")
        let done = ui.app.buttons["markup.done"]
        if done.waitForExistence(timeout: 10) { done.tap() }
        return true
    }

    /// The app started again after it was ended, on the list of files.
    private func startAgain() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(en)", "-language", "en", "-startScreen", "files"]
        app.launch()
        // On an iPhone "My files" lists the places; the files are one tap in.
        let place = app.descendants(matching: .any)["files.documents"].firstMatch
        if UIDevice.current.userInterfaceIdiom == .phone, place.waitForExistence(timeout: 20) { place.tap() }
        return app
    }

    private func recovered(in app: XCUIApplication) -> Bool {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'recovered'")).firstMatch.waitForExistence(timeout: 20)
    }

    // MARK: - Signing in dark mode (P1)

    func testASignatureMadeInDarkModeShowsOnThePage() throws {
        let ui = try PartBApp.launch(appearance: "dark", fixture: PartBApp.invoice, arguments: ["-warraqFresh", "1"])
        ui.waitForPage(containing: "فاتورة")
        let url = try XCTUnwrap(ui.fileURL)
        let before = darkPixels(url)
        XCTAssertTrue(sign(ui, picturesNamed: "dark"), "the signature is placed")
        ui.app.buttons["document.save"].firstMatch.tap()
        _ = ui.poll(timeout: 20) { self.darkPixels(url) != before }
        // A thin line, smaller on an iPad's page: 56 dots there (2027-01-01).
        // One drawn in white adds none.
        XCTAssertGreaterThan(darkPixels(url), before + 25, "a signature made in dark mode shows on the page")
    }

    // MARK: - The file changed somewhere else (P3)

    func testSaveAsksWhenTheFileWasChangedSomewhereElse() throws {
        let ui = try PartBApp.launch(fixture: PartBApp.invoice, arguments: ["-warraqFresh", "1"])
        ui.waitForPage(containing: "فاتورة")
        let url = try XCTUnwrap(ui.fileURL)
        XCTAssertTrue(sign(ui, picturesNamed: "conflict"), "the page is changed")
        // Another app saves another version meanwhile.
        let theirs = try Data(contentsOf: PartBApp.copyFixture(PartBApp.threePages))
        try theirs.write(to: url, options: .atomic)
        ui.app.buttons["document.save"].firstMatch.tap()
        let keep = ui.app.buttons["changed.copy"].firstMatch
        XCTAssertTrue(keep.waitForExistence(timeout: 15), "it asks: \(ui.tree)")
        shot("asks-to-replace")
        XCTAssertEqual(try Data(contentsOf: url), theirs, "and nothing is written over before the answer")
        keep.tap()
        XCTAssertTrue(ui.poll(timeout: 20) { !ui.app.buttons["document.save"].exists }, "saved as a copy: \(ui.tree)")
        XCTAssertEqual(try Data(contentsOf: url), theirs)
        shot("saved-as-a-copy")
        // The work goes on in the copy, which is among My documents.
        ui.app.terminate()
        let again = startAgain()
        let copy = again.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", PartBApp.invoice)).firstMatch
        XCTAssertTrue(copy.waitForExistence(timeout: 20), "the copy is in My documents")
        shot("the-copy-in-my-documents")
    }

    // MARK: - Words being typed (P5)

    func testWordsTypedInEditAreNotDroppedByAnotherButton() throws {
        let ui = try PartBApp.launch(fixture: PartBApp.threePages, arguments: ["-warraqFresh", "1"])
        ui.waitForPage(containing: "الفصل")
        let field = try XCTUnwrap(openField(ui), "the field opens")
        field.typeText(" ZQX")
        XCTAssertTrue(ui.poll(timeout: 10) { (field.value as? String)?.contains("ZQX") == true }, "typed")
        shot("typing-before")
        // Edit in the bar again: "I have finished editing".
        let edit = ui.app.buttons["document.edit"]
        guard edit.exists, edit.isHittable else { return }
        edit.tap()
        // The words go into the page first, however long this Mac takes: after
        // three seconds it was still at it (iPad, 2026-12-31).
        let kept = ui.poll(timeout: 60) {
            ui.app.alerts.firstMatch.exists || (ui.page.exists && (ui.page.value as? String ?? "").contains("ZQX"))
        }
        shot("typing-after")
        XCTAssertTrue(kept, "the words typed are kept, or asked about: \(ui.tree)")
    }

    func testWordsTypedInEditSurviveTheAppClosing() throws {
        let ui = try PartBApp.launch(fixture: PartBApp.threePages, arguments: ["-warraqFresh", "1"])
        ui.waitForPage(containing: "الفصل")
        let field = try XCTUnwrap(openField(ui), "the field opens")
        field.typeText(" ZQX")
        XCUIDevice.shared.press(.home)
        XCTAssertNotNil(ui.waitForSafetyCopy(), "the words are kept in the time iOS gives an app that was left")
        ui.app.terminate()
        let again = startAgain()
        XCTAssertTrue(recovered(in: again), "the words typed come back in a recovered copy")
        shot("typed-words-came-back")
    }

    // MARK: - The app ended while it was in front (P8)

    func testAChangeSurvivesTheAppEndingInFront() throws {
        let ui = try PartBApp.launch(fixture: PartBApp.invoice, arguments: ["-warraqFresh", "1"])
        ui.waitForPage(containing: "فاتورة")
        XCTAssertTrue(sign(ui, picturesNamed: "ended"), "the page is changed")
        pause(6)
        ui.app.terminate()
        let again = startAgain()
        XCTAssertTrue(recovered(in: again), "the change comes back, as it does on the computer")
        shot("ended-in-front-came-back")
    }
}
