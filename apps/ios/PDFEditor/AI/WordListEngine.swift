import Foundation

/// Autofill without a model: the words printed beside a field say which
/// detail it asks for, from a list in Arabic and English (`FormLabel`). It answers for the fields only; it writes nothing and guesses nothing.
struct WordListEngine: AIEngine {
    let name = ""

    func reply(instructions: String, prompt: String) async throws -> String {
        throw AIEngineError.unavailable(.needsModel)
    }

    func assign(fields: [FieldDescription], profileKeys: [ProfileKey], documentText: String) async throws -> [FieldAssignment] {
        fields.compactMap { field in
            guard let key = Self.key(for: field, among: profileKeys) else { return nil }
            return FieldAssignment(field: field.name, profileKey: key, documentQuote: nil)
        }
    }

    /// The detail of the person's own a field asks for (`FormLabel`), when
    /// the profile holds it; nil when it asks for somebody else's.
    static func key(for field: FieldDescription, among keys: [ProfileKey]) -> ProfileKey? {
        guard case let .mine(detail) = FormLabel.reading(label: field.label, tooltip: field.tooltip, name: field.name),
              let key = detail.kept else { return nil }
        if keys.contains(key) { return key }
        // The other language's name when only that one is filled in.
        if key == .nameArabic, keys.contains(.nameEnglish) { return .nameEnglish }
        if key == .nameEnglish, keys.contains(.nameArabic) { return .nameArabic }
        return nil
    }
}
