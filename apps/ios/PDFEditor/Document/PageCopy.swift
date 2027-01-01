import PDFKit
import UIKit

// Copy from a page. PDFKit hands a selection over as its own reader has it: an
// Arabic line can come from its far end, its numbers turned round, and a title
// with a shadow has each letter twice. What was selected is asked of the core
// instead (`view.text`), as the computer's Copy does (`embed/embedText.ts`).
// English that PDFKit reads as well stays PDFKit's.

/// What a page reads where a selection lies, and whether a letter there is
/// drawn a second time as its own shadow.
struct PageReading: Decodable, Equatable, Sendable {
    let text: String
    let twice: Bool
}

@MainActor
enum PageCopy {
    /// Asks the core what it reads under boxes of a page (stored space).
    typealias Reader = @MainActor (Int, [CGRect]) async -> PageReading?

    /// The selection's text in the order it is read, or nil where PDFKit's own
    /// stays. Each page is asked with the box of each letter, and where
    /// PDFKit's letters and their boxes do not agree, with the box of each line.
    static func text(of selection: PDFSelection, read: Reader) async -> String? {
        var pages: [String] = []
        var ours = false
        for page in selection.pages {
            guard let index = page.document?.index(for: page) else { return nil }
            let theirs = Self.theirs(selection, on: page)
            var taken = theirs
            for boxes in [letterBoxes(selection, on: page), lineBoxes(selection, on: page)] where !boxes.isEmpty {
                guard let reading = await read(index, boxes) else { continue }
                if agrees(reading, with: theirs), prefers(reading, over: theirs) {
                    taken = reading.text
                    ours = true
                    break
                }
            }
            pages.append(taken)
        }
        return ours ? pages.joined(separator: "\n") : nil
    }

    /// Whether the core's reading is taken rather than PDFKit's: where there is
    /// Arabic, where letters are drawn twice, and where the two differ in
    /// nothing but the order.
    static func prefers(_ reading: PageReading, over theirs: String) -> Bool {
        if reading.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return false }
        if reading.twice || hasArabic(reading.text) || hasArabic(theirs) { return true }
        return reading.text != theirs && letters(reading.text) == letters(theirs)
    }

    /// Whether both have the same letters, a few apart at most: where the
    /// boxes are not where the letters are, the words read would be others
    /// than the ones selected. A shadow's letters are counted once in ours.
    static func agrees(_ reading: PageReading, with theirs: String) -> Bool {
        let ours = letters(reading.text), all = letters(theirs)
        let count = ours.values.reduce(0, +), wanted = all.values.reduce(0, +)
        let shared = ours.reduce(0) { $0 + min($1.value, all[$1.key] ?? 0) }
        let held = Double(shared) >= 0.8 * Double(count)
        return held && (reading.twice || Double(shared) >= 0.8 * Double(wanted))
    }

    static func hasArabic(_ text: String) -> Bool {
        text.unicodeScalars.contains {
            switch $0.value {
            case 0x0600...0x06FF, 0x0750...0x077F, 0x08A0...0x08FF, 0xFB50...0xFDFF, 0xFE70...0xFEFF: true
            default: false
            }
        }
    }

    /// How often each letter is there: no spaces, no vowel signs, and the
    /// shapes an Arabic letter takes in a word counted as the letter.
    private static func letters(_ text: String) -> [Unicode.Scalar: Int] {
        var counts: [Unicode.Scalar: Int] = [:]
        for scalar in text.precomposedStringWithCompatibilityMapping.unicodeScalars
        where !scalar.properties.isWhitespace && scalar.value != 0x0640 {
            switch scalar.properties.generalCategory {
            case .nonspacingMark, .format, .control: continue
            default: counts[scalar, default: 0] += 1
            }
        }
        return counts
    }

    private static func ranges(_ selection: PDFSelection, on page: PDFPage) -> [NSRange] {
        (0..<selection.numberOfTextRanges(on: page)).map { selection.range(at: $0, on: page) }
            .filter { $0.location != NSNotFound && $0.length > 0 }
    }

    private static func theirs(_ selection: PDFSelection, on page: PDFPage) -> String {
        let text = (page.string ?? "") as NSString
        return ranges(selection, on: page)
            .filter { NSMaxRange($0) <= text.length }
            .map { text.substring(with: $0) }
            .joined(separator: "\n")
    }

    private static func letterBoxes(_ selection: PDFSelection, on page: PDFPage) -> [CGRect] {
        ranges(selection, on: page).flatMap { range in
            (range.location..<min(NSMaxRange(range), page.numberOfCharacters)).map { page.characterBounds(at: $0) }
        }.filter { $0.width > 0 && $0.height > 0 && !$0.isInfinite }.map { stored($0, on: page) }
    }

    private static func lineBoxes(_ selection: PDFSelection, on page: PDFPage) -> [CGRect] {
        selection.selectionsByLine().filter { $0.pages.contains(page) }
            .map { $0.bounds(for: page) }
            .filter { $0.width > 0 && $0.height > 0 && !$0.isInfinite }.map { stored($0, on: page) }
    }

    private static func stored(_ box: CGRect, on page: PDFPage) -> CGRect {
        PageSpace.storedRect(fromUser: box, in: PageSpace.Frame(page: page))
    }
}

extension DocumentModel {
    /// What the core reads where `boxes` lie on a page (stored space): the
    /// letters whose middle is inside, a line of the page per line.
    func reading(in boxes: [CGRect], onPage index: Int) async -> PageReading? {
        struct Box: Encodable { let x: Float; let y: Float; let width: Float; let height: Float }
        struct Args: Encodable { let page: Int; let boxes: [Box] }
        guard let core = await readyEngine() else { return nil }
        let boxes = boxes.map { Box(x: Float($0.minX), y: Float($0.minY), width: Float($0.width), height: Float($0.height)) }
        let reply = try? await core.call(op: "view.text", args: Args(page: index, boxes: boxes))
        return try? reply?.decode(PageReading.self)
    }
}
