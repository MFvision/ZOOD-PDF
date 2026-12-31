import Foundation
import WarraqCore

/// The form's own checks of what is written into it. PDFKit and the core's
/// `forms.fill` both store any text: 31/02/2026 went into a date box and was
/// saved (2026-12-31). A reader refuses such a value on leaving the box, by
/// the box's scripts, so the same scripts are asked here first
/// (`forms.recalculate`).
enum FormChecks {
    struct Refusal: Equatable, Sendable {
        /// The field's name in the file.
        let field: String
        /// As the person knows it.
        let title: String
        let value: String
        /// The most the field takes, when it is only too long.
        let limit: Int?
    }

    private struct Scripts: Decodable {
        let keystroke: String?
        let format: String?
        let validate: String?
        let calculate: String?
    }

    private struct Field: Decodable {
        let name: String
        let type: String
        let value: String
        let tooltip: String?
        let maxLength: Int?
        let scripts: Scripts?
        let options: [String]?
        let optionLabels: [String]?

        /// What the option `value` stands for shows: a list's own script is
        /// told of the choice by it.
        func shown(_ value: String) -> String {
            guard let at = options?.firstIndex(of: value), let labels = optionLabels, at < labels.count else { return value }
            return labels[at]
        }
    }

    private struct Form: Decodable {
        let fields: [Field]
        let order: [String]?
        let documentScripts: [String]?
    }

    private struct State: Encodable {
        let name: String
        let value: String
        let keystroke: String?
        let format: String?
        let validate: String?
        let calculate: String?
        let chosen: String?
    }

    private struct Args: Encodable {
        let fields: [State]
        let order: [String]
        let changed: String
        let document: [String]
    }

    /// Which of `values` (by field name) the form would not take, in the
    /// form's order. Text fields and lists; a button takes only its own
    /// states, which the core checks as it is filled.
    @MainActor
    static func refused(_ values: [String: String], in model: DocumentModel) async throws -> [Refusal] {
        let inspected = try await Core.callStatic(op: "forms.inspect", args: PasswordArgs(password: model.password), blobs: [model.bytes])
        let form = try inspected.decode(Form.self)
        let states = form.fields.map { field -> State in
            let value = values[field.name] ?? field.value
            return State(name: field.name, value: value, keystroke: field.scripts?.keystroke,
                         format: field.scripts?.format, validate: field.scripts?.validate, calculate: field.scripts?.calculate,
                         chosen: field.type == "choice" ? field.shown(value) : nil)
        }
        var out: [Refusal] = []
        for field in form.fields where field.type == "text" || field.type == "choice" {
            guard let value = values[field.name], !value.isEmpty else { continue }
            let title = field.tooltip.flatMap { $0.isEmpty ? nil : $0 } ?? field.name
            if field.type == "text", FormBox(maxLength: field.maxLength ?? 0).isTooLong(value) {
                out.append(Refusal(field: field.name, title: title, value: value, limit: field.maxLength))
                continue
            }
            guard field.scripts?.keystroke != nil || field.scripts?.validate != nil else { continue }
            let checked = try await Core.callStatic(op: "forms.recalculate", args: Args(
                fields: states, order: form.order ?? [], changed: field.name, document: form.documentScripts ?? []))
            if checked.object["rejected"] is [String: Any] {
                out.append(Refusal(field: field.name, title: title, value: value, limit: nil))
            }
        }
        return out
    }
}
