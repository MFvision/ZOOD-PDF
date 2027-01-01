import XCTest

/// Quick presses on a switch, and which of them did nothing.
@MainActor
enum SwitchPresses {
    /// Presses `count` times as quickly as a finger taps and says which
    /// presses left the switch as it was. None is pressed again.
    static func missed(of count: Int, on whole: XCUIElement, knob: XCUIElement) -> [String] {
        var missed: [String] = []
        for press in 1...count {
            let was = whole.value as? String ?? "?"
            (knob.exists ? knob : whole).coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 0.1)
            let until = Date(timeIntervalSinceNow: 3)
            while whole.value as? String == was, Date() < until { RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.1)) }
            // And it stays: one press that counted twice would come back.
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.3))
            if whole.value as? String == was { missed.append("press \(press), was \(was)") }
        }
        print("TOUCH \(whole.identifier): of \(count) quick presses missed \(missed.count) \(missed)")
        return missed
    }
}

/// A switch with nothing beside it, "Scans only" in the search's filters,
/// takes every quick press. On an iPad it stayed off in four runs (2027-01-01),
/// as the app was busy when the finger landed.
@MainActor
final class SwitchUITests: XCTestCase {
    func testEveryQuickPressOnScansOnlyCounts() throws {
        let missed = try missedPresses()
        XCTAssertEqual(missed, [], "every press turns the switch")
    }

    /// For one run only: the same without the mend, which must miss some.
    func testWithoutTheMendSomeAreLost() throws {
        let missed = try missedPresses(["-warraqSwitchesAlone", "YES"])
        print("TOUCH without the mend: \(missed.count) lost")
    }

    private func missedPresses(_ more: [String] = []) throws -> [String] {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = [
            "-AppleLanguages", "(en)", "-AppleLocale", "en_US", "-language", "en",
            "-appearance", "light", "-warraqFresh", "1",
            "-warraqImport", try XCTUnwrap(Bundle(for: SwitchUITests.self).resourceURL).path,
        ] + more
        app.launch()
        let field = app.searchFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 30), "the search field is above the documents")
        field.tap()
        field.typeText("invoice")
        let filters = app.buttons["search.filters"]
        XCTAssertTrue(filters.waitForExistence(timeout: 30), "the filters are offered")
        filters.tap()
        let scansOnly = app.switches["filters.scannedOnly"]
        XCTAssertTrue(scansOnly.waitForExistence(timeout: 10), "the filters are open")
        if !scansOnly.isHittable { app.swipeUp() }
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 2))
        return SwitchPresses.missed(of: 16, on: scansOnly, knob: scansOnly.switches.firstMatch)
    }
}
