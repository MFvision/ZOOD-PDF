import Foundation

/// Names for the files the app makes. A name on the device holds at most 255
/// bytes, and an Arabic letter is two of them: 120 pages listed one by one in
/// a name, or a long Arabic title with a few words added, was refused by the
/// system and nothing was made.
enum FileNames {
    static let maxBytes = 255

    /// `name` + `suffix` + ".ext", the name cut at its end when it is all too
    /// long. The suffix is kept whole: it is what tells the files apart.
    static func fitting(_ name: String, suffix: String = "", ext: String) -> String {
        let tail = ext.isEmpty ? suffix : "\(suffix).\(ext)"
        return cut(name, to: max(1, maxBytes - tail.utf8.count)) + tail
    }

    /// `text` cut to `bytes` of UTF-8, never in the middle of a letter.
    static func cut(_ text: String, to bytes: Int) -> String {
        guard text.utf8.count > bytes else { return text }
        var out = ""
        var used = 0
        for character in text {
            used += String(character).utf8.count
            if used > bytes { break }
            out.append(character)
        }
        return out.trimmingCharacters(in: .whitespaces)
    }

    /// Longer than this, a list of pages says nothing to the person.
    static let maxPageList = 40

    /// Zero-based pages as people write them, runs joined: "1-3,5". Nil when
    /// that is still too long to read.
    static func pageList(_ pages: [Int]) -> String? {
        var parts: [String] = []
        var k = 0
        while k < pages.count {
            var end = k
            while end + 1 < pages.count, pages[end + 1] == pages[end] + 1 { end += 1 }
            parts.append(end == k ? "\(pages[k] + 1)" : "\(pages[k] + 1)-\(pages[end] + 1)")
            k = end + 1
        }
        let list = parts.joined(separator: ",")
        return list.count <= maxPageList ? list : nil
    }
}
