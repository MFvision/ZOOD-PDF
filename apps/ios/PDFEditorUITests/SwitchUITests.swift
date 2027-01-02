import notify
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
            let spot = CGPoint(x: across, y: list.minY + list.height * (0.4 + 0.05 * CGFloat(flick % 4)))
            let tap = try TapInAGlide(at: spot, after: Double(flick % 5) * 0.1)
            tap.waitForTheGlide()
            if flick.isMultiple(of: 2) { form.swipeUp(velocity: .fast) } else { form.swipeDown(velocity: .fast) }
            let played = XCTWaiter().wait(for: [tap.played], timeout: 5) == .completed
            tap.stop()
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 2))
            let lines = try String(contentsOf: log, encoding: .utf8).split(separator: "\n").map(String.init)
            try Data().write(to: log)
            print("TOUCH flick \(flick): \(played ? "the tap was played" : "no glide was told of") \(tap.came)")
            lines.forEach { print("TOUCH flick \(flick): \($0)") }
            guard lines.contains(where: { $0.contains(" a switch, gliding") }) else { continue }
            met += 1
            if lines.contains("the switch turned") { turned.append("flick \(flick)") }
        }
        print("TOUCH a gliding list: \(met) fingers met a switch, \(turned.count) turned it")
        XCTAssertGreaterThan(met, 2, "fingers landed on switches while the list glided")
        XCTAssertEqual(turned, [], "a finger that stops the list presses nothing")
    }
}

/// A tap that lands while a list glides. XCTest's own touches wait until the
/// app is at rest, and a flick and a tap played as one record came in a burst
/// that scrolled nothing (run 53128678519). So XCTest flicks, the app says
/// when its list begins to glide, and this plays the tap from a queue of its
/// own, the way XCTest plays its touches. In tests only.
private final class TapInAGlide: @unchecked Sendable {
    struct Unavailable: Error {}

    private typealias Alloc = @convention(c) (AnyClass, Selector) -> Unmanaged<NSObject>
    private typealias InitRecord = @convention(c) (NSObject, Selector, NSString, Int) -> Unmanaged<NSObject>
    private typealias InitFinger = @convention(c) (NSObject, Selector, CGPoint, Double) -> Unmanaged<NSObject>
    private typealias Lift = @convention(c) (NSObject, Selector, Double) -> Void
    private typealias Answer = @convention(block) (Bool, NSError?) -> Void
    private typealias Play = @convention(c) (NSObject, Selector, NSObject, @escaping Answer) -> Void
    private static let play = NSSelectorFromString("synthesizeEvent:completion:")

    let played = XCTestExpectation(description: "the tap was played")
    private let record: NSObject
    private let player: NSObject
    private let after: Double
    private let queue = DispatchQueue(label: "tap in a glide", qos: .userInteractive)
    // All below is used on the queue alone.
    private var token: Int32 = 0
    private var glides: TimeInterval?
    private var tries = 0
    private var said = ""

    /// Lands `after` seconds into the glide, for as long as a quick tap.
    @MainActor
    init(at spot: CGPoint, after: Double) throws {
        guard let player = (XCUIDevice.shared as NSObject).value(forKey: "eventSynthesizer") as? NSObject,
              player.responds(to: Self.play) else { throw Unavailable() }
        let blank = try Self.make("XCSynthesizedEventRecord")
        let named = NSSelectorFromString("initWithName:interfaceOrientation:")
        let record = unsafeBitCast(blank.method(for: named), to: InitRecord.self)(blank, named, "tap", 1).takeRetainedValue()
        let path = try Self.make("XCPointerEventPath")
        let down = NSSelectorFromString("initForTouchAtPoint:offset:")
        let finger = unsafeBitCast(path.method(for: down), to: InitFinger.self)(path, down, spot, 0).takeRetainedValue()
        let lift = NSSelectorFromString("liftUpAtOffset:")
        unsafeBitCast(finger.method(for: lift), to: Lift.self)(finger, lift, 0.07)
        _ = record.perform(NSSelectorFromString("addPointerEventPath:"), with: finger)
        self.record = record
        self.player = player
        self.after = after
    }

    /// Waits for the app to say that its list glides, and taps then.
    func waitForTheGlide() {
        queue.sync {
            _ = notify_register_dispatch("app.warraq.glide", &token, queue) { [weak self] _ in
                guard let self, glides == nil else { return }
                glides = ProcessInfo.processInfo.systemUptime
                queue.asyncAfter(deadline: .now() + after) { self.tap() }
            }
        }
    }

    func stop() {
        queue.sync { _ = notify_cancel(token) }
    }

    /// When the tap was taken, and after how many tries.
    var came: String { queue.sync { said } }

    /// XCTest holds on to its flick for a moment after the finger is gone and
    /// refuses every other touch until then, so it is asked again.
    private func tap() {
        tries += 1
        let since = ProcessInfo.processInfo.systemUptime - (glides ?? 0)
        unsafeBitCast(player.method(for: Self.play), to: Play.self)(player, Self.play, record) { [self] _, error in
            let why = error?.localizedDescription
            queue.async { [self] in
                if why != nil, since < 1.5 {
                    queue.asyncAfter(deadline: .now() + 0.02) { self.tap() }
                    return
                }
                said = "\(Int(since * 1000)) ms into the glide, try \(tries)\(why.map { ", refused: \($0)" } ?? "")"
                played.fulfill()
            }
        }
    }

    /// Made and not yet set up: what sets it up takes it over.
    private static func make(_ name: String) throws -> NSObject {
        guard let type: AnyClass = NSClassFromString(name), let meta = object_getClass(type) else { throw Unavailable() }
        let alloc = NSSelectorFromString("alloc")
        guard let code = class_getMethodImplementation(meta, alloc) else { throw Unavailable() }
        return unsafeBitCast(code, to: Alloc.self)(type, alloc).takeUnretainedValue()
    }
}
