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
/// as the app was busy when the finger landed: without `SwitchTaps` 13 of
/// these 16 presses did nothing there (run 53122389617).
@MainActor
final class SwitchUITests: XCTestCase {
    func testEveryQuickPressOnScansOnlyCounts() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = [
            "-AppleLanguages", "(en)", "-AppleLocale", "en_US", "-language", "en",
            "-appearance", "light", "-warraqFresh", "1",
            "-warraqImport", try XCTUnwrap(Bundle(for: SwitchUITests.self).resourceURL).path,
        ]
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
        let missed = SwitchPresses.missed(of: 16, on: scansOnly, knob: scansOnly.switches.firstMatch)
        XCTAssertEqual(missed, [], "every press turns the switch")
    }

    /// Somebody flicks through Settings and stops the list with a finger that
    /// happens to land on a switch: nothing turns. The languages of text
    /// recognition are a long run of switches, each at the same place across.
    /// The app writes down what each such finger met and what the switch did.
    func testAFingerThatStopsAGlidingListTurnsNoSwitch() throws {
        continueAfterFailure = false
        let log = FileManager.default.temporaryDirectory.appending(path: "switches-\(UUID().uuidString).txt")
        try Data().write(to: log)
        let app = XCUIApplication()
        app.launchArguments = [
            "-AppleLanguages", "(en)", "-AppleLocale", "en_US", "-language", "en",
            "-appearance", "light", "-warraqFresh", "1", "-warraqTouchLog", log.path,
        ]
        app.launch()
        app.homeSettingsCard().tap()
        let form = app.descendants(matching: .any)["settings.form"].firstMatch
        XCTAssertTrue(form.waitForExistence(timeout: 15), "Settings are open")
        let languages = app.switches.matching(NSPredicate(format: "identifier BEGINSWITH 'settings.ocr.'"))
        for _ in 0..<8 where languages.count < 4 { form.swipeUp() }
        XCTAssertGreaterThan(languages.count, 3, "the languages are in sight")
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 2))

        let knob = languages.element(boundBy: 1).switches.firstMatch
        let across = knob.exists ? knob.frame.midX : languages.element(boundBy: 1).frame.maxX - 45
        let list = form.frame
        var (met, turned) = (0, [String]())
        for flick in 0..<20 where met < 6 {
            let up = flick.isMultiple(of: 2)
            let (from, to) = (list.minY + list.height * (up ? 0.7 : 0.35), list.minY + list.height * (up ? 0.35 : 0.7))
            let left = list.minX + list.width * 0.3
            // The flick, then the finger a moment later while the list glides.
            let moves = (0...6).map { Fingers.Point(at: CGPoint(x: left, y: from + (to - from) * CGFloat($0) / 6), when: Double($0) * 0.016) }
            let down = 0.3 + Double(flick % 5) * 0.07
            let spot = CGPoint(x: across, y: list.minY + list.height * (0.4 + 0.05 * CGFloat(flick % 4)))
            try Fingers.play([moves, [.init(at: spot, when: down), .init(at: spot, when: down + 0.07)]])
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 3))
            let lines = try String(contentsOf: log, encoding: .utf8).split(separator: "\n").map(String.init)
            try Data().write(to: log)
            lines.forEach { print("TOUCH flick \(flick): \($0)") }
            guard lines.contains(where: { $0.hasPrefix("down on a switch, gliding") }) else { continue }
            met += 1
            if lines.contains("the switch turned") { turned.append("flick \(flick)") }
        }
        print("TOUCH a gliding list: \(met) fingers met a switch, \(turned.count) turned it")
        XCTAssertGreaterThan(met, 2, "fingers landed on switches while the list glided")
        XCTAssertEqual(turned, [], "a finger that stops the list presses nothing")
    }
}

/// Fingers whose every moment the test sets. XCTest's own touches wait until
/// the app is at rest, so none of them can land on a list that still glides.
/// This is how WebDriverAgent and Maestro play theirs; in tests only.
@MainActor
private enum Fingers {
    struct Point {
        let at: CGPoint
        let when: Double
    }

    struct Unavailable: Error {}

    private typealias Alloc = @convention(c) (AnyClass, Selector) -> Unmanaged<NSObject>
    private typealias InitRecord = @convention(c) (NSObject, Selector, NSString, Int) -> Unmanaged<NSObject>
    private typealias InitFinger = @convention(c) (NSObject, Selector, CGPoint, Double) -> Unmanaged<NSObject>
    private typealias Move = @convention(c) (NSObject, Selector, CGPoint, Double) -> Void
    private typealias Lift = @convention(c) (NSObject, Selector, Double) -> Void
    private typealias Play = @convention(c) (NSObject, Selector, UnsafeMutableRawPointer?) -> Bool

    /// Each finger by its points, the one that lands first first. It lifts
    /// where and when its last point says.
    static func play(_ fingers: [[Point]]) throws {
        let record = try make("XCSynthesizedEventRecord")
        let named = NSSelectorFromString("initWithName:interfaceOrientation:")
        let event = unsafeBitCast(record.method(for: named), to: InitRecord.self)(record, named, "fingers", 1).takeRetainedValue()
        for finger in fingers {
            guard let first = finger.first, let last = finger.last else { continue }
            let path = try make("XCPointerEventPath")
            let down = NSSelectorFromString("initForTouchAtPoint:offset:")
            let touch = unsafeBitCast(path.method(for: down), to: InitFinger.self)(path, down, first.at, first.when).takeRetainedValue()
            let move = NSSelectorFromString("moveToPoint:atOffset:")
            for point in finger.dropFirst() {
                unsafeBitCast(touch.method(for: move), to: Move.self)(touch, move, point.at, point.when)
            }
            let lift = NSSelectorFromString("liftUpAtOffset:")
            unsafeBitCast(touch.method(for: lift), to: Lift.self)(touch, lift, last.when + 0.005)
            _ = event.perform(NSSelectorFromString("addPointerEventPath:"), with: touch)
        }
        let play = NSSelectorFromString("synthesizeWithError:")
        guard event.responds(to: play) else { throw Unavailable() }
        guard unsafeBitCast(event.method(for: play), to: Play.self)(event, play, nil) else { throw Unavailable() }
    }

    /// Made and not yet set up: what sets it up takes it over.
    private static func make(_ name: String) throws -> NSObject {
        guard let type: AnyClass = NSClassFromString(name), let meta = object_getClass(type) else { throw Unavailable() }
        let alloc = NSSelectorFromString("alloc")
        guard let code = class_getMethodImplementation(meta, alloc) else { throw Unavailable() }
        return unsafeBitCast(code, to: Alloc.self)(type, alloc).takeUnretainedValue()
    }
}
