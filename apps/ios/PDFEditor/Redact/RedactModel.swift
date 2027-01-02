import Foundation
import Observation
import PDFKit
import SwiftUI
import WarraqCore

/// Redact: marks laid on the pages — a word tapped, text dragged over, an
/// area drawn, or every match of a search — reviewed, then applied by the
/// core (`redact.apply`), which takes out what lies under them: the glyphs,
/// the pixels, the drawings, the annotations and the replacement text that
/// would still say what they said. Not covered: gone from the file.
///
/// The marks are this model's until they are applied; the file does not
/// change. Applying writes the file **whole** (an incremental update would
/// keep what was cut in the revision under it), so it is irreversible once
/// saved — the app says so before it applies — and until Save it is a step
/// of undo like every other change. Hidden information (metadata,
/// attachments, scripts, hidden layers…) is the core's `redact.inspect` and
/// `redact.scrub`, as on the desktop.
@MainActor @Observable
final class RedactModel {
    /// How a tap or a drag on the page marks.
    enum Mode: String, CaseIterable, Identifiable {
        /// A tap marks a word; a drag, the text it crosses.
        case text
        /// A drag marks the box it draws, whatever is in it.
        case area

        var id: String { rawValue }

        var title: LocalizedStringKey {
            switch self {
            case .text: "Mark text"
            case .area: "Mark an area"
            }
        }

        var symbol: String {
            switch self {
            case .text: "character.cursor.ibeam"
            case .area: "rectangle.dashed"
            }
        }
    }

    /// One thing marked: its boxes on one page, in the page's stored space
    /// (points from the crop box's top-left, y down, before `/Rotate`) —
    /// where the core's search answers glyph boxes and `redact.apply` takes
    /// them — and what the core reads under it, to list it by.
    struct Mark: Identifiable, Equatable, Sendable {
        let id: UUID
        let page: Int
        var rects: [CGRect]
        var label: String
        let kind: Kind

        enum Kind: String, Sendable {
            case text
            case area
            case found
        }
    }

    /// A match of the search, as `redact.find` answers it.
    struct Match: Decodable, Equatable, Identifiable, Sendable {
        let page: Int
        let text: String
        let before: String
        let after: String
        let kind: String
        let pageMark: Bool
        let rects: [StoredRect]

        var id: String { "\(page)-\(rects.first.map { "\($0.x),\($0.y)" } ?? text)-\(before.count)" }
        /// The reader knows where its glyphs are: it can be marked.
        var isPlaced: Bool { !rects.isEmpty }
    }

    /// What the core says a file carries besides its pages.
    struct Finding: Decodable, Equatable, Identifiable, Sendable {
        let kind: String
        let count: Int
        let details: [Detail]

        var id: String { kind }

        struct Detail: Decodable, Equatable, Sendable {
            var word: String?
            var subtype: String?
            var property: String?
            var value: String?
            var name: String?
            var count: Int?
        }
    }

    struct Report: Decodable, Equatable, Sendable {
        let findings: [Finding]
        let revisions: Int
        let unreachable: Int
        let signed: Bool
        let `protected`: Bool
    }

    /// What `redact.apply` took out, said back to the person.
    struct Applied: Decodable, Equatable, Sendable {
        let pages: Int
        let glyphs: Int
        let runs: Int
        let images: Int
        let imagesRemoved: Int
        let paths: Int
        let annotations: Int
        /// Bookmarks, and properties of the document, that still say words that
        /// were under a mark: they are no part of a page, so they stay.
        let bookmarksSaying: Int
        let propertiesSaying: Int
        let signed: Bool
    }

    /// The ready-made patterns `redact.find` knows.
    static let patterns = ["email", "phone", "nationalId", "iban", "card", "date"]

    let model: DocumentModel
    weak var undoManager: UndoManager?
    var mode: Mode = .text
    private(set) var marks: [Mark] = []
    /// The mark picked on the page or in the list (Delete removes it).
    var selected: UUID?
    /// True while the core is reading or rewriting.
    private(set) var working = false
    var error: LocalizedStringKey?
    /// What the last application took out, until it is read.
    var applied: Applied?
    /// Counts the changes made here, for the haptic and the tests.
    private(set) var changes = 0
    /// The marks whose boxes the core is still fitting to their words:
    /// applying waits for them, or it would go by the rough ones.
    @ObservationIgnored private var fitting: [UUID: Task<Void, Never>] = [:]

    // The search.
    var query = ""
    var chosenPatterns: Set<String> = []
    var custom = ""
    private(set) var matches: [Match] = []
    private(set) var total = 0
    private(set) var searched = false
    var chosenMatches: Set<String> = []

    /// A page's own number in the file, and where its boxes are measured from.
    private struct Place: Decodable, Equatable {
        let id: Int
        let left: CGFloat
        let top: CGFloat
    }

    /// The pages as they were when the marks were laid or last moved, and
    /// the document's revision then.
    @ObservationIgnored private var places: [Place] = []
    @ObservationIgnored private var placedAt: Int?
    /// Marks whose page was taken out: back with it, if Undo brings it back.
    @ObservationIgnored private var away: [(mark: Mark, place: Place)] = []
    /// The document changed under the marks since they were laid.
    @ObservationIgnored private var unsure = false

    // Hidden information.
    private(set) var report: Report?
    var chosenFindings: Set<String> = []

    init(model: DocumentModel) {
        self.model = model
    }

    /// A protected file is written whole by a redaction, which would lose
    /// its password: the core refuses it, and so does the interface, first.
    var isProtected: Bool {
        model.password != nil || model.metadata?.encrypted == true
    }

    // MARK: - Marks

    func marks(onPage index: Int) -> [Mark] {
        marks.filter { $0.page == index }
    }

    /// Adds a mark over `rects` (stored space) and labels it with what the
    /// core reads under it — in logical order, Arabic as it is read. The boxes
    /// of text come from the page view, as tall as its font says: the core
    /// answers the ones that hold all of those words and nothing beside them,
    /// the same as for words that were searched for.
    func mark(rects: [CGRect], onPage index: Int, kind: Mark.Kind) async {
        let boxes = rects.filter { $0.width >= 1 && $0.height >= 1 }
        guard !boxes.isEmpty else { return }
        guard await follow() else {
            error = PagesModel.describe(Self.unplaced)
            return
        }
        let mark = Mark(id: UUID(), page: index, rects: boxes, label: "", kind: kind)
        marks.append(mark)
        selected = mark.id
        changes += 1
        let fit = Task {
            // Asked again when the file changed meanwhile: the answer would be
            // for the place the words had before.
            for _ in 0..<3 {
                guard let now = marks.first(where: { $0.id == mark.id }) else { return }
                let revision = model.revision
                let label: String
                let own: [CGRect]
                if kind == .text, let found = await words(in: now.rects, onPage: now.page) {
                    (label, own) = found
                } else {
                    (label, own) = (await text(under: now.rects, onPage: now.page), now.rects)
                }
                guard model.revision == revision else {
                    guard await follow() else { return }
                    continue
                }
                guard let at = marks.firstIndex(where: { $0.id == mark.id }) else { return }
                marks[at].label = label
                marks[at].rects = own
                return
            }
        }
        fitting[mark.id] = fit
        await fit.value
        fitting[mark.id] = nil
    }

    /// The words with their letters in `rects`, and their own boxes
    /// (`redact.words`); nil where the core reads none there.
    private func words(in rects: [CGRect], onPage index: Int) async -> (text: String, rects: [CGRect])? {
        struct Args: Encodable { let page: Int; let boxes: [Box] }
        struct Answer: Decodable { let text: String; let rects: [StoredRect] }
        guard let core = await model.readyEngine(),
              let reply = try? await core.call(op: "redact.words", args: Args(page: index, boxes: rects.map(Box.init))),
              let answer = try? reply.decode(Answer.self), !answer.rects.isEmpty else { return nil }
        return (answer.text, answer.rects.map(\.cgRect))
    }

    /// A box as the core's redaction takes it.
    private struct Box: Encodable {
        let x: Float, y: Float, width: Float, height: Float

        init(_ rect: CGRect) {
            (x, y, width, height) = (Float(rect.minX), Float(rect.minY), Float(rect.width), Float(rect.height))
        }
    }

    /// What the core reads under boxes of a page (`view.text`): the chars
    /// whose middle is inside, one line of the page per line.
    func text(under rects: [CGRect], onPage index: Int) async -> String {
        struct Args: Encodable { let page: Int; let boxes: [Box] }
        struct Answer: Decodable { let text: String }
        guard let core = await model.readyEngine() else { return "" }
        let reply = try? await core.call(op: "view.text", args: Args(page: index, boxes: rects.map(Box.init)))
        return (try? reply?.decode(Answer.self).text)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    }

    func remove(_ id: UUID) {
        marks.removeAll { $0.id == id }
        if selected == id { selected = nil }
        changes += 1
    }

    func removeAll() {
        marks.removeAll()
        away.removeAll()
        selected = nil
        changes += 1
    }

    /// The marks drawn on a page, for the layers to redraw on: the mode,
    /// what is marked and where, and what is picked.
    var signature: String {
        ([mode.rawValue, selected?.uuidString ?? "", "\(model.revision)"]
            + marks.map { "\($0.id)@\($0.page) \($0.rects)" }).joined(separator: "|")
    }

    // MARK: - Marks and the pages under them

    /// The document changed. Marks left for later stay on their own pages.
    func documentChanged() {
        guard !marks.isEmpty || !away.isEmpty || !matches.isEmpty else { return }
        Task { await follow() }
    }

    /// Moves every mark with its page: to the page's new number, and by what
    /// was cropped off it. A mark knew its page only by number, so once a
    /// page before it was deleted it lay on the next one, and Apply took out
    /// that page's words while the list still named the first one's
    /// (2027-01-01). What a search found is found again. False when the core
    /// did not say where the pages are: nothing may be taken out by the old
    /// numbers then.
    @discardableResult
    func follow() async -> Bool {
        while model.revision != placedAt {
            struct Answer: Decodable { let pages: [Place] }
            let revision = model.revision
            guard let core = await model.readyEngine(), let reply = try? await core.call(op: "pages.places"),
                  let now = try? reply.decode(Answer.self).pages else { return false }
            guard model.revision == revision else { continue }
            let before = places
            places = now
            placedAt = revision
            clearSearch()
            guard !before.isEmpty, !marks.isEmpty || !away.isEmpty else { continue }
            unsure = true
            var here: [Mark] = []
            var gone: [(mark: Mark, place: Place)] = []
            let laid = marks.filter { before.indices.contains($0.page) }.map { (mark: $0, place: before[$0.page]) }
            for (mark, place) in laid + away {
                if let moved = Self.moved(mark, from: place, among: now) {
                    here.append(moved)
                } else {
                    gone.append((mark, place))
                }
            }
            marks = here
            away = gone
            if let id = selected, !here.contains(where: { $0.id == id }) { selected = nil }
        }
        return true
    }

    /// Other words are under a mark than the ones it is listed by.
    private struct WordsMoved: Error {}

    private static let unplaced = CoreError.badReply("where the pages are is not known")

    private static func moved(_ mark: Mark, from place: Place, among pages: [Place]) -> Mark? {
        // A file may list one page twice: the one nearest to where it was.
        let found = pages.indices.filter { pages[$0].id == place.id }.min { abs($0 - mark.page) < abs($1 - mark.page) }
        guard let found else { return nil }
        let rects = mark.rects.map { $0.offsetBy(dx: place.left - pages[found].left, dy: pages[found].top - place.top) }
        return Mark(id: mark.id, page: found, rects: rects, label: mark.label, kind: mark.kind)
    }

    /// Whether every mark still lies over the words it is listed by, asked
    /// when the document changed under them: a line added in Edit PDF moves
    /// the words below it. One that does not is picked and listed by what is
    /// under it now, for the person to look at before anything is taken out.
    /// A part of its word is not its word: a letter typed earlier in the line
    /// moves it half out from under its mark, and "Had" stayed readable in a
    /// file said to be redacted (the judge, 2027-01-01).
    private func stillOverTheirWords() async -> Bool {
        guard unsure else { return true }
        func letters(_ text: String) -> String {
            String(String.UnicodeScalarView(text.unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) && !$0.properties.isDiacritic }))
        }
        var other: UUID?
        for mark in marks {
            // `view.text` takes a letter whose middle is up to 0.75 points
            // outside a box, and a redaction does not: asked of the box that
            // much smaller, no letter counts here that would stay in the file.
            let inner = mark.rects.map { $0.insetBy(dx: min(0.75, $0.width / 4), dy: min(0.75, $0.height / 4)) }
            let now = await text(under: inner, onPage: mark.page)
            guard letters(mark.label) != letters(now), let at = marks.firstIndex(where: { $0.id == mark.id }) else { continue }
            marks[at].label = now
            other = other ?? mark.id
        }
        unsure = false
        guard let other else { return true }
        selected = other
        return false
    }

    /// Asks the core about the file as it stands. The pen's strokes and what
    /// is typed in the form's boxes go into it first, and it is asked again
    /// when the file changed meanwhile: an answer made from the older file,
    /// put in its place, would take the change back.
    private func ask(_ job: @MainActor () async throws -> Reply) async throws -> Reply {
        for _ in 0..<3 {
            await model.takeWorkInHand()
            guard await follow() else { throw Self.unplaced }
            let revision = model.revision
            let reply = try await job()
            if model.revision == revision { return reply }
        }
        throw CoreError.badReply("the document kept changing")
    }

    // MARK: - Search

    var canSearch: Bool {
        !query.trimmingCharacters(in: .whitespaces).isEmpty || !chosenPatterns.isEmpty
            || !custom.trimmingCharacters(in: .whitespaces).isEmpty
    }

    /// Finds the words and patterns as the find bar does (Arabic-aware:
    /// diacritics ignored, alef, taa marbuta, yaa and digit forms unified),
    /// everywhere on every page — running heads, footers and page marks too.
    func search() async {
        guard canSearch, !working else { return }
        struct Args: Encodable { let query: String; let patterns: [String]; let custom: String? }
        struct Answer: Decodable { let matches: [Match]; let total: Int }
        working = true
        defer { working = false }
        let trimmed = custom.trimmingCharacters(in: .whitespaces)
        let patterns = Self.patterns.filter { chosenPatterns.contains($0) }
        do {
            let reply = try await ask {
                guard let core = await model.readyEngine() else { throw CoreError.closed }
                return try await core.call(op: "redact.find", args: Args(query: query, patterns: patterns, custom: trimmed.isEmpty ? nil : trimmed))
            }
            let answer = try reply.decode(Answer.self)
            matches = answer.matches
            total = answer.total
            chosenMatches = Set(answer.matches.filter(\.isPlaced).map(\.id))
        } catch {
            matches = []
            total = 0
            self.error = trimmed.isEmpty ? "The search did not finish." : "That pattern is not one the search understands."
        }
        searched = true
    }

    /// The chosen matches become marks, each over its own glyphs.
    func markChosenMatches() {
        let chosen = matches.filter { chosenMatches.contains($0.id) && $0.isPlaced }
        for match in chosen {
            marks.append(Mark(id: UUID(), page: match.page, rects: match.rects.map(\.cgRect), label: match.text, kind: .found))
        }
        chosenMatches.removeAll()
        if !chosen.isEmpty { changes += 1 }
    }

    func clearSearch() {
        matches = []
        total = 0
        searched = false
        chosenMatches.removeAll()
    }

    // MARK: - Applying

    /// Takes out what lies under every mark, through the core, and puts the
    /// file it writes in the document's place: a step of undo until Save.
    func apply() async {
        guard !marks.isEmpty, !working else { return }
        guard !isProtected else {
            error = "A protected file cannot be redacted: its password would be lost. Remove the password first."
            return
        }
        // An area takes every letter it crosses, as on the computer.
        struct Page: Encodable { let page: Int; let rects: [Box]; let byHand: Bool }
        struct Args: Encodable { let marks: [Page]; let fill: String }
        working = true
        defer { working = false }
        for fit in Array(fitting.values) { await fit.value }
        do {
            await model.takeWorkInHand()
            guard await follow() else { throw Self.unplaced }
            guard !marks.isEmpty else { return }
            let reply = try await ask {
                guard await stillOverTheirWords() else { throw WordsMoved() }
                let pages = marks.map { Page(page: $0.page, rects: $0.rects.map(Box.init), byHand: $0.kind == .area) }
                return try await Core.callStatic(op: "redact.apply", args: Args(marks: pages, fill: "#000000"), blobs: [model.bytes])
            }
            if reply.object["refused"] != nil {
                error = "A protected file cannot be redacted: its password would be lost. Remove the password first."
                return
            }
            guard let bytes = reply.blobs.first else { throw CoreError.badReply("no file") }
            let answer = try reply.decode(Applied.self)
            try await model.replace(bytes: bytes, undoManager: undoManager)
            model.tookOutForGood(undoManager: undoManager)
            marks.removeAll()
            selected = nil
            clearSearch()
            applied = answer
            changes += 1
        } catch is WordsMoved {
            error = "The document changed after this was marked, and other words are under a mark now. Look at the mark that is picked, then apply again."
        } catch {
            self.error = PagesModel.describe(error)
        }
    }

    /// Whether the file is signed: a redaction changes it after the
    /// signature, which then shows as changed. Read for the warning.
    func isSigned() async -> Bool {
        let reply = try? await Core.callStatic(op: "redact.inspect", args: PasswordArgs(password: model.password), blobs: [model.bytes])
        return (try? reply?.decode(Report.self).signed) ?? false
    }

    // MARK: - Hidden information

    /// Reports what the file carries besides its pages.
    func inspect() async {
        guard !working else { return }
        working = true
        defer { working = false }
        do {
            let reply = try await ask {
                try await Core.callStatic(op: "redact.inspect", args: PasswordArgs(password: model.password), blobs: [model.bytes])
            }
            let found = try reply.decode(Report.self)
            report = found
            // Everything found but hidden text: a scan's searchable layer is
            // invisible text, and taking it away is a choice, not a default.
            chosenFindings = Set(found.findings.map(\.kind).filter { $0 != "hiddenText" })
        } catch {
            self.error = PagesModel.describe(error)
        }
    }

    /// The chosen kinds removed; the file written whole, as the desktop does.
    func removeHidden() async {
        guard let report, !working else { return }
        guard !report.protected, !isProtected else {
            error = "A protected file cannot be cleaned: its password would be lost. Remove the password first."
            return
        }
        struct Args: Encodable { let password: String?; let remove: [String] }
        working = true
        do {
            let reply = try await ask {
                try await Core.callStatic(op: "redact.scrub", args: Args(password: model.password, remove: Array(chosenFindings).sorted()), blobs: [model.bytes])
            }
            guard reply.object["refused"] == nil, let bytes = reply.blobs.first else {
                throw CoreError.edit("refused")
            }
            try await model.replace(bytes: bytes, undoManager: undoManager)
            model.tookOutForGood(undoManager: undoManager)
            changes += 1
            working = false
            await inspect()
        } catch {
            working = false
            self.error = PagesModel.describe(error)
        }
    }

    func clearError() {
        error = nil
    }
}

/// A static operation's only argument, the file's password.
struct PasswordArgs: Encodable {
    let password: String?
}
