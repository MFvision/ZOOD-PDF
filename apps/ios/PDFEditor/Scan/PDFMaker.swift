import Foundation
import WarraqCore

/// PDFs made by the core from what the person hands over: pictures become
/// pages (`create.images`), files are joined (`pages.combine`). Used by
/// Combine, a picture opened from the Library and the "Make a PDF" intent.
/// A file that could not go in is named in the answer, never dropped unsaid.
enum PDFMaker {
    /// The largest side a picture is kept at before it becomes a page: a
    /// photo straight from the camera is far more than a page needs.
    static let maxPixels = 2600

    struct Made: Sendable {
        var bytes = Data()
        /// Files that are neither a PDF nor a picture, or are damaged.
        var unreadable: [String] = []
        /// PDFs that need a password.
        var locked: [String] = []
        /// Pictures of many pages that did not all go in.
        var partly: [String] = []

        /// What is missing from the PDF, in words; nil when nothing is.
        var note: String? {
            var lines: [String] = []
            if !unreadable.isEmpty { lines.append(String(localized: "Could not be read, so not added: \(Self.list(unreadable)).")) }
            if !locked.isEmpty { lines.append(String(localized: "Protected with a password, so not added: \(Self.list(locked)).")) }
            if !partly.isEmpty { lines.append(String(localized: "Only some pages were added from: \(Self.list(partly)).")) }
            return lines.isEmpty ? nil : lines.joined(separator: "\n")
        }

        /// The first names and how many more. Each name keeps its own
        /// direction (U+2068 … U+2069): an English one inside an Arabic
        /// sentence otherwise moves its ending to the other side.
        private static func list(_ names: [String]) -> String {
            let shown = 5
            var parts = names.prefix(shown).map { "\u{2068}\($0)\u{2069}" }
            if names.count > shown { parts.append(String(localized: "\(names.count - shown) more")) }
            return parts.formatted(.list(type: .and))
        }
    }

    /// Nothing handed over could become a page.
    struct NothingToAdd: LocalizedError {
        let note: String?
        var errorDescription: String? { note ?? String(localized: "None of these is a PDF or a picture that can be read.") }
    }

    /// The files' pages one after another. Pictures are turned into pages
    /// first, so a mix of PDFs and photos becomes one PDF. `unreadable`
    /// starts the list with files that could not even be fetched.
    static func make(fromFiles files: [(name: String, bytes: Data)], unreadable: [String] = []) async throws -> Made {
        var made = Made(unreadable: unreadable)
        var parts: [(name: String, bytes: Data)] = []
        for file in files {
            if isPDF(file.bytes) {
                parts.append(file)
                continue
            }
            guard let picture = await PicturePages.reading(file.bytes, maxPixels: maxPixels, room: .app),
                  let pdf = try? await PicturePages.pdf(of: picture.pages) else {
                made.unreadable.append(file.name)
                continue
            }
            if picture.missing + pdf.leftOut > 0 { made.partly.append(file.name) }
            parts.append((file.name, pdf.bytes))
        }
        if parts.count > 1 {
            do {
                made.bytes = try await joined(parts.map(\.bytes))
                return made
            } catch {
                // One file the core refuses must not cost the others: find
                // which, name it, and join the rest.
                let before = parts.count
                parts = await readable(parts, into: &made)
                if parts.count == before { throw error }
            }
        }
        if parts.count == 1 {
            // Joining opens every part, and one alone was handed back unopened:
            // a damaged PDF beside a picture that could not be read came out as
            // the combined file. A protected one chosen by itself stays as it is.
            var checked = made
            let kept = await readable(parts, into: &checked)
            let aloneAndLocked = files.count == 1 && unreadable.isEmpty && checked.locked.count > made.locked.count
            if kept.isEmpty, !aloneAndLocked {
                made = checked
                parts = []
            }
        }
        guard let first = parts.first else { throw NothingToAdd(note: made.note) }
        made.bytes = parts.count == 1 ? first.bytes : try await joined(parts.map(\.bytes))
        return made
    }

    private static func joined(_ parts: [Data]) async throws -> Data {
        let reply = try await Core.callStatic(op: "pages.combine", args: "{}", blobs: parts)
        guard let bytes = reply.blobs.first else { throw CoreError.badReply("pages.combine answered no bytes") }
        return bytes
    }

    private static func readable(_ parts: [(name: String, bytes: Data)], into made: inout Made) async -> [(name: String, bytes: Data)] {
        var kept: [(name: String, bytes: Data)] = []
        for part in parts {
            do {
                let core = try await Core.open(bytes: part.bytes)
                await core.close()
                kept.append(part)
            } catch CoreError.password {
                made.locked.append(part.name)
            } catch {
                made.unreadable.append(part.name)
            }
        }
        return kept
    }

    /// The mark of a PDF may come a little after its start (the standard
    /// lets a reader look in the first 1,024 bytes).
    private static func isPDF(_ bytes: Data) -> Bool {
        bytes.prefix(1024).range(of: Data("%PDF-".utf8)) != nil
    }

    /// The picture bounded in size and upright, as JPEG; nil for what is not
    /// a picture.
    static func prepare(_ bytes: Data) -> Data? {
        PicturePages.read(bytes, maxPixels: maxPixels, room: .app)?.pages.first
    }
}
