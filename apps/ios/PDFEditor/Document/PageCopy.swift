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
            for boxes in [letterBoxes(selection, on: page), letterBoxes(selection, on: page, margin: 0), lineBoxes(selection, on: page)] where !boxes.isEmpty {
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

    /// Whether both hold the same: every digit and sign, and the letters, a
    /// few of many apart at most. Where the boxes are not where the letters are, the
    /// words read would be others than the ones selected, or a number without
    /// its point. A font that gives its letters wrong names gives PDFKit as
    /// many of them, so four in five have to be the same and the number of
    /// them nearly. A shadow's letters are counted once in ours.
    ///
    /// Where PDFKit's own reading is broken (letters of files Chrome made,
    /// taken apart into their dots and bodies), it cannot say how many there
    /// are: every digit has to be there, and no more letters than it has.
    /// Measured on 99 pages with PDFium's boxes in place of PDFKit's: of 1,945
    /// pieces copied 1,784 were taken and right, 157 were left to PDFKit, and
    /// 4 were taken with a letter or two beside what was chosen.
    static func agrees(_ reading: PageReading, with theirs: String) -> Bool {
        let (ours, signs) = letters(reading.text).split, (all, wantedSigns) = letters(theirs).split
        let count = ours.values.reduce(0, +), wanted = all.values.reduce(0, +)
        let shared = ours.reduce(0) { $0 + min($1.value, all[$1.key] ?? 0) }
        guard Double(shared) >= 0.8 * Double(count) else { return false }
        if reading.twice {
            return 2 * count >= wanted && count <= wanted
                && Set(signs.keys) == Set(wantedSigns.keys) && signs.allSatisfy { 2 * $0.value >= wantedSigns[$0.key] ?? 0 }
        }
        if isBroken(theirs) {
            func digits(_ counts: [Unicode.Scalar: Int]) -> [Unicode.Scalar: Int] { counts.filter { $0.key.properties.numericType != nil } }
            let apart = abs(signs.values.reduce(0, +) - wantedSigns.values.reduce(0, +))
            return digits(signs) == digits(wantedSigns) && 2 * count >= wanted && 10 * count <= 11 * wanted
                && 10 * apart <= 10 + wantedSigns.values.reduce(0, +)
        }
        return signs == wantedSigns && abs(count - wanted) <= (wanted < 20 ? 0 : wanted * 3 / 100)
    }

    /// Control characters, or the bodies of Arabic letters without their dots.
    private static func isBroken(_ text: String) -> Bool {
        var bodies = 0
        for scalar in text.unicodeScalars {
            if scalar.value < 32, !scalar.properties.isWhitespace { return true }
            if [0x066E, 0x066F, 0x06A1].contains(scalar.value) { bodies += 1 }
        }
        return bodies > 1
    }

    static func hasArabic(_ text: String) -> Bool {
        text.unicodeScalars.contains {
            switch $0.value {
            case 0x0600...0x06FF, 0x0750...0x077F, 0x08A0...0x08FF, 0xFB50...0xFDFF, 0xFE70...0xFEFF: true
            default: false
            }
        }
    }

    /// How often each letter, digit and sign is there: no spaces, no vowel
    /// signs, and the shapes an Arabic letter takes in a word counted as the
    /// letter. A bracket is one whichever way it is turned.
    private struct Counts: Equatable {
        var letters: [Unicode.Scalar: Int] = [:]
        var signs: [Unicode.Scalar: Int] = [:]

        var split: ([Unicode.Scalar: Int], [Unicode.Scalar: Int]) { (letters, signs) }
    }

    private static func letters(_ text: String) -> Counts {
        let turned: [Unicode.Scalar: Unicode.Scalar] = [")": "(", "]": "[", "}": "{", ">": "<", "»": "«", "›": "‹"]
        var counts = Counts()
        for scalar in text.precomposedStringWithCompatibilityMapping.unicodeScalars
        where !scalar.properties.isWhitespace && scalar.value != 0x0640 {
            switch scalar.properties.generalCategory {
            case .nonspacingMark, .format, .control: continue
            case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter, .privateUse, .unassigned:
                counts.letters[scalar, default: 0] += 1
            default: counts.signs[turned[scalar] ?? scalar, default: 0] += 1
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

    private static func letterBoxes(_ selection: PDFSelection, on page: PDFPage, margin: CGFloat = 0.2) -> [CGRect] {
        let chosen = ranges(selection, on: page)
        func boxes(_ letters: some Sequence<Int>) -> [CGRect] {
            letters.map { page.characterBounds(at: $0) }.filter(isDrawn)
        }
        let others = boxes((0..<page.numberOfCharacters).lazy.filter { at in !chosen.contains { NSLocationInRange(at, $0) } })
        return selection.selectionsByLine().filter { $0.pages.contains(page) }.flatMap { line in
            let letters = boxes(ranges(line, on: page).flatMap { $0.location..<min(NSMaxRange($0), page.numberOfCharacters) })
            return runs(of: letters, in: line.bounds(for: page), beside: others, margin: margin)
        }.map { stored($0, on: page) }
    }

    /// The boxes that hold the letters of one line: those that stand together
    /// as one box, as tall as the line. PDFKit boxes the ink of a letter and
    /// the core asks where the letter's middle is, which for a point, a comma
    /// or a dash lies well above or below its ink: with the ink's own boxes
    /// 3,450.00 was copied as 345000 (2027-01-01). Two letters are never
    /// joined over one of `others`, which was not chosen. To each side a box
    /// reaches `margin` of the line's height further, and no more than half
    /// way to the next letter: the middle of a word's first letter can lie
    /// outside its ink (فاتورة was copied without its ف).
    static func runs(of letters: [CGRect], in line: CGRect, beside others: [CGRect], margin: CGFloat = 0) -> [CGRect] {
        // A line that runs up the page, on a page lying on its side.
        if letters.count > 2, line.height > 1.5 * line.width {
            func turned(_ box: CGRect) -> CGRect { CGRect(x: box.minY, y: box.minX, width: box.height, height: box.width) }
            return runs(of: letters.map(turned), in: turned(line), beside: others.map(turned), margin: margin).map(turned)
        }
        guard isDrawn(line) else { return letters }
        // The line's own middle: its full height may reach into the next one's.
        let band = line.insetBy(dx: 0, dy: 0.15 * line.height)
        let near = others.filter { $0.midY > line.minY && $0.midY < line.maxY }
        var out: [CGRect] = []
        for letter in letters.sorted(by: { $0.minX < $1.minX }) {
            if let last = out.last, letter.minX - last.maxX < line.height,
               !near.contains(where: { $0.midX > last.maxX && $0.midX < letter.minX }) {
                out[out.count - 1] = last.union(letter)
            } else {
                out.append(letter)
            }
        }
        return out.map { run in
            let low = min(run.minY, band.minY), high = max(run.maxY, band.maxY)
            var left = margin * line.height, right = left
            for letter in near + out where letter != run {
                if letter.midX <= run.minX { left = min(left, max(0, (run.minX - letter.maxX) / 2)) }
                if letter.midX >= run.maxX { right = min(right, max(0, (letter.minX - run.maxX) / 2)) }
            }
            return CGRect(x: run.minX - left, y: low, width: left + run.width + right, height: high - low)
        }
    }

    private static func isDrawn(_ box: CGRect) -> Bool {
        box.width > 0 && box.height > 0 && !box.isInfinite && !box.isNull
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
