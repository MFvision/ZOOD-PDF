import CoreText
import Foundation

// What each carried face can write. A face without a letter draws an empty box
// for it, on the page and in the saved file: Inter has no Arabic, Amiri and
// Cairo no Greek or Cyrillic. Words a chosen face cannot write go to the one
// that has most of their letters, and the person is told — the computer does
// the same (`packages/ui/src/edit/fontMatch.ts`).

extension EditFace {
    /// How many different characters of `text` the face does not have. Spaces,
    /// marks over and under a letter and signs that draw nothing are not asked
    /// for: the core does not ask a face for them either.
    func missing(in text: String) -> Int {
        guard let letters = FaceLetters.of(self) else { return 0 }
        return Set(text.unicodeScalars).count { Self.isDrawn($0) && !letters.contains($0) }
    }

    /// The face `text` is drawn in when this one is asked for: this one,
    /// unless another the app carries has more of its letters.
    func able(toWrite text: String) -> EditFace {
        var best = self
        var fewest = missing(in: text)
        for face in fewest > 0 ? next : [] {
            let missing = face.missing(in: text)
            if missing < fewest { (best, fewest) = (face, missing) }
        }
        return best
    }

    /// What is asked after this one, the closest in looks first.
    private var next: [EditFace] {
        switch self {
        case .inter: [.cairo, .amiri]
        case .cairo: [.amiri, .inter]
        case .amiri: [.cairo, .inter]
        }
    }

    private static func isDrawn(_ scalar: Unicode.Scalar) -> Bool {
        if scalar.value == 0x0640 || scalar.properties.isWhitespace { return false }
        switch scalar.properties.generalCategory {
        case .control, .format, .nonspacingMark, .spacingMark, .enclosingMark: return false
        default: return true
        }
    }
}

/// The characters each carried face has, read from its file once.
private enum FaceLetters {
    nonisolated(unsafe) private static var cache: [EditFace: CharacterSet] = [:]
    private static let lock = NSLock()

    static func of(_ face: EditFace) -> CharacterSet? {
        lock.lock()
        defer { lock.unlock() }
        if let held = cache[face] { return held }
        guard let bytes = face.bytes,
              let descriptor = CTFontManagerCreateFontDescriptorFromData(bytes as CFData) else { return nil }
        let letters = CTFontCopyCharacterSet(CTFontCreateWithFontDescriptor(descriptor, 12, nil)) as CharacterSet
        cache[face] = letters
        return letters
    }
}

extension MarkSpec {
    /// Every letter a mark may draw, in no order: what its face must have.
    static func letters(of form: Form, spec: [String: JSONValue], fileName: String) -> String {
        let digits = form.numerals == .arabic ? "٠١٢٣٤٥٦٧٨٩" : "0123456789"
        switch form.kind {
        case .watermark:
            return form.watermarkText
        case .header, .footer:
            let date = if case .string(let written)? = spec["date"] { written } else { "" }
            return form.slots.joined(separator: " ")
                .replacingOccurrences(of: "{date}", with: date)
                .replacingOccurrences(of: "{file}", with: fileName)
                .replacingOccurrences(of: "{pages}", with: digits)
                .replacingOccurrences(of: "{page}", with: digits)
        case .pageNumber:
            return switch form.numberFormat {
            case .plain: digits
            case .ofTotal: "\(digits)/"
            case .pageOfEnglish: digits + "Pageof"
            case .pageOfArabic: "صفحة من \(digits)"
            case .roman: "ivxlcdm"
            }
        case .bates:
            return "\(form.batesPrefix)0123456789\(form.batesSuffix)"
        }
    }

    /// The face a mark is drawn in. The mark itself keeps the one chosen, so
    /// that changing its words later goes back to it.
    static func face(of form: Form, spec: [String: JSONValue], fileName: String) -> EditFace {
        form.font.able(toWrite: letters(of: form, spec: spec, fileName: fileName))
    }
}
