import XCTest

/// Right after "Place here" an iPad once stopped answering for so long that
/// the test asking it gave up (run 53087769517, 2027-01-01, one start in
/// several). The asking itself runs on the app's own thread, so it cannot
/// tell a stopped app from a slow question. This test places signatures one
/// after another, asks the app nothing for a while after each, and then reads
/// what the app wrote down about itself (`-warraqHoldups`, DebugLaunch.swift).
@MainActor
final class SignatureHoldUITests: XCTestCase {
    func testTheAppAnswersAfterEachSignature() throws {
        continueAfterFailure = false
        let holdups = FileManager.default.temporaryDirectory.appending(path: "signature-\(UUID().uuidString).txt")
        addTeardownBlock {
            let held = (try? String(contentsOf: holdups, encoding: .utf8)) ?? "none"
            print("HOLDUPS signatures: \(held.replacingOccurrences(of: "\n", with: "; "))")
        }
        let ui = try PartBApp.launch(fixture: PartBApp.threePages, arguments: ["-warraqHoldups", holdups.path])
        XCTAssertTrue(ui.page.waitForExistence(timeout: 120))
        for time in 1 ... 5 {
            if !ui.app.buttons["markup.done"].exists { ui.app.buttons["document.markup"].tap() }
            let canvas = ui.openSignatureCanvas()
            XCTAssertTrue(canvas.waitForExistence(timeout: 30), "the signature canvas, time \(time)")
            let a = canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.6))
            let b = canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.35))
            a.press(forDuration: 0.05, thenDragTo: b, withVelocity: .slow, thenHoldForDuration: 0.05)
            let place = ui.app.buttons["signature.place"]
            XCTAssertTrue(ui.poll { place.isEnabled }, "the line landed on the canvas, time \(time)")
            place.tap()
            // An unsigned test build has no keychain to keep it in.
            let once = ui.app.buttons["signature.placeOnce"].firstMatch
            if once.waitForExistence(timeout: 6) { once.tap() }
            let confirm = ui.app.buttons["signature.confirm"]
            XCTAssertTrue(confirm.waitForExistence(timeout: 20), "the signature floats over the page, time \(time)")
            let before = (try? String(contentsOf: holdups, encoding: .utf8))?.count ?? 0
            confirm.tap()
            // Nothing is asked of the app: what it is busy with is its own.
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 12))
            let held = String(((try? String(contentsOf: holdups, encoding: .utf8)) ?? "").dropFirst(before))
            XCTAssertFalse(held.contains("still held"), "the app stopped for seven seconds or more after signature \(time): \(held)")
            XCTAssertFalse(confirm.exists, "the signature is on the page, time \(time)")
        }
        ui.waitForEdited()
    }
}
