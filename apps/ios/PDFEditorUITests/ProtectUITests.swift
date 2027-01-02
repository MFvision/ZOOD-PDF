import XCTest

/// Protecting, through the interface: set a password, save, reopen — the
/// prompt appears, a wrong password is refused, the right one opens the
/// pages — then remove it.
@MainActor
final class ProtectUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    func testSetAPasswordSaveReopenAndRemoveIt() throws {
        var ui = try PartBApp.launch(fixture: PartBApp.invoice)
        ui.waitForPage(containing: "فاتورة")
        ui.more("document.protect", label: "Protect…")
        ui.type("1234", into: "protect.password")
        ui.type("1234", into: "protect.confirm")
        // Under the permissions, and on an iPad under the keyboard too.
        let set = ui.app.buttons["protect.set"]
        XCTAssertTrue(ui.bringUp(set), "the button that sets it: \(ui.tree)")
        set.tap()
        ui.waitForEdited()
        let save = ui.app.buttons["document.save"]
        XCTAssertTrue(save.waitForExistence(timeout: 10))
        save.tap()
        let deadline = Date(timeIntervalSinceNow: 20)
        while ui.app.buttons["document.save"].exists, Date() < deadline {
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.3))
        }

        let file = try XCTUnwrap(ui.fileURL)
        ui = try PartBApp.launch(file: file)
        let field = ui.app.secureTextFields["document.password"]
        XCTAssertTrue(field.waitForExistence(timeout: 30), "the saved file asks for its password")
        field.tap()
        field.typeText("wrong")
        ui.app.buttons["document.password.open"].tap()
        let hint = ui.app.staticTexts.matching(identifier: "document.password.hint").firstMatch
        let refused = ui.poll(timeout: 40) { hint.exists && hint.label.contains("not right") }
        XCTAssertTrue(refused, "a wrong password is refused: \(hint.exists ? hint.label : "no hint") \(refused ? "" : ui.tree)")
        let again = ui.app.secureTextFields["document.password"]
        again.tap()
        again.typeText("1234")
        ui.app.buttons["document.password.open"].tap()
        ui.waitForPage(containing: "فاتورة")

        // Off again.
        ui.more("document.protect", label: "Protect…")
        // The last row of the sheet, under the permissions: below the fold.
        let remove = ui.app.buttons["protect.remove"]
        XCTAssertTrue(ui.bringUp(remove), "the way to take the password off: \(ui.tree)")
        remove.tap()
        ui.waitForEdited()
        ui.more("document.protect", label: "Protect…")
        XCTAssertTrue(ui.bringUp(ui.app.buttons["protect.set"]), "the sheet is there: \(ui.tree)")
        XCTAssertFalse(ui.app.staticTexts["protect.status"].exists, "no longer protected")
        XCTAssertFalse(ui.app.buttons["protect.remove"].exists, "nothing to take off")
        ui.app.buttons["sheet.done"].tap()
    }
}
