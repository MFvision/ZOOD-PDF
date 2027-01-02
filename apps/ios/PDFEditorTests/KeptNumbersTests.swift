@testable import PDFEditor
import UIKit
import XCTest

/// The numbers of a text that nobody touches, while the words round them are
/// typed: the cases of `packages/ui/src/edit/numbers.test.ts`, one for one, and
/// the field itself, where Undo has to go on working.
@MainActor
final class KeptNumbersTests: XCTestCase {
    private let sentence = "موعد التسليم 2026-05-14 في المقر"

    /// A number of `text` as the core gives it: `typed` after an Arabic letter,
    /// `seen` after another one.
    private func number(_ text: String, _ typed: String, _ seen: String, first: String? = nil) -> TextNumber {
        let at = (text as NSString).range(of: typed)
        return TextNumber(from: at.location, to: at.location + at.length, arabic: typed, latin: seen, first: first ?? seen)
    }

    private func kept(_ text: String, _ numbers: [TextNumber], rightToLeft: Bool = true) -> KeptNumbers {
        KeptNumbers(numbers, in: text, rightToLeft: rightToLeft)
    }

    private var dated: KeptNumbers { kept(sentence, [number(sentence, "2026-05-14", "14-05-2026")]) }

    // MARK: - A number that nobody touches

    func testItIsTypedFromItsOtherEndOnceNoArabicWordStandsBeforeIt() {
        XCTAssertEqual(dated.typed("2026-05-14 في المقر"), "14-05-2026 في المقر")
        XCTAssertEqual(dated.typed("Date 2026-05-14 في المقر"), "Date 14-05-2026 في المقر")
        XCTAssertEqual(dated.typed("موعد التسليم Ref 2026-05-14 في المقر"), "موعد التسليم Ref 14-05-2026 في المقر")
    }

    func testItStaysAfterAnotherArabicWordAndWhateverComesAfterIt() {
        for now in ["بتاريخ 2026-05-14 في المقر", "موعد التسليم 2026-05-14", "موعد التسليم 2026-05-14 at the office"] {
            XCTAssertEqual(dated.typed(now), now)
        }
    }

    func testItGoesBackAndForthWithEachLetterTypedBeforeIt() {
        let field = dated
        XCTAssertEqual(field.typed("2026-05-14 في المقر"), "14-05-2026 في المقر")
        XCTAssertEqual(field.typed("D14-05-2026 في المقر"), "D14-05-2026 في المقر")
        XCTAssertEqual(field.typed("14-05-2026 في المقر"), "14-05-2026 في المقر")
        XCTAssertEqual(field.typed("ف14-05-2026 في المقر"), "ف2026-05-14 في المقر")
        XCTAssertEqual(field.typed("في 2026-05-14 في المقر"), "في 2026-05-14 في المقر")
    }

    func testItAsksOnlyItsOwnLineWhatStandsBeforeIt() {
        let text = "الموعد\n2026-05-14"
        let one = [number(text, "2026-05-14", "14-05-2026", first: "2026-05-14")]
        XCTAssertEqual(kept(text, one).typed("الموعد الجديد\n2026-05-14"), "الموعد الجديد\n2026-05-14")
        XCTAssertEqual(kept(text, one).typed("الموعد 2026-05-14"), "الموعد 2026-05-14")
        XCTAssertEqual(kept(text, one).typed("الموعد\nDate 2026-05-14"), "الموعد\nDate 14-05-2026")
    }

    func testWithNoLetterBeforeItItRunsAsItsTextDoes() {
        let text = "هاتف 050 555 0134"
        let phone = [number(text, "050 555 0134", "0134 555 050", first: "050 555 0134")]
        let field = kept(text, phone)
        XCTAssertEqual(field.typed("050 555 0134"), "050 555 0134")
        XCTAssertEqual(field.typed("050 555 0134 R"), "0134 555 050 R")
        XCTAssertEqual(field.typed("0134 555 050 في"), "050 555 0134 في")
        XCTAssertEqual(kept(text, phone, rightToLeft: false).typed("050 555 0134"), "0134 555 050")
    }

    func testItIsKnownBehindAMarkThatSaysWhichWayTheWordsBesideItRun() {
        let text = "الهاتف \u{200E}14-05-2026"
        let at = (text as NSString).range(of: "14-05-2026").location
        let one = TextNumber(from: at, to: at + 10, arabic: "2026-05-14", latin: "14-05-2026", first: "14-05-2026")
        XCTAssertEqual(kept(text, [one]).typed("الهاتف 14-05-2026"), "الهاتف 2026-05-14")
    }

    // MARK: - A number that was typed

    func testANumberThatWasTypedIsLeftAsItWasTyped() {
        for typed in ["2026-05-15", "2026-5-14", "2026-05-141", "12026-05-14", "2026/05-14", "2026-05-14-3", "2026"] {
            let field = dated
            let now = sentence.replacingOccurrences(of: "2026-05-14", with: typed)
            XCTAssertEqual(field.typed(now), now)
            XCTAssertEqual(field.typed("\(typed) في المقر"), "\(typed) في المقر")
        }
        let pasted = "Delivery: 2026-05-14, at noon"
        XCTAssertEqual(dated.typed(pasted), pasted)
    }

    func testOnlyTheGroupThatWasTypedIntoIsTheirs() {
        let text = "هاتف (011) 465-0000"
        let numbers = [number(text, "(011) 465-0000", "(011) 0000-465", first: "0000-465 (011)"),
                       number(text, "465-0000", "0000-465")]
        XCTAssertEqual(kept(text, numbers).typed("Tel (011) 465-0000"), "Tel (011) 0000-465")
        XCTAssertEqual(kept(text, numbers).typed("465-0000"), "0000-465")
        let field = kept(text, numbers)
        XCTAssertEqual(field.typed("(011) 465-0000"), "0000-465 (011)")
        XCTAssertEqual(field.typed("هاتف 0000-465 (011)"), "هاتف (011) 465-0000")
    }

    // MARK: - Undo

    func testUndoBringsBackANumberThatWasTypedOver() {
        let field = dated
        _ = field.typed("موعد التسليم  في المقر")
        XCTAssertEqual(field.typed(sentence, undone: true), sentence)
        XCTAssertEqual(field.typed("2026-05-14 في المقر"), "14-05-2026 في المقر")
    }

    func testSoManyTextsAreRememberedAndNoMore() {
        let field = dated
        for n in 0..<700 { _ = field.typed("\(sentence) \(String(repeating: "ا", count: n % 50)) \(n)") }
        XCTAssertEqual(field.typed(sentence, undone: true), sentence, "known by what stayed")
        XCTAssertEqual(field.typed("2026-05-14 في المقر"), "14-05-2026 في المقر")
    }

    /// Places past the end, or the wrong way round, as a core that is out of
    /// step might name them: nothing is changed and nothing ends the app.
    func testPlacesThatAreNoneChangeNothing() {
        for (from, to) in [(-3, 4), (40, 90), (9, 2), (Int.max - 4, Int.max - 2)] {
            let odd = TextNumber(from: from, to: to, arabic: "1", latin: "2", first: "3")
            XCTAssertEqual(kept(sentence, [odd]).typed("2026-05-14 في المقر"), "2026-05-14 في المقر")
        }
    }

    // MARK: - The field

    /// The words before the date are deleted in a real field, letter by letter,
    /// and come back with Undo: the date is put right each time.
    func testInTheFieldTheDateIsPutRightAndUndoGoesOnWorking() async throws {
        final class Typing: NSObject, UITextViewDelegate {
            let numbers: KeptNumbers
            init(_ numbers: KeptNumbers) { self.numbers = numbers }
            func textViewDidChange(_ view: UITextView) {
                let undo = view.undoManager
                view.putRight(numbers.typed(view.text, undone: undo?.isUndoing == true || undo?.isRedoing == true))
            }
        }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let view = UITextView(frame: CGRect(x: 0, y: 80, width: 300, height: 80))
        let typing = Typing(dated)
        window.rootViewController = UIViewController()
        window.rootViewController?.view.addSubview(view)
        window.makeKeyAndVisible()
        view.text = sentence
        view.delegate = typing
        XCTAssertTrue(view.becomeFirstResponder())
        let words = ("موعد التسليم " as NSString).length
        view.selectedRange = NSRange(location: words, length: 0)
        for _ in 0..<words { view.deleteBackward() }
        XCTAssertEqual(view.text, "14-05-2026 في المقر")
        XCTAssertEqual(view.selectedRange, NSRange(location: 0, length: 0), "the cursor stays where it was")
        let undo = try XCTUnwrap(view.undoManager)
        for _ in 0..<40 where undo.canUndo && view.text != sentence {
            undo.undo()
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertEqual(view.text, sentence, "undo brings the words back, and the date as it was")
        view.resignFirstResponder()
        window.isHidden = true
    }
}
