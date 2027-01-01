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
        // Each new document made SwiftUI ask itself who has the keyboard's
        // focus while it was drawing, some two hundred times over, and once in
        // several without an end.
        let rounds = Self.roundsWritten()
        print("HOLDUPS rounds of SwiftUI's own update: \(rounds)")
        XCTAssertEqual(rounds, 0, "SwiftUI never goes round in its own update")
    }

    /// How often the app under test, the last one started, wrote "cycle
    /// detected" in its log (MainPulse.swift says where that is).
    private static func roundsWritten() -> Int {
        let folder = URL(filePath: "/tmp", directoryHint: .isDirectory)
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        func changed(_ file: URL) -> Date {
            (try? file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
        }
        let logs = files.filter { $0.lastPathComponent.hasPrefix("warraq-log-") }
        guard let newest = logs.max(by: { changed($0) < changed($1) }),
              let handle = try? FileHandle(forReadingFrom: newest) else { return -1 }
        defer { try? handle.close() }
        // Of a flood the beginning is enough.
        let text = String(decoding: (try? handle.read(upToCount: 50_000_000)) ?? Data(), as: UTF8.self)
        return text.components(separatedBy: "cycle detected").count - 1
    }
}
