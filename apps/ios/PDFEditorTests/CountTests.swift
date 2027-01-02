import XCTest

/// Every text that changes with a number, as the built app says it: at 0, 1,
/// 2, 3, 11 and 100, in both languages. Home said "1 documents indexed" to
/// anyone with one file (2027-01-01). The words themselves are checked without
/// a Mac by `scripts/ios/check-arabic.py`; this is the system putting the
/// numbers in, which no script here can show.
@MainActor
final class CountTests: XCTestCase {
    /// The texts with a form for one or for more, and the values each takes.
    private func counted() throws -> [(key: String, values: [String])] {
        let file = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "PDFEditor/Resources/Localizable.xcstrings")
        let object = try JSONSerialization.jsonObject(with: Data(contentsOf: file))
        let strings = try XCTUnwrap((object as? [String: Any])?["strings"] as? [String: [String: Any]])
        return strings.compactMap { key, entry in
            let languages = (entry["localizations"] as? [String: [String: Any]]) ?? [:]
            guard languages.values.contains(where: { $0["variations"] != nil || $0["substitutions"] != nil }) else { return nil }
            return (key, key.matches(of: /%(lld|@)/).map { String($0.1) })
        }.sorted { $0.key < $1.key }
    }

    private func said(_ key: String, _ values: [String], counting place: Int, at count: Int, language: String) throws -> String {
        let folder = try XCTUnwrap(Bundle.main.url(forResource: language, withExtension: "lproj"))
        let words = try XCTUnwrap(Bundle(url: folder)).localizedString(forKey: key, value: nil, table: nil)
        let arguments = values.enumerated().map { index, kind -> CVarArg in
            if kind == "@" { return "NAME" as NSString }
            return index == place ? count : 57
        }
        // Whatever digits the language writes, read as 0 to 9.
        return String(String(format: words, locale: Locale(identifier: language), arguments: arguments).map { letter in
            letter.wholeNumberValue.map { Character(String($0)) } ?? letter
        })
    }

    func testEveryCountIsSaidRight() throws {
        let texts = try counted()
        XCTAssertGreaterThan(texts.count, 30, "the texts with a number")
        for (key, values) in texts {
            for place in values.indices where values[place] == "lld" {
                for language in ["en", "ar"] {
                    for count in [0, 1, 2, 3, 11, 100] {
                        let text = try said(key, values, counting: place, at: count, language: language)
                        XCTAssertFalse(text.contains("%"), "\(language) \(count): \(text)")
                        XCTAssertEqual(text.contains("NAME"), values.contains("@"), "\(language) \(count): \(text)")
                        if count > 2 {
                            XCTAssertTrue(text.contains("\(count)"), "\(language) \(count): \(text)")
                        }
                        if language == "en", count == 1, let found = text.firstMatch(of: /\b1 ([a-z]+)/) {
                            let word = String(found.1)
                            XCTAssertTrue(!word.hasSuffix("s") || ["looks", "status"].contains(word), "one is said as many: \(text)")
                        }
                        if language == "ar", count == 1 || count == 2 {
                            let numbered = text.firstMatch(of: /\b[12] ([\u{621}-\u{64A}]+)/)
                            XCTAssertTrue(numbered == nil || numbered.map { String($0.1) } == "من", "one and two are said with the noun alone: \(text)")
                        }
                    }
                }
            }
        }
        XCTAssertEqual(try said("%lld documents indexed", ["lld"], counting: 0, at: 1, language: "en"), "1 document indexed")
        XCTAssertEqual(try said("%lld documents indexed", ["lld"], counting: 0, at: 1, language: "ar"), "مستند واحد مفهرس")
        XCTAssertEqual(try said("%lld steps", ["lld"], counting: 0, at: 3, language: "ar"), "3 خطوات")
        XCTAssertEqual(try said("%lld documents hold “%@”, in %lld places.", ["lld", "@", "lld"], counting: 2, at: 1, language: "en"),
                       "57 documents hold “NAME”, in 1 place.")
    }
}
