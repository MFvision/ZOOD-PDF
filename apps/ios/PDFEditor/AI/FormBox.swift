import Foundation
import WarraqCore

/// What a form's box takes, and a kept detail written so that it does. A box
/// may take only so many characters: "+966 50 123 4567" ran past a box of
/// ten. And a date box has its own order: 1990-03-07 went into a dd/mm/yyyy
/// box as it was kept (2026-12-31). The desktop's rules
/// (`packages/ui/src/ai/profile/fit.ts`).
struct FormBox: Equatable, Sendable {
    /// The most characters it takes (`/MaxLen`); 0 when it does not say.
    var maxLength = 0
    /// How its form writes a date in it (`dd/mm/yyyy`), when it is a date box.
    var datePattern: String?
    /// It takes a Hijri date.
    var hijri = false

    /// Every box of the form, by its field's name, as the core reads them.
    @MainActor
    static func all(in model: DocumentModel) async -> [String: FormBox] {
        struct Answer: Decodable { let fields: [FormModel.Field] }
        guard let reply = try? await Core.callStatic(op: "forms.inspect", args: PasswordArgs(password: model.password), blobs: [model.bytes]),
              let answer = try? reply.decode(Answer.self) else { return [:] }
        return Dictionary(answer.fields.map { ($0.name, $0.box) }, uniquingKeysWith: { first, _ in first })
    }

    /// The core's name for a field PDFKit calls `name`: the same, or, where
    /// PDFKit gives only the last part of `person.phone`, the one field that
    /// ends so.
    static func coreName(of name: String, among known: [String]) -> String? {
        if known.contains(name) { return name }
        let ending = known.filter { $0.hasSuffix(".\(name)") }
        return ending.count == 1 ? ending[0] : nil
    }

    /// Whether `value`, typed in, would be cut or run past the box.
    func isTooLong(_ value: String) -> Bool {
        maxLength > 0 && value.unicodeScalars.count > maxLength
    }

    /// `value` as the box takes it: a date in its order; a number too long
    /// for it without its spaces and dashes, and a Saudi one from there
    /// without its country code, which is the same number. Never cut: what
    /// is still too long comes back whole (`isTooLong`).
    func fitted(_ value: String) -> String {
        let day = Self.day(value)
        if let datePattern, let day, let written = Self.write(day, as: datePattern) { return written }
        guard isTooLong(value), day == nil else { return value }
        // A phone, an ID or an IBAN: grouped only to be read.
        guard value.range(of: #"^(\+|[A-Za-z]{2}[0-9]{2})?[0-9\s().-]+$"#, options: .regularExpression) != nil,
              value.filter(\.isNumber).count >= 7 else { return value }
        let bare = value.replacingOccurrences(of: #"[\s().-]"#, with: "", options: .regularExpression)
        let local = bare.replacingOccurrences(of: #"^(\+|00)966(?=[0-9]{8,9}$)"#, with: "0", options: .regularExpression)
        return [bare, local].first { !isTooLong($0) } ?? value
    }

    // MARK: - Dates

    struct Day: Equatable, Sendable {
        let year: Int
        let month: Int
        let day: Int
    }

    /// A date as the person keeps it. The profile takes any words, so this
    /// reads `1990-03-07`, `7/3/1990` (the day first, as written here; the
    /// month first only where it can be nothing else) and either in
    /// Arabic-Indic digits; nil for anything it cannot be sure is a
    /// Gregorian day.
    static func day(_ text: String) -> Day? {
        let latin = String(text.trimmingCharacters(in: .whitespaces).map { char -> Character in
            guard let value = char.wholeNumberValue, (0...9).contains(value) else { return char }
            return Character(String(value))
        })
        let parts = latin.split(omittingEmptySubsequences: false) { "/-. ".contains($0) }.map(String.init)
        let numbers = parts.compactMap { Int($0) }
        guard parts.count == 3, numbers.count == 3 else { return nil }
        let (a, b, c) = (numbers[0], numbers[1], numbers[2])
        let read: Day
        if parts[0].count == 4 {
            read = Day(year: a, month: b, day: c)
        } else if parts[2].count == 4 {
            read = b > 12 ? Day(year: c, month: a, day: b) : Day(year: c, month: b, day: a)
        } else {
            return nil
        }
        // A year before this is a Hijri one.
        guard (1800...2200).contains(read.year), (1...12).contains(read.month), read.day >= 1 else { return nil }
        let leap = read.year % 4 == 0 && (read.year % 100 != 0 || read.year % 400 == 0)
        let lengths = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
        return read.day <= lengths[read.month - 1] ? read : nil
    }

    private static let months = ["January", "February", "March", "April", "May", "June", "July", "August", "September",
                                 "October", "November", "December"]

    /// `day` as `pattern` asks; nil for a pattern with a time or a weekday,
    /// which are not ours to write.
    private static func write(_ day: Day, as pattern: String) -> String? {
        guard pattern.range(of: "^(y{4}|yy|m{1,4}|d{1,2}|[^a-zA-Z])+$", options: .regularExpression) != nil else { return nil }
        func two(_ n: Int) -> String { n < 10 ? "0\(n)" : "\(n)" }
        var out = ""
        var rest = Substring(pattern)
        while let letter = rest.first {
            let run = rest.prefix { $0 == letter }
            rest = rest.dropFirst(run.count)
            switch (letter, run.count) {
            case ("y", 4): out += "\(day.year)"
            case ("y", 2): out += two(day.year % 100)
            case ("m", 4): out += months[day.month - 1]
            case ("m", 3): out += String(months[day.month - 1].prefix(3))
            case ("m", 2): out += two(day.month)
            case ("m", 1): out += "\(day.month)"
            case ("d", 2): out += two(day.day)
            case ("d", 1): out += "\(day.day)"
            case ("y", _), ("m", _), ("d", _): return nil
            default: out += run
            }
        }
        return out
    }
}
