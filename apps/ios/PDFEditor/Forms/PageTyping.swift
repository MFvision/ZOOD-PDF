import Foundation
import Observation
import PDFKit
import SwiftUI
import WarraqCore

/// What the person fills in on the page itself: PDFKit lets a box be typed
/// in, a square ticked and a list chosen from, and keeps the answer in its
/// own copy of the document, which is not what is saved. Nothing read it
/// back, so there was nothing to save and the words were gone with the
/// screen (2026-12-31).
///
/// Once a box is left, its value goes into the file the way Fill form writes
/// it (`forms.fill`): the form's own checks first, its calculations run, one
/// step of undo. Whatever reads or replaces the file waits for that (`keep`).
@MainActor @Observable
final class PageTyping {
    @ObservationIgnored private weak var model: DocumentModel?
    /// Something was filled in that the file does not have yet: the document
    /// says Edited, and offers Save, from the first letter.
    private(set) var waiting = false {
        didSet { if waiting != oldValue { model?.noteChange() } }
    }
    /// Why a value was not kept, to be said once.
    var refusal: LocalizedStringKey?

    /// A box was opened or a page tapped since the file was last compared:
    /// without it nothing is looked at, so a mark on a long document costs
    /// no reading of its form.
    @ObservationIgnored private var touched = false
    /// The box the person is typing in.
    @ObservationIgnored private weak var box: UIView?
    @ObservationIgnored private var running: Task<Void, Never>?
    /// Waits for a choice from the list that was tapped.
    @ObservationIgnored private var list: Task<Void, Never>?

    init(model: DocumentModel) {
        self.model = model
    }

    private var isTyping: Bool { box?.isFirstResponder == true }

    /// Whether `keep` may have something to do.
    var mayHaveTyped: Bool { touched || waiting || isTyping || running != nil }

    // MARK: - What the view of the pages says

    func began(in field: UIView) {
        box = field
        touched = true
    }

    func typed(in field: UIView) {
        guard field === box, !waiting else { return }
        waiting = true
    }

    func ended(in field: UIView) {
        guard field === box else { return }
        box = nil
        look()
    }

    /// A tap on a square or a list. The square is ticked by now; what is
    /// chosen from the list comes later, and PDFKit tells nobody, so the
    /// list is asked until it says something else.
    func tapped(_ widget: PDFAnnotation) {
        touched = true
        look()
        guard widget.widgetFieldType == .choice else { return }
        let document = model?.pdf
        let before = widget.widgetStringValue
        list?.cancel()
        list = Task { [weak self] in
            for _ in 0..<600 {
                try? await Task.sleep(for: .milliseconds(200))
                guard let self, !Task.isCancelled, model?.pdf === document else { return }
                // Kept in mind while the list is open: Save may be pressed next.
                touched = true
                if widget.widgetStringValue != before {
                    look()
                    return
                }
            }
        }
    }

    /// Looks a moment later, once PDFKit has put the answer in its document.
    private func look() {
        Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(150))
            guard let self, !isTyping else { return }
            start(leaving: false)
        }
    }

    // MARK: - Into the file

    /// Leaves the box being typed in, and waits until what was filled in is
    /// in the file.
    func keep() async {
        guard mayHaveTyped else { return }
        if isTyping {
            box?.resignFirstResponder()
            box = nil
            // PDFKit takes the words as the box closes.
            try? await Task.sleep(for: .milliseconds(150))
        }
        start(leaving: true)
        while let task = running {
            await task.value
            if running == task { running = nil }
        }
    }

    private func start(leaving: Bool) {
        guard touched || waiting else { return }
        let previous = running
        let task = Task { [weak self] in
            await previous?.value
            await self?.write(leaving: leaving)
        }
        running = task
        Task { [weak self] in
            await task.value
            if self?.running == task { self?.running = nil }
        }
    }

    private struct Form: Decodable { let fields: [FormModel.Field] }

    private func write(leaving: Bool) async {
        guard touched || waiting, let model, model.isReady, let shown = model.pdf else { return }
        do {
            var values: [String: String]?
            // Again, on the new bytes, when another change came in between.
            for _ in 0..<3 {
                let revision = model.revision
                let bytes = model.bytes
                let reply = try await Core.callStatic(op: "forms.inspect", args: PasswordArgs(password: model.password), blobs: [bytes])
                let fields = try reply.decode(Form.self).fields
                if values == nil {
                    guard model.revision == revision else { return }
                    values = Self.changes(shown: shown, file: Self.opened(bytes, password: model.password), fields: fields)
                }
                guard var wanted = values, !wanted.isEmpty else {
                    done()
                    return
                }
                var refused = try await FormChecks.refused(wanted, in: model)
                // A list takes its own options only. The core refuses the
                // whole fill for one that is not, and the rest would go too.
                for field in fields where field.type == "choice" && field.editable != true {
                    guard let value = wanted[field.name], !value.isEmpty, field.options?.contains(value) != true,
                          !refused.contains(where: { $0.field == field.name }) else { continue }
                    let title = field.tooltip.flatMap { $0.isEmpty ? nil : $0 } ?? field.name
                    refused.append(FormChecks.Refusal(field: field.name, title: title, value: value, limit: nil))
                }
                for one in refused { wanted[one.field] = nil }
                var result = bytes
                if !wanted.isEmpty { result = try await Self.filled(wanted, in: bytes, password: model.password) }
                // The next box was opened while this was written: taking the
                // new file now would close it under the person's fingers.
                // Leaving that one brings all of it here again.
                if isTyping, !leaving {
                    waiting = true
                    return
                }
                guard model.revision == revision else { continue }
                if let first = refused.first { refusal = Self.words(for: first) }
                done()
                if wanted.isEmpty {
                    // Nothing to write: the page shows the file's value again.
                    model.showAgain()
                } else {
                    try await model.replace(bytes: result, undoManager: model.screen.editor?.undoManager)
                }
                return
            }
            throw CoreError.badReply("the document kept changing")
        } catch {
            refusal = PagesModel.describe(error)
            done()
            // What the page shows is what is in the file.
            model.showAgain()
        }
    }

    private func done() {
        touched = isTyping
        waiting = false
    }

    private static func filled(_ values: [String: String], in bytes: Data, password: String?) async throws -> Data {
        struct Value: Encodable { let name: String; let value: String }
        struct Args: Encodable { let password: String?; let values: [Value] }
        guard let font = AppFonts.arabic else { throw CoreError.badReply("the bundled font is missing") }
        let list = values.keys.sorted().map { Value(name: $0, value: values[$0] ?? "") }
        let reply = try await Core.callStatic(op: "forms.fill", args: Args(password: password, values: list),
                                              blobs: [bytes, font] + AppFonts.more)
        guard let result = reply.blobs.first else { throw CoreError.badReply("no file") }
        return result
    }

    private static func words(for refusal: FormChecks.Refusal) -> LocalizedStringKey {
        if let limit = refusal.limit {
            return "“\(refusal.title)” takes \(limit) characters at most. It was not kept."
        }
        return "“\(refusal.value)” is not a value “\(refusal.title)” takes. It was not kept."
    }

    private static func opened(_ bytes: Data, password: String?) -> PDFDocument? {
        let document = PDFDocument(data: bytes)
        if let document, document.isLocked, let password { document.unlock(withPassword: password) }
        return document
    }

    // MARK: - What changed

    /// One field as PDFKit has it.
    private struct Held: Equatable {
        var text = ""
        var on: String?
        var button = false
    }

    /// The values PDFKit's document on screen holds that the file does not,
    /// by the core's name of the field. Both sides are read by PDFKit, so a
    /// value it only tells differently is not taken for the person's.
    static func changes(shown: PDFDocument, file: PDFDocument?, fields: [FormModel.Field]) -> [String: String] {
        guard let file, file.pageCount == shown.pageCount else { return [:] }
        let known = fields.map(\.name)
        let pages = Set(fields.filter { !$0.readOnly }.flatMap { $0.widgets.map(\.page) })
        let now = held(in: shown, pages: pages)
        let before = held(in: file, pages: pages)
        var out: [String: String] = [:]
        for (name, value) in now where before[name] != value {
            guard let core = FormBox.coreName(of: name, among: known),
                  let field = fields.first(where: { $0.name == core }), !field.readOnly else { continue }
            if value.button {
                out[core] = value.on ?? "Off"
            } else if field.type == "choice", let options = field.options, !options.contains(value.text),
                      let at = field.optionLabels?.firstIndex(of: value.text), at < options.count {
                // A list's words, where the form stores another value for them.
                out[core] = options[at]
            } else {
                out[core] = value.text
            }
        }
        return out
    }

    private static func held(in document: PDFDocument, pages: Set<Int>) -> [String: Held] {
        var out: [String: Held] = [:]
        for index in pages {
            for widget in document.page(at: index)?.annotations ?? [] where widget.type == "Widget" {
                guard let name = widget.fieldName, !name.isEmpty else { continue }
                switch widget.widgetFieldType {
                case .text, .choice:
                    // The boxes of one field say the same; the first is asked.
                    if out[name] == nil { out[name] = Held(text: widget.widgetStringValue ?? "") }
                case .button:
                    if widget.widgetControlType == .pushButtonControl { continue }
                    var held = out[name] ?? Held(button: true)
                    if widget.buttonWidgetState == .onState { held.on = widget.buttonWidgetStateString }
                    out[name] = held
                default:
                    continue
                }
            }
        }
        return out
    }
}
