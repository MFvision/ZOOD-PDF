import FoundationModels
import PDFKit
import UIKit
import XCTest

/// Through the interface, on the simulator: the AI sheet over a document (a
/// Debug run with the fake engine behind the same `AIEngine` protocol, since
/// Apple's model is not on these simulators — `AITests` records what the
/// framework says), a summary answered from the page's own text, an Arabic
/// form filled from the profile after review and saved, Settings saying
/// exactly why there is no model, and read aloud with its bar — photographed
/// in Arabic and English, iPhone and iPad.
@MainActor
final class AIAndReadAloudTests: XCTestCase {
    private static let form = "acroform-pdflib-arabic-fields"

    /// The profile a test seeds (Debug builds read `-warraqProfileJSON`).
    private static let profileJSON = #"{"nameArabic":"محمد الغماس","nameEnglish":"Mohammed Alghammas","nationalID":"1234567890","email":"m@example.com","phone":"0500000000"}"#

    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    private func launch(language: String = PartBApp.arabic, appearance: String = "light", fixture: String?, fakeAI: Bool = true, more: [String] = [], environment: [String: String] = [:]) throws -> PartBApp {
        var arguments = ["-warraqReset", "1", "-warraqProfileJSON", Self.profileJSON]
        if fakeAI { arguments += ["-warraqFakeAI", "1"] }
        return try PartBApp.launch(language: language, appearance: appearance, fixture: fixture, arguments: arguments + more, environment: environment)
    }

    /// A toolbar button, from the bar or, when the bar has folded it away
    /// on a narrow phone, from its overflow menu.
    private func tapToolbar(_ ui: PartBApp, _ identifier: String) {
        let button = ui.app.buttons[identifier].firstMatch
        if !button.waitForExistence(timeout: 10) || !button.isHittable {
            let overflow = ui.app.navigationBars.buttons.matching(NSPredicate(format: "identifier CONTAINS[c] 'overflow' OR label CONTAINS[c] 'More'")).firstMatch
            if overflow.exists { overflow.tap() }
        }
        XCTAssertTrue(ui.poll(timeout: 10) { button.exists && button.isHittable }, "toolbar button \(identifier): \(ui.tree)")
        button.tap()
    }

    // MARK: - The assistant

    func testSummarizesFromThePagesOwnTextAndSaysWhatItRead() throws {
        let ui = try launch(fixture: PartBApp.invoice)
        let pageText = ui.waitForPage(containing: "فاتورة")
        tapToolbar(ui, "document.ai")
        let run = ui.app.buttons["ai.run"]
        XCTAssertTrue(run.waitForExistence(timeout: 10), "the AI sheet is up")
        XCTAssertFalse(ui.app.buttons["ai.autofill"].exists, "no form, so no autofill")
        run.tap()
        let answer = ui.app.staticTexts["ai.answer"]
        XCTAssertTrue(answer.waitForExistence(timeout: 30), "an answer appears")
        // The fake engine answers with the first lines of what it was
        // handed: the prompt's opening, the page's mark and the page's first
        // line as the core reads it — so the document's own text went in.
        let trimmed = pageText.trimmingCharacters(in: .whitespacesAndNewlines)
        let firstLine = try XCTUnwrap(trimmed.split(separator: "\n").first)
        XCTAssertEqual(answer.label, String("[fake] <document> [page 1] \(firstLine)".prefix(247)))
        let note = ui.app.staticTexts["ai.context"]
        XCTAssertTrue(note.waitForExistence(timeout: 5))
        XCTAssertEqual(note.label, "قرأ المستند كاملًا.")
        ui.app.buttons["sheet.done"].tap()
    }

    func testFillsTheArabicFormFromTheProfileAfterReviewAndSaves() throws {
        let touches = FileManager.default.temporaryDirectory.appending(path: "touches-\(UUID().uuidString).txt")
        try Data().write(to: touches)
        let ui = try launch(fixture: Self.form, more: ["-warraqTouchLog", touches.path])
        ui.waitForPage(containing: "الاسم")
        tapToolbar(ui, "document.ai")
        let autofill = ui.app.buttons["ai.autofill"]
        XCTAssertTrue(ui.bringUp(autofill), "autofill is offered: \(ui.tree)")
        autofill.tap()

        // Three proposals, each read back exactly: the name and ID fields
        // already hold values, so they come switched off with what they
        // hold now; the email is empty, so it is on.
        let name = ui.app.textFields["autofill.value.الاسم الكامل"]
        XCTAssertTrue(name.waitForExistence(timeout: 30), "the proposals are listed: \(ui.tree)")
        XCTAssertEqual(name.value as? String, "محمد الغماس")
        // The value is set apart from the sentence around it with Unicode's
        // isolates, so a Latin value reads right inside Arabic; they are not
        // part of what it says.
        let current = ui.app.staticTexts["autofill.current.الاسم الكامل"].label.filter { !"\u{2066}\u{2067}\u{2068}\u{2069}".contains($0) }
        XCTAssertEqual(current, "الآن: محمد عبد الله")
        // Each is looked at from the top of the list down: on a phone the
        // last of them, and Fill under them, are below the fold.
        let nameSwitch = ui.app.switches["autofill.accept.الاسم الكامل"]
        let idSwitch = ui.app.switches["autofill.accept.رقم الهوية"]
        let emailSwitch = ui.app.switches["autofill.accept.البريد الإلكتروني"]
        XCTAssertEqual(nameSwitch.value as? String, "0")
        // The person replaces the name, keeps the email, leaves the ID.
        // Pressed once the sheet stands still.
        var place = CGRect.null
        _ = ui.poll(timeout: 10) {
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.4))
            defer { place = nameSwitch.frame }
            return nameSwitch.frame == place
        }
        // On and off and on again, pressed as long as a finger presses. A tap
        // of no length at all did nothing on an iPad's simulator, though it
        // landed on the switch (runs 53060640317 and 53071060584). A press that
        // is missed says in the log what the switch made of it.
        let knob = nameSwitch.switches.firstMatch
        func said() -> [Substring] { ((try? String(contentsOf: touches, encoding: .utf8)) ?? "").split(separator: "\n") }
        for (round, wanted) in ["1", "0", "1", "0", "1"].enumerated() {
            for press in 1...3 where nameSwitch.value as? String != wanted {
                let before = said().count
                (knob.exists ? knob : nameSwitch).coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 0.1)
                let done = ui.poll(timeout: 5) { nameSwitch.value as? String == wanted }
                print("TOUCH round \(round), press \(press): \(done), at \(knob.frame)")
                if !done || press == 1 { said().dropFirst(before).filter { !done || $0.contains(": up") }.forEach { print("TOUCH   \(round).\(press) | \($0)") } }
            }
        }
        XCTAssertEqual(nameSwitch.value as? String, "1", "the name is turned on: \(ui.tree)")
        let id = ui.app.textFields["autofill.value.رقم الهوية"]
        XCTAssertTrue(ui.bringUp(id), "the ID number is proposed: \(ui.tree)")
        XCTAssertEqual(id.value as? String, "1234567890")
        XCTAssertEqual(idSwitch.value as? String, "0")
        let email = ui.app.textFields["autofill.value.البريد الإلكتروني"]
        XCTAssertTrue(ui.bringUp(email), "the e-mail is proposed: \(ui.tree)")
        XCTAssertEqual(email.value as? String, "m@example.com")
        XCTAssertEqual(emailSwitch.value as? String, "1")
        let fill = ui.app.buttons["autofill.fill"]
        XCTAssertTrue(ui.bringUp(fill), "a Fill button under the proposals: \(ui.tree)")
        XCTAssertFalse(ui.app.textFields["autofill.value.الجنسية"].exists, "nothing answers nationality: no proposal")
        fill.tap()
        let done = ui.app.staticTexts["autofill.done"].firstMatch // its picture has the same name
        XCTAssertTrue(done.waitForExistence(timeout: 30), "the fields are written")
        XCTAssertEqual(done.label, "عُبِّئ حقلان. راجعهما في الصفحة ثم احفظ.")
        ui.app.buttons["sheet.done"].tap()

        // Edited, and the page's text (the core's reading) has the new name
        // drawn once, shaped, on its label's line, and not the old one.
        ui.waitForEdited()
        let lines = ui.waitForPage(containing: "محمد الغماس").split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }
        XCTAssertEqual(lines.filter { $0.hasPrefix("الاسم الكامل") }, ["الاسم الكامل: محمد الغماس"], "\(lines)")
        XCTAssertEqual(lines.filter { $0.hasPrefix("البريد الإلكتروني") }, ["البريد الإلكتروني: m@example.com"], "\(lines)")
        XCTAssertEqual(lines.filter { $0.hasPrefix("رقم الهوية") }, ["رقم الهوية: 1098765432"], "\(lines)")

        // Saved, and the file on disk holds exactly what was chosen.
        let save = ui.app.buttons["document.save"]
        XCTAssertTrue(save.waitForExistence(timeout: 10), "there is something to save")
        save.tap()
        XCTAssertTrue(ui.poll(timeout: 20) { !save.exists }, "saved")
        let url = try XCTUnwrap(ui.fileURL)
        let page = try XCTUnwrap(PDFDocument(url: url)?.page(at: 0))
        func value(_ field: String) -> String? {
            page.annotations.first { $0.fieldName == field }?.widgetStringValue
        }
        XCTAssertEqual(value("الاسم الكامل"), "محمد الغماس")
        XCTAssertEqual(value("البريد الإلكتروني"), "m@example.com")
        XCTAssertEqual(value("رقم الهوية"), "1098765432")
        XCTAssertEqual(value("الجنسية") ?? "", "")
    }

    /// Measuring only: what keeps the iPad busy as its switch is turned on.
    /// Of 34 quick presses 19 were missed, and in those the finger's going up
    /// reached the app late (run 53114493321); of 24 longer ones none. Each
    /// way leaves one part of the screen out.
    func testWhatKeepsTheSwitchBusy() throws {
        try XCTSkipIf(UIDevice.current.userInterfaceIdiom == .phone, "the iPhone took every press")
        for way in ["nothing", "sheet", "rows", "ground", "tint", "field"] {
            let touches = FileManager.default.temporaryDirectory.appending(path: "touches-\(UUID().uuidString).txt")
            try Data().write(to: touches)
            let ui = try launch(language: PartBApp.english, fixture: Self.form, more: ["-warraqTouchLog", touches.path, "-warraqWithout", way])
            ui.waitForPage(containing: "الاسم")
            tapToolbar(ui, "document.ai")
            let autofill = ui.app.buttons["ai.autofill"]
            XCTAssertTrue(ui.bringUp(autofill), "autofill is offered: \(ui.tree)")
            autofill.tap()
            let accept = ui.app.switches[["sheet", "rows"].contains(way) ? "bare.sheet.locked" : "autofill.accept.الاسم الكامل"]
            XCTAssertTrue(accept.waitForExistence(timeout: 30), "the switch is there: \(ui.tree)")
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 3))
            let knob = accept.switches.firstMatch
            func said() -> [Substring] { ((try? String(contentsOf: touches, encoding: .utf8)) ?? "").split(separator: "\n") }
            var (missed, pressed) = (["0": 0, "1": 0], ["0": 0, "1": 0])
            var late: [String] = []
            var busy = ["0": 0, "1": 0]
            var stacks: [[String]] = []
            for _ in 1...16 {
                let was = accept.value as? String ?? "?"
                let before = said().count
                (knob.exists ? knob : accept).coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 0.1)
                let done = ui.poll(timeout: 2) { accept.value as? String != was }
                RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.5))
                pressed[was, default: 0] += 1
                if !done { missed[was, default: 0] += 1 }
                let new = said().dropFirst(before)
                let up = new.first { $0.contains(": up") }?.split(separator: " ").dropFirst(2).first ?? "?"
                late.append("\(was)\(done ? "" : " MISSED") \(up)")
                for line in new where line.contains("STACK") {
                    let stack = line.split(separator: "|", maxSplits: 1).last.map { String($0).components(separatedBy: " < ") } ?? []
                    guard let top = stack.first, !top.contains("mach_msg"), stack.count > 1 else { continue }
                    busy[was, default: 0] += 1
                    if was == "0" { stacks.append(stack.map { $0.trimmingCharacters(in: .whitespaces) }) }
                }
            }
            print("TOUCH without \(way): missed \(missed["0"] ?? 0) of \(pressed["0"] ?? 0) turning on, \(missed["1"] ?? 0) of \(pressed["1"] ?? 0) turning off; busy \(busy["0"] ?? 0) and \(busy["1"] ?? 0) times looked at")
            print("TOUCH without \(way): ms late as the finger went: \(late.joined(separator: ", "))")
            // How often each step was under way, the commonest first.
            var counts: [String: Int] = [:]
            for stack in stacks { for frame in Set(stack) { counts[frame, default: 0] += 1 } }
            let common = counts.sorted { ($0.value, $1.key) > ($1.value, $0.key) }.prefix(way == "nothing" ? 180 : 60).map { "\($0.value) \($0.key)" }
            for start in stride(from: 0, to: common.count, by: 10) {
                print("TOUCH \(way) steps \(start): \(common[start..<min(start + 10, common.count)].joined(separator: "; "))")
            }
            if way == "nothing" {
                for (index, stack) in stride(from: 0, to: stacks.count, by: max(1, stacks.count / 6)).map({ stacks[$0] }).enumerated() {
                    for start in stride(from: 0, to: min(stack.count, 60), by: 12) {
                        print("TOUCH stack \(index).\(start): \(stack[start..<min(start + 12, stack.count)].joined(separator: " < "))")
                    }
                }
            }
            ui.app.terminate()
        }
    }

    // MARK: - Without the model

    /// What Settings must say on this device, from the framework itself
    /// (asked in the runner, on the same simulator). Since ZOOD's own model
    /// can be fetched (25 October), a phone where Apple's does not answer is
    /// offered that one; this build carries neither.
    private func expectedAvailability() -> (status: String, reasons: [String]) {
        if #available(iOS 26, *), SystemLanguageModel.default.isAvailable {
            return ("Available", ["The model runs on this device, in Arabic and English. Nothing leaves it."])
        }
        return ("Not available", [
            "ZOOD's AI runs on this device, in Arabic and English, with nothing sent anywhere. Fetch it once (about 1.1 GB) and it works offline from then on.",
            "This device has too little memory for ZOOD's AI. Quick summaries still work.",
        ])
    }

    /// Apple's model itself, no fake: the AI button is always there, and
    /// Settings says whether a model answers, and why not.
    /// On these simulators the framework answers "available" but every
    /// request fails in its safety check ("Simulator is not supported"):
    /// the sheet says so in words, rather than pretending.
    func testTheAIButtonAndSettingsFollowTheFramework() throws {
        let expected = expectedAvailability()
        print("WARRAQ_AI_SETTINGS expected: \(expected)")
        var ui = try launch(language: PartBApp.english, fixture: PartBApp.invoice, fakeAI: false)
        ui.waitForPage(containing: "فاتورة")
        let hasAI = ui.app.buttons["document.ai"].waitForExistence(timeout: 5)
        // Asked again now: the answer can change while the app launches.
        let now = expectedAvailability()
        print("WARRAQ_AI_SETTINGS hasAIButton=\(hasAI), framework before/after: \(expected.status)/\(now.status)")
        XCTAssertTrue(hasAI, "the AI button is always offered")
        if expected.status == "Available", now.status == "Available" {
            tapToolbar(ui, "document.ai")
            let run = ui.app.buttons["ai.run"]
            XCTAssertTrue(run.waitForExistence(timeout: 10))
            run.tap()
            let answer = ui.app.staticTexts["ai.answer"]
            let failure = ui.app.descendants(matching: .any)["ai.error"]
            XCTAssertTrue(ui.poll(timeout: 120) { answer.exists || failure.exists }, ui.tree)
            if failure.exists {
                print("WARRAQ_AI_REAL: failed — \(failure.label)")
                XCTAssertEqual(failure.label, "The on-device model did not answer: its safety check cannot run on this device.")
            } else {
                print("WARRAQ_AI_REAL: answered — \(answer.label)")
                XCTAssertFalse(answer.label.isEmpty)
            }
            ui.app.buttons["sheet.done"].tap()
        }
        ui.app.terminate()

        ui = try PartBApp.launch(language: PartBApp.english, arguments: ["-warraqFresh", "1"])
        openSettings(ui)
        let status = ui.app.descendants(matching: .any)["settings.ai.status"].firstMatch
        let form = ui.app.collectionViews.firstMatch.exists ? ui.app.collectionViews.firstMatch : ui.app
        for _ in 0..<8 where !(status.exists && status.isHittable) { form.swipeUp() }
        XCTAssertTrue(status.waitForExistence(timeout: 10), ui.tree)
        let reason = ui.app.staticTexts["settings.ai.reason"]
        for _ in 0..<3 where !reason.exists { form.swipeUp() }
        XCTAssertTrue(reason.waitForExistence(timeout: 5), ui.tree)
        let shown = expectedAvailability()
        print("WARRAQ_AI_SETTINGS shown: \(status.label) | \(String(describing: status.value)) | \(reason.label) — framework now: \(shown.status)")
        // Settings says, word for word, one of the framework's answers, and
        // the status beside it is that answer's.
        let answers = [expected, now, shown]
        let match = answers.first { $0.reasons.contains(reason.label) }
        XCTAssertNotNil(match, "\(reason.label)")
        if let match {
            let statusText = ui.app.staticTexts.matching(NSPredicate(format: "label == %@", match.status)).firstMatch
            XCTAssertTrue(statusText.exists || (status.value as? String) == match.status || status.label.hasSuffix(match.status), "\(status.label)")
        }
    }

    /// The real model (no fake) over the Arabic form, where the framework
    /// answers: whatever it proposes must be a detail of the profile or
    /// words of the document — the never-invent rule, end to end — or the
    /// sheet says in words why there is nothing.
    func testTheRealModelsAutofillProposesOnlyProfileOrDocumentValues() throws {
        guard expectedAvailability().status == "Available" else { throw XCTSkip("the framework says the model is not here") }
        let ui = try launch(fixture: Self.form, fakeAI: false)
        let pageText = ui.waitForPage(containing: "الاسم")
        // The framework's answer changes from moment to moment on this
        // shared machine (the model's assets come and go under memory
        // pressure): without the button now, there is nothing to prove.
        guard ui.app.buttons["document.ai"].waitForExistence(timeout: 10) else {
            throw XCTSkip("the model is not available to the app at this moment")
        }
        tapToolbar(ui, "document.ai")
        let autofill = ui.app.buttons["ai.autofill"]
        XCTAssertTrue(ui.bringUp(autofill), "autofill is offered: \(ui.tree)")
        autofill.tap()
        // The first proposal, not Fill: Fill is under them all, below the
        // fold on a phone.
        let fill = ui.app.textFields.matching(NSPredicate(format: "identifier BEGINSWITH 'autofill.value.'")).firstMatch
        let other = ui.app.descendants(matching: .any).matching(NSPredicate(format: "identifier IN {'autofill.nothing', 'autofill.error', 'autofill.noProfile'}")).firstMatch
        XCTAssertTrue(ui.poll(timeout: 180) { fill.exists || other.exists }, ui.tree)
        if other.exists {
            print("WARRAQ_AI_REAL_AUTOFILL: \(other.identifier) — \(other.label)")
            XCTAssertNotEqual(other.identifier, "autofill.noProfile")
            return
        }
        let profile = ["محمد الغماس", "Mohammed Alghammas", "1234567890", "m@example.com", "0500000000"]
        let values = ui.app.textFields.matching(NSPredicate(format: "identifier BEGINSWITH 'autofill.value.'")).allElementsBoundByIndex
        XCTAssertFalse(values.isEmpty)
        for field in values {
            let value = field.value as? String ?? ""
            print("WARRAQ_AI_REAL_AUTOFILL: \(field.identifier) = \(value)")
            XCTAssertTrue(profile.contains(value) || pageText.contains(value), "\(field.identifier) = \(value) is neither a detail nor the document's words")
        }
    }

    // MARK: - Read aloud

    func testReadsAloudWithTheBarAndTheSentence() throws {
        let ui = try launch(fixture: PartBApp.invoice, fakeAI: false)
        let pageText = ui.waitForPage(containing: "فاتورة")
        tapToolbar(ui, "document.readAloud")
        let bar = ui.app.descendants(matching: .any)["readAloud.bar"]
        XCTAssertTrue(bar.waitForExistence(timeout: 20), "the read-aloud bar appears")
        let sentence = ui.app.staticTexts["readAloud.sentence"]
        XCTAssertTrue(sentence.waitForExistence(timeout: 20))
        XCTAssertTrue(ui.poll(timeout: 20) { sentence.label != "جارٍ القراءة…" && !sentence.label.isEmpty })
        // Paused, so the sentence on screen stays put while it is checked:
        // one of the page's sentences, exactly (the voice may have finished
        // the first one already); next is exactly the one after it, and
        // previous brings it back.
        ui.app.buttons["readAloud.playPause"].tap()
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.5))
        let first = sentence.label
        let at = try XCTUnwrap(ReadAloudExpectations.invoice.firstIndex(of: first), "\(first) is a sentence of the page")
        XCTAssertLessThan(at, ReadAloudExpectations.invoice.count - 1)
        XCTAssertTrue(pageText.contains(first), "the sentence is the page's own text")
        ui.app.buttons["readAloud.next"].tap()
        XCTAssertTrue(ui.poll(timeout: 10) { sentence.label == ReadAloudExpectations.invoice[at + 1] }, sentence.label)
        ui.app.buttons["readAloud.previous"].tap()
        XCTAssertTrue(ui.poll(timeout: 10) { sentence.label == first }, sentence.label)
        ui.app.buttons["readAloud.stop"].tap()
        XCTAssertTrue(bar.waitForNonExistence(timeout: 10), "the bar goes away on Stop")
    }

    // MARK: - Screenshots

    func testScreenshots() throws {
        guard let directory = ProcessInfo.processInfo.environment["WARRAQ_SCREENSHOT_DIR"], !directory.isEmpty else {
            throw XCTSkip("WARRAQ_SCREENSHOT_DIR is not set; scripts/ios/build.sh sets it")
        }
        let device = ProcessInfo.processInfo.environment["WARRAQ_DEVICE_SLUG"]
            ?? (UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone")
        for (language, appearance) in [(PartBApp.arabic, "light"), (PartBApp.english, "dark")] {
            let suffix = "\(language)-\(appearance)-\(device)"
            var ui = try launch(language: language, appearance: appearance, fixture: Self.form)
            ui.waitForPage(containing: "الاسم")
            tapToolbar(ui, "document.ai")
            XCTAssertTrue(ui.app.buttons["ai.run"].waitForExistence(timeout: 10))
            ui.app.buttons["ai.run"].tap()
            XCTAssertTrue(ui.app.staticTexts["ai.answer"].waitForExistence(timeout: 30))
            try save(ui.app, as: "ai-\(suffix)", in: directory)
            let autofill = ui.app.buttons["ai.autofill"]
            for _ in 0..<4 where !(autofill.exists && autofill.isHittable) { ui.app.swipeUp() }
            autofill.tap()
            XCTAssertTrue(ui.app.buttons["autofill.fill"].waitForExistence(timeout: 30))
            try save(ui.app, as: "autofill-\(suffix)", in: directory)
            ui.app.terminate()

            ui = try launch(language: language, appearance: appearance, fixture: PartBApp.invoice)
            ui.waitForPage(containing: "فاتورة")
            tapToolbar(ui, "document.readAloud")
            let sentence = ui.app.staticTexts["readAloud.sentence"]
            XCTAssertTrue(sentence.waitForExistence(timeout: 20))
            XCTAssertTrue(ui.poll(timeout: 20) { ReadAloudExpectations.invoice.contains(sentence.label) })
            ui.app.buttons["readAloud.playPause"].tap()
            try save(ui.app, as: "readaloud-\(suffix)", in: directory)
            ui.app.terminate()

            ui = try PartBApp.launch(language: language, appearance: appearance, arguments: ["-warraqFresh", "1", "-warraqProfileJSON", Self.profileJSON])
            openSettings(ui)
            let profile = ui.app.buttons["settings.ai.profile"]
            let form = ui.app.collectionViews.firstMatch.exists ? ui.app.collectionViews.firstMatch : ui.app
            for _ in 0..<8 where !(profile.exists && profile.isHittable) { form.swipeUp() }
            XCTAssertTrue(profile.waitForExistence(timeout: 10))
            try save(ui.app, as: "settings-ai-\(suffix)", in: directory)
            profile.tap()
            XCTAssertTrue(ui.app.textFields["profile.nameArabic"].waitForExistence(timeout: 10))
            try save(ui.app, as: "profile-\(suffix)", in: directory)
            ui.app.terminate()
        }
    }

    /// Settings from the home's card, tapped again if the first tap landed
    /// while the home was still settling.
    private func openSettings(_ ui: PartBApp) {
        for _ in 0..<3 where !ui.app.buttons["sheet.done"].exists {
            ui.app.homeSettingsCard().tap()
            _ = ui.app.buttons["sheet.done"].waitForExistence(timeout: 10)
        }
        XCTAssertTrue(ui.app.buttons["sheet.done"].exists, "Settings is open: \(ui.tree)")
    }

    private func save(_ app: XCUIApplication, as name: String, in directory: String) throws {
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.8))
        let image = XCUIScreen.main.screenshot().image
        let size = CGSize(width: image.size.width / 2, height: image.size.height / 2)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let small = UIGraphicsImageRenderer(size: size, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }
        let data = try XCTUnwrap(small.jpegData(compressionQuality: 0.82))
        let folder = URL(filePath: directory, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try data.write(to: folder.appending(path: "\(name).jpg"), options: .atomic)
    }
}

/// The invoice's sentences as read aloud, the same list `ReadAloudTests`
/// reads off the core.
enum ReadAloudExpectations {
    static let invoice = [
        "فاتورة ضريبية مبسطة",
        "رقم الفاتورة: INV-2026-0042",
        "التاريخ: ١٦ سبتمبر ٢٠٢٦",
        "العميل: شركة زود للتقنية",
        "الوصف | الكمية | السعر | الإجمالي",
        "اشتراك سنوي في خدمة Warraq Pro | 1 | 1,200.00 | 1,200.00",
        "دعم فني (Premium Support) | 1,800.00 | 150.00 | 12",
        "الإجمالي قبل الضريبة: 3,000.00 ر.س",
        "ضريبة القيمة المضافة (%15): 450.00 ر.س",
        "الإجمالي المستحق: 3,450.00 ر.س",
        "شكراً لتعاملكم معنا — Thank you for your business",
    ]
}
