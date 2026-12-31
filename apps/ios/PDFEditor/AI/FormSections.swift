import CoreGraphics
import Foundation
import WarraqCore

/// Which boxes of a page are, or may be, about somebody other than the
/// person filling it in, by what stands over them and before them: "Mobile"
/// under "Guarantor details" is the guarantor's, though its own words do not
/// say so (docs/bugs/BUGS.md, A33). The desktop's rules, `aboutOthers` in
/// `packages/ui/src/forms/blankOffers.ts`; a change there belongs here too.
enum FormSections {
    /// A box and its label, in the space the page's lines are in (y down).
    struct Placed: Equatable, Sendable {
        let id: String
        let label: String
        let rect: CGRect

        fileprivate var key: String { FormLabel.labelKey(label) }
        fileprivate var isRightToLeft: Bool { label.unicodeScalars.contains { (0x0600...0x06FF).contains($0.value) } }
        /// It names somebody else itself: "Manager's name".
        fileprivate var namesAnother: Bool { FormLabel.read(label) == .other && FormLabel.namesAnotherPerson(label) }
    }

    /// Words past this many pieces on one page are not looked at for headings.
    private static let maxPieces = 4000
    /// A heading is short: a longer line is something to read, whoever it
    /// mentions.
    private static let headingWords = 10
    /// A title has at most a number and a date above it.
    private static let titlePlaces = 3

    /// «صلة القرابة», "Relationship": asked of somebody who is not the person.
    private static let kinship = "(^| )(relationship|relation|صله|القرابه|قرابه)( |$)"
    /// Somebody a parent or a relative fills a form in for…
    private static let inCare = "(^| )(student|pupil|patient|(ال|لل)?(طالب|طالبه|تلميذ|تلميذه|مريض|مريضه))( |$)"
    /// …and the word that says one does: a school's slip asks for the child's
    /// name and the guardian's signature.
    private static let carer = #"(^| )(guardian|parent|parents|(و|ل|ال|لل)?ولي (ال)?امر\p{L}*)( |$)"#

    private struct Piece {
        var text: String
        var box: CGRect
    }

    /// The ids of those boxes. `lines` are the page's words, cut where its
    /// boxes stand (`FormAutofill.pieces`).
    static func aboutOthers(_ places: [Placed], lines: [TextLine]) -> Set<String> {
        var out: Set<String> = []
        let labels = places.map(\.key).filter { !$0.isEmpty }.map { " \($0) " }
        let pieces = joined(lines)
        let headings = pieces
            .filter { piece in
                let said = FormLabel.labelKey(piece.text)
                guard piece.text.split(whereSeparator: \.isWhitespace).count <= headingWords, matches(piece.text, #"\p{L}{2}"#) else { return false }
                return !labels.contains { $0.contains(" \(said) ") || " \(said) ".contains($0) }
            }
            .sorted { $0.box.minY < $1.box.minY }
        let written = places.sorted { $0.rect.maxY < $1.rect.maxY }

        // From the top down: the short lines since the last box are the
        // heading of those that follow.
        var sections: [(aboutAnother: Bool, maybeByTitle: Bool, places: [Placed])] = []
        var next = 0
        var last: CGRect?
        for (at, place) in written.enumerated() {
            var group: [Piece] = []
            while next < headings.count, headings[next].box.midY < place.rect.maxY {
                let piece = headings[next]
                next += 1
                // On the line of a box it stands with that box, and heads nothing.
                let beside = written.contains { abs(piece.box.midY - $0.rect.midY) < max($0.rect.height, piece.box.height) * 0.7 }
                if !beside { group.append(piece) }
            }
            let onTheSameLine = last.map { sameRow($0, place.rect) } ?? false
            if sections.isEmpty || (!group.isEmpty && !onTheSameLine) {
                // Near the top of the page the title stands among them: it
                // says what the form is. «تسجيل مراجع» on a clinic's sheet
                // had left the whole of it to be asked (2026-12-31).
                let titles = group.map { at < titlePlaces ? FormLabel.title($0.text) : .notATitle }
                let heads = zip(group, titles).filter { $0.1 == .notATitle }.map { $0.0.text }
                // "For office use only" beside a title is a box of its own:
                // what is under the title, or "Personal details", is not in it.
                let own = group.indices.last {
                    titles[$0] != .notATitle || (FormLabel.namesTheFiller(group[$0].text) && !FormLabel.headsTheOffice(group[$0].text))
                } ?? -1
                let ofTheOffice = group.indices.contains { $0 > own && titles[$0] == .notATitle && FormLabel.headsTheOffice(group[$0].text) }
                sections.append((
                    aboutAnother: ofTheOffice || heads.contains { FormLabel.namesAnotherPerson($0) || FormLabel.headsAnUnknown($0) },
                    maybeByTitle: titles.contains(.maybeAnother) && !heads.contains(where: FormLabel.namesTheFiller),
                    places: []
                ))
            }
            sections[sections.count - 1].places.append(place)
            let section = sections[sections.count - 1]
            if section.aboutAnother || (section.maybeByTitle && !FormLabel.namesTheFiller(place.label)) { out.insert(place.id) }
            last = place.rect
        }

        // Along each line, in the direction it is read: after "Manager's
        // name", the phone is the manager's.
        for place in written {
            let row = written.filter { sameRow($0.rect, place.rect) }
            let before = row.filter { $0.id != place.id && (place.isRightToLeft ? $0.rect.minX > place.rect.minX : $0.rect.minX < place.rect.minX) }
            if before.contains(where: \.namesAnother) || row.contains(where: { matches($0.key, kinship) }) { out.insert(place.id) }
        }
        if pieces.contains(where: { matches(FormLabel.labelKey($0.text), carer) }) || written.contains(where: { matches($0.key, carer) }) {
            for place in written where matches(place.key, inCare) { out.insert(place.id) }
        }
        // And downwards: the boxes after it may still be about them, until a
        // heading says otherwise.
        for section in sections {
            var named = false
            for (at, place) in section.places.enumerated() {
                let kin = matches(place.key, kinship)
                // "Name, Relationship, Phone", one under another: the name
                // before it too.
                if kin, at > 0 { out.insert(section.places[at - 1].id) }
                if kin || place.namesAnother {
                    named = true
                } else if named, FormLabel.namesTheFiller(place.label), !sameRow(place.rect, section.places[at - 1].rect) {
                    // "Patient's name" after the doctor's: from here on it is
                    // the person again.
                    named = false
                } else if named {
                    out.insert(place.id)
                }
            }
        }
        return out
    }

    /// The words in the pieces a person sees: side by side with no wide gap,
    /// in the order they were read.
    private static func joined(_ lines: [TextLine]) -> [Piece] {
        var pieces: [Piece] = []
        for line in lines.prefix(maxPieces) {
            let text = line.text.trimmingCharacters(in: .whitespacesAndNewlines)
            if text.isEmpty { continue }
            let box = CGRect(x: CGFloat(line.x), y: CGFloat(line.y), width: CGFloat(line.width), height: CGFloat(line.height))
            let near = pieces.lastIndex { piece in
                let tall = max(piece.box.height, box.height)
                let gap = max(box.minX - piece.box.maxX, piece.box.minX - box.maxX)
                return abs(piece.box.midY - box.midY) < tall * 0.6 && gap < tall * 1.6
            }
            if let near {
                pieces[near].text += " \(text)"
                pieces[near].box = pieces[near].box.union(box)
            } else {
                pieces.append(Piece(text: text, box: box))
            }
        }
        return pieces
    }

    private static func sameRow(_ a: CGRect, _ b: CGRect) -> Bool {
        abs(a.maxY - b.maxY) < max(8, min(a.height, b.height) * 0.6)
    }

    private static func matches(_ text: String, _ pattern: String) -> Bool {
        text.range(of: pattern, options: .regularExpression) != nil
    }
}
