import Foundation
import Observation
import PDFKit
import WarraqCore

/// A text field the form has, as PDFKit lists it, with the words printed
/// beside it from the core's reading of the page (the label a person sees).
struct FillableField: Identifiable, Equatable, Sendable {
    let name: String
    let label: String
    let tooltip: String
    let current: String
    /// Zero-based.
    let page: Int
    /// In the core's stored space (points from the crop box's top-left,
    /// y down, before `/Rotate`), where its text lines are.
    let rect: CGRect
    /// What the box takes: how many characters, a date in which order.
    var box = FormBox()
    /// What stands over it or before it says it is, or may be, about
    /// somebody else (`FormSections`): a detail of the person's is shown for
    /// it, never turned on.
    var asked = false

    var id: String { name }

    var description: FieldDescription {
        FieldDescription(name: name, label: label.isEmpty ? tooltip : label, current: current, page: page + 1, tooltip: tooltip)
    }
}

/// One value proposed for a field, where it came from, and whether the
/// person wants it written. Nothing is written until they say so.
struct FillProposal: Identifiable, Equatable, Sendable {
    enum Source: Equatable, Sendable {
        case profile(ProfileKey)
        case document
    }

    let field: FillableField
    var value: String
    let source: Source
    /// On for an empty field; off for one that already holds a value, so
    /// replacing what is there is the person's own choice.
    var accepted: Bool

    var id: String { field.name }

    /// The value the form refused when Fill was pressed (a day that does
    /// not exist), until it is changed.
    var refused: String?
    var isRefused: Bool { refused == value }

    /// Longer than its box takes: shown, and never written cut.
    var tooLong: Bool { field.box.isTooLong(value) }

    /// The person's own detail in a box that may be about somebody else:
    /// theirs to turn on, once they have looked.
    var needsALook: Bool {
        if case .profile = source { return field.asked && !accepted }
        return false
    }

    /// Whether Fill writes it.
    var goesIn: Bool { accepted && !tooLong && !isRefused && !value.trimmingCharacters(in: .whitespaces).isEmpty }
}

/// Values the form's own checks do not take: nothing was written.
struct FormValuesRefused: Error, Equatable {
    let fields: Set<String>
}

/// Reads the form's fields, asks the engine which detail fills which, and
/// keeps only what the profile or the document actually says.
enum FormAutofill {
    /// How far from a field its label may be, in points.
    static let near: CGFloat = 160
    /// Words printed inside the field's own box count as this far from it:
    /// nearer than a line above, further than a label beside it.
    private static let inside: CGFloat = 30

    /// Whether there is any text field to type into. Looks at the opening
    /// pages: enough for a form, and quick on a book.
    static func hasTextFields(_ pdf: PDFDocument?, pages limit: Int = 50) -> Bool {
        guard let pdf else { return false }
        return (0..<min(pdf.pageCount, limit)).contains { index in
            pdf.page(at: index)?.annotations.contains { $0.type == "Widget" && $0.widgetFieldType == .text && !$0.isReadOnly } ?? false
        }
    }

    /// The text fields a person can type into, each with its label.
    @MainActor
    static func fields(in model: DocumentModel) async -> [FillableField] {
        await model.typing.keep()
        guard let pdf = model.pdf else { return [] }
        var found: [FillableField] = []
        var seen: Set<String> = []
        let takes = await FormBox.all(in: model)
        let known = Array(takes.keys)
        var pages: [FormSections.Page] = []
        for index in 0..<pdf.pageCount {
            guard let page = pdf.page(at: index) else { continue }
            let all = page.annotations.filter { $0.type == "Widget" }
            let widgets = all.filter { $0.widgetFieldType == .text }
            if widgets.isEmpty { continue }
            let frame = PageSpace.Frame(page: page)
            // The boxes that are written in. Not the tick boxes: they stand
            // among the words of a line.
            let written = all.filter { [.text, .choice, .signature].contains($0.widgetFieldType) }
            let boxes = written.map { storedRect(fromUser: $0.bounds, in: frame) }
            let lines = pieces(of: await spannedLines(of: index, in: model), at: boxes)
            let first = found.count
            for widget in widgets {
                guard let name = widget.fieldName, !name.isEmpty, !seen.contains(name) else { continue }
                if widget.isReadOnly { continue }
                seen.insert(name)
                let rect = storedRect(fromUser: widget.bounds, in: frame)
                let current = String((widget.widgetStringValue ?? "").prefix(200))
                let others = zip(written, boxes).filter { $0.0 !== widget }.map { $0.1 }
                var label = labelFor(rect: rect, lines: lines, others: others, current: current)
                // What the field holds is drawn on the page too: not part of
                // its label.
                if !current.isEmpty { label = label.replacingOccurrences(of: current, with: "").trimmingCharacters(in: .whitespaces) }
                let tooltip = (widget.value(forAnnotationKey: PDFAnnotationKey(rawValue: "/TU")) as? String) ?? ""
                found.append(FillableField(name: name, label: label, tooltip: String(tooltip.prefix(120)),
                                           current: current, page: index, rect: rect,
                                           box: FormBox.coreName(of: name, among: known).flatMap { takes[$0] } ?? FormBox(maxLength: widget.maximumLength)))
            }
            pages.append(FormSections.Page(
                places: found[first...].map { FormSections.Placed(id: $0.name, label: $0.label, rect: $0.rect, tooltip: $0.tooltip) },
                lines: lines,
                ticks: all.filter { $0.widgetFieldType == .button }.map { storedRect(fromUser: $0.bounds, in: frame) }))
        }
        // "Mobile" under "Guarantor details" is the guarantor's. Away from the
        // screen: a long form has a great many lines to read.
        let read = pages
        let others = await Task.detached { FormSections.aboutOthers(read) }.value
        for at in found.indices where others.contains(found[at].name) { found[at].asked = true }
        return found
    }

    /// The page's lines, each with where its chars were drawn (`view.lines`).
    @MainActor
    private static func spannedLines(of index: Int, in model: DocumentModel) async -> [TextLine] {
        struct Lines: Decodable { let lines: [TextLine] }
        guard let engine = model.engine else { return [] }
        if let reply = try? await engine.call(op: "view.lines", args: ["page": index]), let answer = try? reply.decode(Lines.self) {
            return answer.lines
        }
        return (try? await engine.textLines(page: index)) ?? []
    }

    private static func hasLetters(_ text: String) -> Bool {
        text.unicodeScalars.contains(where: \.properties.isAlphabetic)
    }

    private static func inBand(_ box: CGRect, _ line: TextLine) -> Bool {
        box.midY >= CGFloat(line.y) - 2 && box.midY <= CGFloat(line.y + line.height) + 2
    }

    /// The page's lines cut where a form cuts them: at the boxes standing in
    /// them, and at a gap as wide as a column's. "Date of birth ____ Phone
    /// ____ Email ____" is one line of text, and every field of it had the
    /// whole line for its label (2026-12-31). A line whose chars' places are
    /// not known stays whole. The desktop's `linePieces`.
    static func pieces(of lines: [TextLine], at boxes: [CGRect]) -> [TextLine] {
        struct Drawn {
            let at: Int
            let x0: CGFloat
            let x1: CGFloat
        }
        return lines.flatMap { line -> [TextLine] in
            let chars = Array(line.text.unicodeScalars)
            let spans = line.spans ?? []
            guard !chars.isEmpty, spans.count == chars.count, spans.allSatisfy({ $0.count == 2 }) else { return [line] }
            let here = boxes.filter { inBand($0, line) }
            // Which box a char stands in (below zero), or how many boxes are
            // to its left.
            func zone(_ x: CGFloat) -> Int {
                if let box = here.firstIndex(where: { x >= $0.minX && x <= $0.maxX }) { return -1 - box }
                return here.count { $0.maxX < x }
            }
            let drawn = chars.indices
                .filter { !chars[$0].properties.isWhitespace }
                .map { Drawn(at: $0, x0: CGFloat(spans[$0][0]), x1: CGFloat(spans[$0][1])) }
                .sorted { ($0.x0, $0.at) < ($1.x0, $1.at) }
            var cut: [[Drawn]] = []
            var within: Int?
            var end = -CGFloat.infinity
            for one in drawn {
                let at = zone((one.x0 + one.x1) / 2)
                if within != at || one.x0 - end > CGFloat(line.height) * 2 { cut.append([]) }
                cut[cut.count - 1].append(one)
                within = at
                end = max(end, one.x1)
            }
            if cut.count < 2 { return [line] }
            return cut.compactMap { piece -> TextLine? in
                // Back in reading order, with the spaces the line has between them.
                let own = Set(piece.map(\.at))
                var text = String.UnicodeScalarView()
                for at in chars.indices { text.append(own.contains(at) ? chars[at] : " ") }
                let words = String(text).split(whereSeparator: \.isWhitespace).joined(separator: " ")
                guard hasLetters(words) else { return nil }
                let left = piece.map(\.x0).min() ?? 0
                let right = piece.map(\.x1).max() ?? left
                let arabic = words.unicodeScalars.contains { (0x0600...0x06FF).contains($0.value) }
                return TextLine(text: words, x: Float(left), y: line.y, width: Float(right - left), height: line.height,
                                direction: arabic ? "rtl" : "ltr")
            }
        }
    }

    /// The label of a field whose box is `rect`: the words on the same band
    /// of the page closest to it — those before it in their own direction
    /// (to its right in Arabic) first, or the words in the box itself — or
    /// failing that, just above it. `lines` are the page's `pieces`,
    /// `others` the boxes of the other fields: words with another box
    /// between them and this one, or standing before another box, are that
    /// one's label. The desktop's `labelFor`.
    static func labelFor(rect: CGRect, lines: [TextLine], others: [CGRect] = [], current: String = "") -> String {
        var best: (line: TextLine, distance: CGFloat)?
        for line in lines {
            let text = line.text.trimmingCharacters(in: .whitespaces)
            if text.isEmpty { continue }
            let x = CGFloat(line.x), right = x + CGFloat(line.width)
            let bottom = CGFloat(line.y + line.height)
            // Inside another field: what that one holds.
            if others.contains(where: { inBand($0, line) && x >= $0.minX - 4 && right <= $0.maxX + 4 }) { continue }
            let rtl = line.isRightToLeft
            var distance: CGFloat
            if inBand(rect, line) {
                let gap: CGFloat = x >= rect.maxX ? x - rect.maxX : (right <= rect.minX ? rect.minX - right : 0)
                if gap == 0, x < rect.maxX - 4, right > rect.minX + 4 {
                    // What the field holds is drawn in it: no label.
                    if !current.isEmpty, !hasLetters(text.replacingOccurrences(of: current, with: "")) { continue }
                    distance = x >= rect.minX - 4 && right <= rect.maxX + 4 ? inside : 10
                } else {
                    // The label comes first in its line's direction: to the right in Arabic.
                    let before = rtl ? x >= rect.maxX - 4 : right <= rect.minX + 4
                    let taken = others.contains { box in
                        guard inBand(box, line) else { return false }
                        if x >= rect.maxX - 4 ? (box.midX > rect.maxX && box.midX < x) : (box.midX < rect.minX && box.midX > right) { return true }
                        return !before && (rtl ? box.midX < x : box.midX > right)
                    }
                    if taken || gap > near { continue }
                    // Before the box on its own line: nearer than anything
                    // above it, however wide the column.
                    distance = before ? gap / 4 : gap + near / 2
                }
            } else if bottom <= rect.minY + 2, rect.minY - bottom < 40, x < rect.maxX, right > rect.minX {
                let beside = others.contains { box in
                    inBand(box, line) && (rtl ? x >= box.maxX - 4 && x - box.maxX < near : right <= box.minX + 4 && box.minX - right < near)
                }
                if beside { continue }
                distance = rect.minY - bottom + near / 4
            } else {
                continue
            }
            if distance <= near, best == nil || distance < best!.distance {
                best = (line, distance)
            }
        }
        return best.map { String($0.line.text.trimmingCharacters(in: .whitespaces).prefix(120)) } ?? ""
    }

    /// An annotation's bounds (PDF user space, y up) in the core's stored
    /// space — the inverse of `PageSpace.userRect(fromStored:in:)` — so a
    /// field and the lines beside it are compared in one space.
    static func storedRect(fromUser r: CGRect, in frame: PageSpace.Frame) -> CGRect {
        CGRect(x: r.minX - frame.crop.minX, y: frame.crop.maxY - r.maxY, width: r.width, height: r.height)
    }

    /// Asks the engine, then keeps only assignments the profile or the
    /// document really answers: a profile key must hold a value, a quote
    /// must appear in the document's text. Anything else is dropped.
    static func propose(fields: [FillableField], profile: Profile, documentText: String, engine: any AIEngine) async throws -> [FillProposal] {
        if fields.isEmpty { return [] }
        let assignments = try await engine.assign(fields: fields.map(\.description), profileKeys: profile.filledKeys, documentText: documentText)
        return check(assignments, fields: fields, profile: profile, documentText: documentText)
    }

    /// The never-invent rule, as code.
    static func check(_ assignments: [FieldAssignment], fields: [FillableField], profile: Profile, documentText: String) -> [FillProposal] {
        let byName = Dictionary(fields.map { ($0.name, $0) }, uniquingKeysWith: { first, _ in first })
        var out: [FillProposal] = []
        var done: Set<String> = []
        for assignment in assignments {
            guard let field = byName[assignment.field], !done.contains(field.name) else { continue }
            let proposal: FillProposal
            if let key = assignment.profileKey {
                let value = profile.value(key)
                guard !value.isEmpty, asks(field, for: key) else { continue }
                var accepted = field.current.isEmpty && !field.asked
                if key == .dateOfBirth {
                    // A Hijri box is not given the date in another calendar.
                    if field.box.hijri { continue }
                    // Kept in a way that cannot be read for sure: the
                    // person looks at it before it goes into a date box.
                    if field.box.datePattern != nil, FormBox.day(value) == nil { accepted = false }
                }
                let fitted = field.box.fitted(value)
                proposal = FillProposal(field: field, value: fitted, source: .profile(key), accepted: accepted && !field.box.isTooLong(fitted))
            } else if let quote = assignment.documentQuote?.trimmingCharacters(in: .whitespacesAndNewlines), !quote.isEmpty, quote.count <= 200,
                      documentText.contains(quote) {
                proposal = FillProposal(field: field, value: quote, source: .document,
                                        accepted: field.current.isEmpty && !field.box.isTooLong(quote))
            } else {
                continue
            }
            // What the field already says is not a proposal.
            if proposal.value == field.current.trimmingCharacters(in: .whitespacesAndNewlines) { continue }
            out.append(proposal)
            done.insert(field.name)
        }
        return out
    }

    /// Whether a box may take the person's own `key`. The model picks a
    /// detail for a box by its words and does not always see whose it is:
    /// "Manager name" was offered the person's own name (2026-12-31). A box
    /// that names somebody else, or asks for another detail, does not take
    /// it, whatever the model says; one whose words are not known is left to
    /// the model, and to the person's own look at it.
    static func asks(_ field: FillableField, for key: ProfileKey) -> Bool {
        switch FormLabel.reading(label: field.label, tooltip: field.tooltip, name: field.name) {
        case .unknown: true
        case .other, .unsure: false
        case let .mine(detail):
            detail.kept == key || ([.nameArabic, .nameEnglish].contains(detail) && [.nameArabic, .nameEnglish].contains(key))
        }
    }

    /// Writes the accepted values into the fields through the core, as Fill
    /// form does (`forms.fill`): the values stored, the form's calculations
    /// run, each drawn shaped in the bundled Arabic face — an incremental
    /// update, and one step of undo. Not through PDFKit: it writes the page's
    /// fonts again without their letters' meanings, and after an autofill the
    /// form's own printed Arabic could not be searched or copied, nor its
    /// labels read (seen on iOS's simulator, 2026-12-31).
    @MainActor
    static func write(_ proposals: [FillProposal], into model: DocumentModel, undoManager: UndoManager?) async throws -> Int {
        let accepted = proposals.filter(\.goesIn)
        if accepted.isEmpty { return 0 }
        let known = Array(await FormBox.all(in: model).keys)
        var values: [String: String] = [:]
        // The name the core has for each field, and ours for it.
        var ours: [String: String] = [:]
        for proposal in accepted {
            guard let name = FormBox.coreName(of: proposal.field.name, among: known) else { continue }
            values[name] = proposal.value
            ours[name] = proposal.field.name
        }
        if values.isEmpty { return 0 }
        // The form's own checks are asked first, and nothing is written while
        // one value is not what the form takes.
        let refused = try await FormChecks.refused(values, in: model)
        if !refused.isEmpty { throw FormValuesRefused(fields: Set(refused.compactMap { ours[$0.field] })) }
        guard let font = AppFonts.arabic else { throw CoreError.badReply("the bundled font is missing") }
        struct Value: Encodable { let name: String; let value: String }
        struct Args: Encodable { let password: String?; let values: [Value] }
        let list = values.keys.sorted().map { Value(name: $0, value: values[$0] ?? "") }
        let reply = try await Core.callStatic(op: "forms.fill", args: Args(password: model.password, values: list), blobs: [model.bytes, font] + AppFonts.more)
        guard let bytes = reply.blobs.first else { throw CoreError.badReply("no file") }
        try await model.replace(bytes: bytes, undoManager: undoManager)
        return values.count
    }
}
