import UIKit

/// A number that turns round when another kind of letter stands before it, as
/// the core names it (`text.numbers`), and what to type for it to be seen as
/// it is: after an Arabic letter, after another one, and with none before it in
/// its line. All are equally long. The places count UTF-16.
struct TextNumber: Decodable, Equatable {
    var from: Int
    var to: Int
    let arabic: String
    let latin: String
    let first: String
}

/// The numbers of a text that nobody touches, while the words round them are
/// typed: the field's side of it, as `packages/ui/src/edit/numbers.ts` is the
/// computer's. What is mended in one is mended in both.
///
/// In which order the parts of "2026-05-14" are seen hangs on the letter before
/// it: after an Arabic one they run from the right. So a date turned round in
/// the field, and on the page after, when the word before it was deleted or
/// gave way to an English one (P69, 2027-01-02).
final class KeptNumbers {
    /// How many of the texts that were in the field are known again when typing
    /// is undone.
    private static let known = 500

    private var numbers: [TextNumber]
    private var text: String
    private let rightToLeft: Bool
    private var seen: [String: [TextNumber]] = [:]
    private var order: [String] = []

    init(_ numbers: [TextNumber], in text: String, rightToLeft: Bool) {
        let length = text.utf16.count
        self.numbers = numbers.filter { $0.from >= 0 && $0.from < $0.to && $0.to <= length }
        self.text = text
        self.rightToLeft = rightToLeft
        remember()
    }

    /// The field reads `now`. Answers what it has to read for every number that
    /// nobody touched to be seen as it was: a text as long, letter by letter.
    ///
    /// `undone` says that typing was taken back or done again. What was typed
    /// over may be there again then, and is known by the text it stood in.
    func typed(_ now: String, undone: Bool = false) -> String {
        let there = (undone ? seen[now] : nil) ?? Self.moved(numbers, from: text, to: now)
        var right = Array(now.utf16)
        let before = right
        var kept: [TextNumber] = []
        var whole = (to: 0, turned: false)
        for number in there {
            // A group of a number: its own once that is no longer whole, and
            // until then only a part of it.
            if number.from < whole.to {
                if !whole.turned { kept.append(number) }
                continue
            }
            let wanted = Array(typing(of: number, in: before).utf16)
            guard number.to <= before.count, wanted.count == number.to - number.from else { continue }
            whole = (number.to, Array(before[number.from..<number.to]) != wanted)
            if whole.turned { right.replaceSubrange(number.from..<number.to, with: wanted) }
            kept.append(number)
        }
        numbers = kept
        text = String(decoding: right, as: UTF16.self)
        remember()
        return text
    }

    private func remember() {
        if seen.updateValue(numbers, forKey: text) == nil { order.append(text) }
        if order.count > Self.known { seen[order.removeFirst()] = nil }
    }

    /// What to type for a number where it stands.
    private func typing(of number: TextNumber, in units: [UInt16]) -> String {
        let scalars = { (part: ArraySlice<UInt16>) in String(decoding: part, as: UTF16.self).unicodeScalars }
        let before = units[..<number.from]
        let line = before.lastIndex(of: 0x0A).map { before[($0 + 1)...] } ?? before
        guard let letter = scalars(line).last(where: Self.isLetter) else {
            // A text in English letters alone is set from the left, whichever
            // way the one before it ran.
            let all = scalars(units[...])
            let english = all.contains(where: Self.isLetter) && !all.contains { Self.isArabic($0) || Self.isHebrew($0) }
            return !rightToLeft || english ? number.latin : number.first
        }
        return Self.isArabic(letter) ? number.arabic : Self.isHebrew(letter) ? number.first : number.latin
    }

    /// The numbers of `was` where they stand in `now`, without those that were
    /// typed into.
    private static func moved(_ numbers: [TextNumber], from was: String, to now: String) -> [TextNumber] {
        let (old, new) = (Array(was.utf16), Array(now.utf16))
        let by = new.count - old.count
        var start = 0
        while start < min(old.count, new.count), old[start] == new[start] { start += 1 }
        var end = old.count
        while end > start, end + by > start, old[end - 1] == new[end + by - 1] { end -= 1 }
        return numbers.compactMap { number in
            guard number.to <= start || number.from >= end else { return nil }
            var there = number
            if number.to > start {
                there.from += by
                there.to += by
            }
            return goesOn(there, in: new) && !goesOn(number, in: old) ? nil : there
        }
    }

    /// Whether a number goes on beside it: with a digit, or with a sign and
    /// then a digit.
    private static func goesOn(_ number: TextNumber, in units: [UInt16]) -> Bool {
        func on(_ beside: [Unicode.Scalar]) -> Bool {
            guard let next = beside.first else { return false }
            if isDigit(next) { return true }
            return !next.properties.isWhitespace && !isLetter(next) && beside.count > 1 && isDigit(beside[1])
        }
        let after = String(decoding: units[number.to..<min(units.count, number.to + 2)], as: UTF16.self)
        let before = String(decoding: units[max(0, number.from - 2)..<number.from], as: UTF16.self)
        return on(Array(after.unicodeScalars)) || on(Array(before.unicodeScalars.reversed()))
    }

    // MARK: - Kinds of letters

    private static func isDigit(_ scalar: Unicode.Scalar) -> Bool {
        scalar.properties.generalCategory == .decimalNumber
    }

    /// A letter, or a mark that says which way the words beside it run.
    private static func isLetter(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.properties.generalCategory {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter: true
        default: [0x200E, 0x200F, 0x061C].contains(scalar.value)
        }
    }

    /// Arabic, Syriac and Thaana: a number after one of these is an Arabic one.
    private static func isArabic(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.value {
        case 0x0600...0x07BF, 0x0860...0x08FF, 0xFB50...0xFDFF, 0xFE70...0xFEFC, 0x10E60...0x10E7F, 0x10EC0...0x10EFF,
             0x1EE00...0x1EEFF:
            true
        default:
            false
        }
    }

    private static func isHebrew(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.value {
        case 0x0590...0x05FF, 0x07C0...0x07FF, 0xFB1D...0xFB4F, 0x200F: true
        default: false
        }
    }
}

extension UITextView {
    /// Shows a text that is as long as the one that is there and differs in a
    /// number's digits. Undo goes on working: it counts letters, and there are
    /// as many as before. Setting `text` would throw it away, and the cursor
    /// with it.
    func putRight(_ right: String) {
        let (old, new) = (Array(text.utf16), Array(right.utf16))
        guard old != new else { return }
        guard old.count == new.count,
              let from = old.indices.first(where: { old[$0] != new[$0] }),
              let last = old.indices.last(where: { old[$0] != new[$0] }) else {
            text = right
            return
        }
        let cursor = selectedRange
        inputDelegate?.textWillChange(self)
        textStorage.replaceCharacters(in: NSRange(location: from, length: last + 1 - from),
                                      with: String(decoding: new[from...last], as: UTF16.self))
        selectedRange = cursor
        inputDelegate?.textDidChange(self)
    }
}
