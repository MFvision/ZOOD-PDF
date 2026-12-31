import CoreText
import Foundation

/// The faces a file is set in when it is made a PDF: the app's own, and those
/// of this iPhone a document asks for by name ("Arial"), as the computer does.
enum OfficeFonts {
    struct Face {
        let name: String
        let bytes: Data
    }

    /// Amiri first: the order `create/environment.ts` gives them in.
    static func bundled() -> [Face] {
        [("Amiri", "Amiri-Regular"), ("Cairo", "Cairo-Variable"), ("Inter", "Inter-Variable"), ("NotoSansSymbols2", "NotoSansSymbols2-Subset")].compactMap { name, file in
            guard let url = Bundle.main.url(forResource: file, withExtension: "ttf"), let bytes = try? Data(contentsOf: url) else { return nil }
            return Face(name: name, bytes: bytes)
        }
    }

    /// More letters than a document asks about at once.
    private static let maxLetters = 4000
    /// A face for Chinese or Japanese is some 20 MB; past this it is not taken.
    private static let maxBytes = 40_000_000

    /// The plain face of `family` as a font file, when this iPhone has it, it
    /// has every letter of `text`, and its maker lets it be put in documents.
    static func installed(family: String, text: String) -> Data? {
        let asked = CTFontDescriptorCreateWithAttributes([kCTFontFamilyNameAttribute: family] as CFDictionary)
        let font = CTFontCreateWithFontDescriptor(asked, 12, nil)
        // A family it does not have is answered with another.
        guard (CTFontCopyFamilyName(font) as String).caseInsensitiveCompare(family) == .orderedSame,
              CTFontGetSymbolicTraits(font).isDisjoint(with: [.traitBold, .traitItalic]) else { return nil }
        let units = Array(text.prefix(maxLetters).utf16)
        guard !units.isEmpty else { return nil }
        var glyphs = [CGGlyph](repeating: 0, count: units.count)
        guard CTFontGetGlyphsForCharacters(font, units, &glyphs, units.count) else { return nil }
        let tables = Self.tables(of: font)
        // Outlines the core embeds, and a licence that allows it (`OS/2.fsType`,
        // as `warraq-text/src/fontfile.rs` reads it).
        guard tables["glyf"] != nil, let os2 = tables["OS/2"], os2.count > 9 else { return nil }
        let licence = UInt16(os2[os2.startIndex + 8]) << 8 | UInt16(os2[os2.startIndex + 9])
        guard licence & (0x0002 | 0x0100 | 0x0200) == 0 else { return nil }
        // Arabic letters join by this table; Apple's own faces join by another
        // the core does not shape with.
        if text.unicodeScalars.contains(where: { (0x0600...0x08FF).contains($0.value) }), tables["GSUB"] == nil { return nil }
        guard tables.values.reduce(0, { $0 + $1.count }) <= maxBytes else { return nil }
        return file(of: tables)
    }

    private static func tables(of font: CTFont) -> [String: Data] {
        guard let tags = CTFontCopyAvailableTables(font, []) else { return [:] }
        var out: [String: Data] = [:]
        for index in 0..<CFArrayGetCount(tags) {
            // The array holds the tags themselves, not numbers to unwrap.
            let tag = CTFontTableTag(truncatingIfNeeded: UInt(bitPattern: CFArrayGetValueAtIndex(tags, index)))
            guard let data = CTFontCopyTable(font, tag, []) else { continue }
            let letters = [24, 16, 8, 0].map { UInt8(truncatingIfNeeded: tag >> UInt32($0)) }
            out[String(decoding: letters, as: UTF8.self)] = data as Data
        }
        return out
    }

    /// The tables as a TrueType file: its header, the list of tables by tag,
    /// then each table on a multiple of four bytes.
    static func file(of tables: [String: Data]) -> Data {
        let sorted = tables.sorted { Array($0.key.utf8).lexicographicallyPrecedes(Array($1.key.utf8)) }
        func big<N: FixedWidthInteger>(_ value: N) -> Data { withUnsafeBytes(of: value.bigEndian) { Data($0) } }
        let count = UInt16(sorted.count)
        var power: UInt16 = 1
        var log: UInt16 = 0
        while power * 2 <= count { power *= 2; log += 1 }
        var head = big(UInt32(0x0001_0000))
        for number in [count, power * 16, log, (count - power) * 16] { head += big(number) }
        var body = Data()
        let start = 12 + 16 * sorted.count
        for (tag, table) in sorted {
            head += Data(tag.utf8)
            for number in [sum(table), UInt32(start + body.count), UInt32(table.count)] { head += big(number) }
            body += table
            body += Data(count: (4 - table.count % 4) % 4)
        }
        return head + body
    }

    private static func sum(_ table: Data) -> UInt32 {
        var sum: UInt32 = 0
        var word: UInt32 = 0
        for (index, byte) in table.enumerated() {
            word = word << 8 | UInt32(byte)
            if index % 4 == 3 {
                sum = sum &+ word
                word = 0
            }
        }
        let rest = table.count % 4
        return rest == 0 ? sum : sum &+ word << UInt32(8 * (4 - rest))
    }
}
