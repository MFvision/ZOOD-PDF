import UIKit
import XCTest

/// What the tests of Settings and of the app lock share.
@MainActor
class SettingsTestCase: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    func launch(language: String = "en", extra: [String] = [], importCorpus: Bool = false) throws -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = [
            "-AppleLanguages", "(\(language))",
            "-AppleLocale", language == "ar" ? "ar_SA" : "en_US",
            "-language", language,
            "-appearance", "light",
            "-warraqFresh", "1",
        ] + extra
        if importCorpus {
            app.launchArguments += ["-warraqImport", try XCTUnwrap(Bundle(for: SettingsUITests.self).resourceURL).path]
        }
        app.launch()
        return app
    }

    func openSettings(in app: XCUIApplication) {
        let card = app.homeSettingsCard()
        // Home's cards move down as files that have just come are listed above
        // them: pressed once the card stands still (iPad, run 53095007260).
        var place = CGRect.null
        for _ in 0..<20 where card.frame != place {
            place = card.frame
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.5))
        }
        card.tap()
        let open = app.otherElements["settings.form"].waitForExistence(timeout: 20) || app.collectionViews.firstMatch.waitForExistence(timeout: 10)
        XCTAssertTrue(open, "Settings opens; its card was pressed at \(place), now \(card.exists ? "\(card.frame), in reach \(card.isHittable)" : "gone")")
    }

    /// The lock turned on in Settings, which is left open.
    func turnTheLockOn(in app: XCUIApplication) {
        openSettings(in: app)
        let lock = app.switches["settings.appLock"]
        scrollTo(lock, in: app)
        XCTAssertTrue(lock.waitForExistence(timeout: 10))
        if lock.switches.firstMatch.exists { lock.switches.firstMatch.tap() } else { lock.tap() }
        let on = NSPredicate(format: "value == '1'")
        expectation(for: on, evaluatedWith: lock)
        waitForExpectations(timeout: 10)
    }

    /// Out to the Home Screen and back in.
    func leaveAndComeBack(_ app: XCUIApplication) {
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 20) || app.wait(for: .runningBackgroundSuspended, timeout: 10), "the app was left")
        app.activate()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20))
    }

    /// Scrolls the Settings form until `element` is there (its lower
    /// sections are not built until they come into view). The form is a
    /// collection view inside the sheet: it is what scrolls, not the app.
    func scrollTo(_ element: XCUIElement, in app: XCUIApplication) {
        let form = app.collectionViews.firstMatch.exists ? app.collectionViews.firstMatch : app
        for _ in 0..<8 where !element.exists {
            form.swipeUp()
        }
    }
}

/// Settings through the interface: the switches and pickers keep what is
/// chosen across a relaunch; "Delete everything" empties the Library; the
/// app lock asks for Face ID and unlocks on a match (the match is posted by
/// the build script through `simctl`, which enrols a face first).
@MainActor
final class SettingsUITests: SettingsTestCase {
    func testTheScanModeAndOCRLanguagesAreKeptAcrossALaunch() throws {
        var app = try launch(extra: ["-scanMode", "color", "-ocrLanguages", "(ar, en)"])
        openSettings(in: app)
        let mode = app.descendants(matching: .any)["settings.scanColorMode"].firstMatch
        scrollTo(mode, in: app)
        XCTAssertTrue(mode.waitForExistence(timeout: 10), "the scan mode picker is there")
        mode.tap()
        let grey = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Grey'")).firstMatch
        XCTAssertTrue(grey.waitForExistence(timeout: 10))
        grey.tap()
        // The OCR languages are the scanner's own section and its own tests;
        // this one checks that the list is there and that the scan mode below
        // survives a relaunch.
        let english = app.switches.matching(NSPredicate(format: "identifier BEGINSWITH 'settings.ocr.'")).firstMatch
        scrollTo(english, in: app)
        XCTAssertTrue(english.waitForExistence(timeout: 5), "the device's recognition languages are listed")
        app.buttons["sheet.done"].tap()
        app.terminate()

        app = try launch()
        openSettings(in: app)
        let kept = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Grey' OR value == 'Grey'")).firstMatch
        scrollTo(kept, in: app)
        XCTAssertTrue(kept.waitForExistence(timeout: 10), "the mode chosen is still chosen")
    }

    func testDeleteEverythingEmptiesTheLibrary() throws {
        let app = try launch(importCorpus: true)
        XCTAssertTrue(app.descendants(matching: .any)["library.indexStatus"].waitForExistence(timeout: 120))
        let status = app.staticTexts["library.indexedCount"]
        expectation(for: NSPredicate(format: "value.integerValue >= 5"), evaluatedWith: status)
        waitForExpectations(timeout: 420)
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'document.'")).firstMatch.exists, "documents are listed")

        openSettings(in: app)
        let delete = app.buttons["settings.deleteEverything"]
        scrollTo(delete, in: app)
        XCTAssertTrue(delete.waitForExistence(timeout: 10))
        delete.tap()
        let confirm = app.buttons["settings.deleteConfirm"].firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 10))
        confirm.tap()

        XCTAssertTrue(app.buttons["library.open"].waitForExistence(timeout: 30), "back in the Library")
        expectation(for: NSPredicate(format: "value == %@", "0"), evaluatedWith: app.staticTexts["library.indexedCount"])
        waitForExpectations(timeout: 120)
        // The count goes first and the files just after it: a busy Mac looked in
        // between (run 53291024613). One that stays fails this, and is named.
        for (kind, said) in [("document.", "no documents left"), ("recent.", "the recents are gone")] {
            let rows = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", kind))
            let gone = rows.firstMatch.waitForNonExistence(timeout: 60)
            XCTAssertTrue(gone, "\(said): \(rows.allElementsBoundByIndex.filter(\.exists).map { "\($0.identifier) (\($0.label))" })")
        }
    }

    /// Once, on an iPad, the app was gone while Settings was scrolled after
    /// files had been added, and the report that says why was not kept (P37,
    /// run 53024763879, 2026-12-31). So Settings is opened and scrolled from
    /// end to end, first while the files are being read and then after: its
    /// rows of languages and voices come in as the list moves.
    func testSettingsStaysOpenScrolledAgainAndAgain() throws {
        let app = try launch(importCorpus: true)
        for round in 1...4 {
            openSettings(in: app)
            // By its name: the Library under the sheet is a list as well.
            let named = app.collectionViews["settings.form"]
            let form = named.exists ? named : app.collectionViews.firstMatch
            for swipe in 1...16 {
                if swipe <= 8 { form.swipeUp(velocity: .fast) } else { form.swipeDown(velocity: .fast) }
                XCTAssertEqual(app.state, .runningForeground, "the app is still there: round \(round), swipe \(swipe)")
                // A swipe down from the top of the list closes the sheet.
                if swipe > 8, !app.buttons["sheet.done"].exists { break }
            }
            let done = app.buttons["sheet.done"]
            if done.exists { done.tap() }
            XCTAssertTrue(done.waitForNonExistence(timeout: 20), "Settings closes: round \(round)")
        }
    }

    func testTheAppLockAsksForFaceIDAndUnlocksOnAMatch() throws {
        let driven = ProcessInfo.processInfo.environment["WARRAQ_FACEID_DRIVER"] == "1"
        // A simulator with no passcode has nothing to unlock with, and the
        // lock turns itself off there: undriven, it is told to hold.
        let app = try launch(extra: ["-appLock", "1"] + (driven ? [] : ["-warraqLockHolds", "1"]))
        let lock = app.descendants(matching: .any)["lock.screen"].firstMatch
        // With the driver posting a matching face every second, the lock can
        // be gone before the test looks; without it, it must stay.
        let sawLock = lock.waitForExistence(timeout: driven ? 5 : 30)
        if !driven {
            XCTAssertTrue(sawLock, "the app starts locked")
            XCTAssertFalse(app.buttons["home.settings"].isHittable, "nothing behind the lock can be used")
            throw XCTSkip("no Face ID driver: run with WARRAQ_FACEID_DRIVER=1 while simctl posts a matching face")
        }
        let unlocked = NSPredicate(format: "exists == false")
        expectation(for: unlocked, evaluatedWith: lock)
        waitForExpectations(timeout: 180)
        let card = app.homeSettingsCard(timeout: 10)
        XCTAssertTrue(card.isHittable, "unlocked on the simulator's Face ID match")
    }

    /// Locked from the start, then let in: the app is there to be used. The
    /// test above needs someone to show a face, so on GitHub nothing had ever
    /// looked at what comes after the lock.
    func testTheAppCanBeUsedOnceItIsLetIn() throws {
        let app = try launch(extra: ["-appLock", "1", "-warraqLockOpens", "1"])
        let lock = app.descendants(matching: .any)["lock.screen"].firstMatch
        XCTAssertTrue(lock.waitForExistence(timeout: 30), "the app starts locked")
        XCTAssertTrue(lock.waitForNonExistence(timeout: 60), "and the lock goes when the system says yes")
        openSettings(in: app)
        app.buttons["sheet.done"].firstMatch.tap()
        // The keyboard too: the lock had it while it was up.
        let field = app.searchFields.firstMatch
        if field.waitForExistence(timeout: 10) {
            field.tap()
            field.typeText("lease")
            XCTAssertEqual(field.value as? String, "lease", "what is typed arrives")
        }
    }

    /// The lock was laid over the Library alone: a sheet or a full screen
    /// left open stayed in front of it, to be read and used (2026-12-31).
    func testTheLockCoversASheetLeftOpen() throws {
        let app = try launch(extra: ["-warraqLockHolds", "1"])
        turnTheLockOn(in: app)
        let done = app.buttons["sheet.done"].firstMatch
        XCTAssertTrue(done.isHittable, "Settings is open")

        leaveAndComeBack(app)

        XCTAssertTrue(app.descendants(matching: .any)["lock.screen"].firstMatch.waitForExistence(timeout: 20), "the app is locked")
        let unlock = app.buttons["lock.unlock"].firstMatch
        XCTAssertTrue(unlock.waitForExistence(timeout: 10) && unlock.isHittable, "the way in is in front")
        XCTAssertFalse(done.exists && done.isHittable, "the open sheet is behind the lock")
        XCTAssertFalse(app.switches["settings.appLock"].exists && app.switches["settings.appLock"].isHittable, "and the lock can't be turned off there")
    }

    func testTheLockSwitchInSettings() throws {
        let app = try launch()
        openSettings(in: app)
        let lock = app.switches["settings.appLock"]
        scrollTo(lock, in: app)
        XCTAssertTrue(lock.waitForExistence(timeout: 10))
        let before = lock.value as? String
        // The row is the toggle; its switch is the control that flips it.
        if lock.switches.firstMatch.exists { lock.switches.firstMatch.tap() } else { lock.tap() }
        // Either it turned on, or the device cannot lock and said so.
        let alert = app.alerts.firstMatch
        if alert.waitForExistence(timeout: 3) {
            alert.buttons.firstMatch.tap()
            XCTAssertEqual(lock.value as? String, before, "left off when the device cannot lock")
        } else {
            XCTAssertNotEqual(lock.value as? String, before, "turned on")
            if lock.switches.firstMatch.exists { lock.switches.firstMatch.tap() } else { lock.tap() }
            XCTAssertEqual(lock.value as? String, before, "and off again")
        }
        if let directory = ProcessInfo.processInfo.environment["WARRAQ_SCREENSHOT_DIR"], !directory.isEmpty {
            let device = ProcessInfo.processInfo.environment["WARRAQ_DEVICE_SLUG"] ?? "iPhone"
            try Screenshots.save(app, as: "settings-full-en-light-\(device)", in: directory)
        }
    }
}

/// A second window on the iPad. A suite of its own, and the last one a run
/// starts (`ios-compile.yml`; by its name too): iPadOS brings the window back
/// with the app, in front, and every test after this one then looked at its
/// document instead of its own (33 failures on GitHub's iPad, 2027-01-01).
@MainActor
final class WindowUITests: SettingsTestCase {
    /// A document in a window of its own on the iPad had no lock at all.
    func testTheLockCoversASecondWindow() throws {
        try XCTSkipIf(UIDevice.current.userInterfaceIdiom != .pad, "one window on a phone")
        let app = try launch(extra: ["-warraqLockHolds", "1"], importCorpus: true)
        turnTheLockOn(in: app)
        app.buttons["sheet.done"].firstMatch.tap()

        // One that is in sight: the list goes on under the screen's foot.
        let rows = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'document.' OR identifier BEGINSWITH 'recent.'"))
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 30), "a document is listed")
        let row = try XCTUnwrap(rows.allElementsBoundByIndex.first { $0.isHittable }, "one of the documents is in sight")
        let name = "\(row.identifier) (\(row.label))"
        row.press(forDuration: 1.2)
        let open = app.buttons["Open in New Window"].firstMatch
        XCTAssertTrue(open.waitForExistence(timeout: 10), "it can be opened in a window of its own")
        open.tap()
        let page = app.descendants(matching: .any)["document.page"].firstMatch
        // Once it was not, after as long a start as ever (run 53291024613), and
        // nothing said whether the window was locked, asked for a password or
        // was still opening.
        XCTAssertTrue(page.waitForExistence(timeout: 40), "the document is open in it: \(name) was chosen, \(whatIsSeen(in: app))")

        leaveAndComeBack(app)

        XCTAssertTrue(app.descendants(matching: .any)["lock.screen"].firstMatch.waitForExistence(timeout: 20), "the window is locked")
        XCTAssertFalse(page.exists && page.isHittable, "the document is behind the lock")
    }

    /// A protected file asks for its password in a window of its own too, and
    /// shows no page before it has it. The corpus holds one, and which paper
    /// comes first in the list is another in every build: the test above may
    /// have met it in run 53291024613.
    func testAProtectedFileAsksForItsPasswordInAWindowOfItsOwn() throws {
        try XCTSkipIf(UIDevice.current.userInterfaceIdiom != .pad, "one window on a phone")
        let app = try launch(importCorpus: true)
        let row = app.buttons["document.variant-encrypted-aes256"].firstMatch
        for _ in 0..<12 where !row.waitForExistence(timeout: 5) || !row.isHittable {
            app.swipeUp()
        }
        XCTAssertTrue(row.exists && row.isHittable, "the protected file is in sight: \(whatIsSeen(in: app))")
        row.press(forDuration: 1.2)
        let open = app.buttons["Open in New Window"].firstMatch
        XCTAssertTrue(open.waitForExistence(timeout: 10), "it can be opened in a window of its own")
        open.tap()
        let field = app.secureTextFields["document.password"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 40), "the window asks for the password: \(whatIsSeen(in: app))")
        XCTAssertFalse(app.descendants(matching: .any)["document.page"].firstMatch.exists, "no page is shown before it")
        print("TYPED a protected file in a second window: \(whatIsSeen(in: app))")
    }

    /// What stands in the document's place, for a run nobody watches.
    private func whatIsSeen(in app: XCUIApplication) -> String {
        let named = ["lock.screen", "document.password", "document.reader", "document.pdfView"].filter {
            app.descendants(matching: .any)[$0].firstMatch.exists
        }
        let words = app.staticTexts.allElementsBoundByIndex.prefix(25).filter(\.exists).map(\.label)
        return "\(app.windows.count) windows, on screen: \(named), words: \(words)"
    }
}
