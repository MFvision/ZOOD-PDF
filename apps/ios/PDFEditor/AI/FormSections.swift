import CoreGraphics
import Foundation
import WarraqCore

/// Which boxes of a page are, or may be, about somebody other than the
/// person filling it in, by what stands over them and before them: "Mobile"
/// under "Guarantor details" is the guarantor's, though its own words do not
/// say so (docs/bugs/BUGS.md, A33 and A35). The desktop's rules, `aboutOthers` in
/// `packages/ui/src/forms/blankOffers.ts`; a change there belongs here too.
enum FormSections {
    /// A box, by its name in the file, and its label, in the space the page's lines are in (y down).
    struct Placed: Equatable, Sendable {
        let id: String
        let label: String
        let rect: CGRect
        /// Its hint in the file.
        var tooltip = ""

        fileprivate var key: String { FormLabel.labelKey(label) }
        fileprivate var isRightToLeft: Bool { label.unicodeScalars.contains { (0x0600...0x06FF).contains($0.value) } }
        fileprivate var detail: FormDetail? {
            guard case .mine(let detail) = FormLabel.reading(label: label, tooltip: tooltip, name: id) else { return nil }
            return detail
        }
        fileprivate var asksForWork: Bool {
            guard case .mine(let detail) = FormLabel.read(label) else { return false }
            return ofWork.contains(detail)
        }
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

    /// "Name and signature of the approving authority" holds the label "Name"
    /// and says whose.
    private static let moreThanALabel = 4
    /// What a company's part of a form asks that is known of the person: where
    /// they work, and as what.
    private static let ofWork: Set<FormDetail> = [.employer, .crNumber, .vatNumber, .jobTitle, .employeeNo]

    /// A page of a form. `lines` are its words, cut where its boxes stand
    /// (`FormAutofill.pieces`), and `ticks` where its tick boxes are, whose
    /// words are no headings.
    struct Page: Sendable {
        var places: [Placed]
        var lines: [TextLine]
        var ticks: [CGRect] = []
    }

    private struct Piece {
        var text: String
        var box: CGRect
    }

    /// The ids of those boxes, on all the pages of a form together: the owner
    /// may be on one page and the tenant on the next.
    static func aboutOthers(_ pages: [Page]) -> Set<String> {
        let roles = pages.reduce(into: Set<FormLabel.Role>()) { $0.formUnion(self.roles(on: $1)) }
        var asked: Set<String> = []
        var ticked: [(id: String, asks: FormDetail, called: Set<String>)] = []
        for page in pages {
            let read = aboutOthers(on: page, roles: roles)
            asked.formUnion(read.asked)
            for place in page.places where !read.asked.contains(place.id) {
                guard let called = read.called[place.id], let detail = place.detail else { continue }
                // One name, in either language.
                ticked.append((place.id, detail == .nameArabic ? .nameEnglish : detail, called))
            }
        }
        // "Patient" and "Insured" are each the person on a form that has one
        // of them. Where both are asked for the same, they may be two people,
        // and nothing here says which one is the person (A37, 2026-12-31).
        for one in ticked where !one.called.contains(FormLabel.you) {
            if ticked.contains(where: { $0.asks == one.asks && $0.called.isDisjoint(with: one.called) }) { asked.insert(one.id) }
        }
        return asked
    }

    /// The same for a form of one page.
    static func aboutOthers(_ places: [Placed], lines: [TextLine]) -> Set<String> {
        aboutOthers([Page(places: places, lines: lines)])
    }

    /// Everybody a page names who might be the person filling it in.
    private static func roles(on page: Page) -> Set<FormLabel.Role> {
        var said: Set<FormLabel.Role> = []
        for piece in headings(of: page.places, among: joined(page.lines)) where !FormLabel.isLetterhead(piece.text) {
            said.formUnion(FormLabel.roles(in: piece.text))
        }
        for place in page.places {
            let reads = FormLabel.read(place.label)
            // "Employer" asks the tenant where they work; "Seller name" says
            // there is a seller. «المستفيد» with an account is whoever is paid.
            if reads == .other || FormLabel.namesTheFiller(place.label) {
                said.formUnion(FormLabel.roles(in: place.label))
            } else if case .mine(let detail) = reads, detail.isOfABank {
                said.insert(.paid)
            }
        }
        return said
    }

    /// The short lines of a page that are no box's label, from the top down.
    private static func headings(of places: [Placed], among pieces: [Piece]) -> [Piece] {
        let labels = places.map(\.key).filter { !$0.isEmpty }.map { (text: " \($0) ", words: $0.split(separator: " ").count) }
        return pieces
            .filter { piece in
                guard piece.text.split(whereSeparator: \.isWhitespace).count <= headingWords, matches(piece.text, #"\p{L}{2}"#) else { return false }
                let said = FormLabel.labelKey(piece.text), words = said.split(separator: " ").count
                return said.isEmpty || !labels.contains {
                    $0.text.contains(" \(said) ") || (" \(said) ".contains($0.text) && words - $0.words < moreThanALabel)
                }
            }
            .sorted { $0.box.minY < $1.box.minY }
    }

    /// Whether what follows a heading is the person's whatever stands above
    /// it: "Personal details".
    private static func settles(_ text: String) -> Bool {
        FormLabel.title(text) == .notATitle && FormLabel.namesTheFiller(text) && !FormLabel.headsTheOffice(text)
            && !FormLabel.headsAnUnknown(text)
    }

    /// The boxes of one page that are asked about, and what the others are
    /// said to be: what each box's label calls the person, or the one before
    /// it under the same heading, or the heading.
    private static func aboutOthers(on page: Page, roles: Set<FormLabel.Role>) -> (asked: Set<String>, called: [String: Set<String>]) {
        var out: Set<String> = []
        var called: [String: Set<String>] = [:]
        let places = page.places
        let pieces = joined(page.lines)
        let headings = Self.headings(of: places, among: pieces)
        // "Owner" is the person where nobody else on the form could be.
        func alone(_ party: Int) -> Bool {
            roles.allSatisfy { $0 == .party(party) || ($0 == .paid && !FormLabel.isPaid(party)) }
        }
        func standsBeside(_ piece: Piece, _ rect: CGRect) -> Bool {
            abs(piece.box.midY - rect.midY) < max(rect.height, piece.box.height) * 0.7
        }
        let written = places.sorted { $0.rect.maxY < $1.rect.maxY }

        // From the top down: the short lines since the last box are the
        // heading of those that follow.
        var sections: [(aboutAnother: Bool, ofTheCompany: Bool, maybeByTitle: Bool, called: Set<String>, places: [Placed])] = []
        var next = 0
        var last: CGRect?
        for (at, place) in written.enumerated() {
            var group: [Piece] = []
            while next < headings.count, headings[next].box.midY < place.rect.maxY {
                let piece = headings[next]
                next += 1
                // On the line of a box it stands with that box, and heads nothing.
                if !written.contains(where: { standsBeside(piece, $0.rect) }) { group.append(piece) }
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
                let own = group.indices.last { titles[$0] != .notATitle || settles(group[$0].text) } ?? -1
                // Only what comes after those counts. The name over the first
                // part is that of whoever made the form.
                let after = group.indices
                    .filter { $0 > own && titles[$0] == .notATitle && !(sections.isEmpty && FormLabel.isLetterhead(group[$0].text)) }
                    .map { group[$0] }
                let parties = heads.map(FormLabel.headsAParty)
                let another = zip(heads, parties).contains { $0.1 == nil && FormLabel.namesAnotherPerson($0.0) }
                    || after.contains { FormLabel.headsTheOffice($0.text) }
                let unknown = after.contains { piece in
                    FormLabel.headsAnUnknown(piece.text) && !page.ticks.contains { standsBeside(piece, $0) }
                }
                sections.append((
                    aboutAnother: another || unknown || parties.compactMap { $0 }.contains { !alone($0) },
                    ofTheCompany: heads.contains(where: FormLabel.headsTheCompany),
                    maybeByTitle: titles.contains(.maybeAnother) && !heads.contains(where: FormLabel.namesTheFiller),
                    called: heads.reduce(into: []) { $0.formUnion(FormLabel.called(in: $1)) },
                    places: []
                ))
            }
            sections[sections.count - 1].places.append(place)
            let itself = FormLabel.called(in: place.label)
            if !itself.isEmpty { sections[sections.count - 1].called = itself }
            let section = sections[sections.count - 1]
            if !section.called.isEmpty { called[place.id] = section.called }
            if section.aboutAnother {
                out.insert(place.id)
            } else if section.maybeByTitle || section.ofTheCompany, !FormLabel.namesTheFiller(place.label),
                      !(section.ofTheCompany && place.asksForWork) {
                out.insert(place.id)
            }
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
        return (out, called)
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
