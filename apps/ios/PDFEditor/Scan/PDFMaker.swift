import Foundation
import ImageIO
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import WarraqCore

/// PDFs made by the core from what the person hands over: pictures become
/// pages (`create.images`), files are joined (`pages.combine`). Used by the
/// scan entry, the share extension's pictures and the "Make a PDF" intent.
enum PDFMaker {
    /// The largest side a picture is kept at before it becomes a page: a
    /// photo straight from the camera is far more than a page needs.
    static let maxPixels = 2600

    /// Why no PDF was made. Nothing is made with a file missing from it: a
    /// contract left out of the joined file was once not said at all.
    enum Failure: LocalizedError, Equatable {
        /// These could not be read; no names when it was the one picture given.
        case unreadable([String])
        /// These open with a password.
        case protected([String])

        /// In the interface's language.
        var message: LocalizedStringKey {
            switch self {
            case let .unreadable(names):
                names.isEmpty ? "The file could not be read." : "Nothing was made, because this could not be read: \(names.joined(separator: ", "))"
            case let .protected(names):
                "Nothing was made, because this has a password: \(names.joined(separator: ", ")). Remove it with Unlock in Quick tools, then try again."
            }
        }

        /// The same for a Shortcut, which speaks the system's language.
        var errorDescription: String? {
            switch self {
            case let .unreadable(names):
                names.isEmpty ? String(localized: "The file could not be read.")
                    : String(localized: "Nothing was made, because this could not be read: \(names.joined(separator: ", "))")
            case let .protected(names):
                String(localized: "Nothing was made, because this has a password: \(names.joined(separator: ", ")). Remove it with Unlock in Quick tools, then try again.")
            }
        }
    }

    /// One page per picture, at the picture's own size, upright by EXIF; a
    /// scan of many pages in one TIFF gives every one of them. `fullSize`
    /// keeps a JPEG or PNG as it is rather than bounded to `maxPixels`.
    static func pdf(fromPictures pictures: [Data], fullSize: Bool = false) async throws -> Data {
        struct Args: Encodable {
            let paper = "own"
            let orientation = "auto"
            let margin = 0
        }
        struct Answer: Decodable { let leftOut: [Int]?; let cutShort: [Int]? }
        let prepared = pictures.compactMap { bytes in
            keepsAsItIs(bytes, fullSize: fullSize) ? bytes : prepare(bytes)
        }
        guard !prepared.isEmpty, prepared.count == pictures.count else { throw Failure.unreadable([]) }
        let reply = try await Core.callStatic(op: "create.images", args: Args(), blobs: prepared)
        let answer: Answer = try reply.decode()
        guard (answer.leftOut ?? []).isEmpty, (answer.cutShort ?? []).isEmpty else { throw Failure.unreadable([]) }
        guard let bytes = reply.blobs.first else { throw CoreError.badReply("create.images answered no bytes") }
        return bytes
    }

    /// The files' pages one after another. Pictures are turned into pages
    /// first, so a mix of PDFs and photos becomes one PDF. Every file is in
    /// it, or it is not made and the files at fault are named.
    static func pdf(fromFiles files: [(name: String, bytes: Data)]) async throws -> Data {
        var parts: [Data] = []
        var unreadable: [String] = []
        var protected: [String] = []
        for file in files {
            if isPDF(file.bytes) {
                switch await BatchEngine.opening(file.bytes, password: nil) {
                case .success: parts.append(file.bytes)
                case .failure(.needsPassword):
                    // On its own it stays as it is, protection and all.
                    if files.count == 1 { return file.bytes }
                    protected.append(file.name)
                case .failure: unreadable.append(file.name)
                }
            } else if let made = try? await pdf(fromPictures: [file.bytes]) {
                parts.append(made)
            } else {
                unreadable.append(file.name)
            }
        }
        guard unreadable.isEmpty else { throw Failure.unreadable(unreadable) }
        guard protected.isEmpty else { throw Failure.protected(protected) }
        guard !parts.isEmpty else { throw Failure.unreadable([]) }
        if parts.count == 1 { return parts[0] }
        let reply = try await Core.callStatic(op: "pages.combine", args: "{}", blobs: parts)
        guard let bytes = reply.blobs.first else { throw CoreError.badReply("pages.combine answered no bytes") }
        return bytes
    }

    /// The header may come a little into the file, as readers allow.
    private static func isPDF(_ bytes: Data) -> Bool {
        bytes.prefix(1024).range(of: Data("%PDF".utf8)) != nil
    }

    /// Pictures the core reads itself and that lose something when redrawn:
    /// a TIFF of several pages, of which only the first was kept.
    private static func keepsAsItIs(_ bytes: Data, fullSize: Bool) -> Bool {
        guard let source = CGImageSourceCreateWithData(bytes as CFData, nil), let type = CGImageSourceGetType(source) as String? else { return false }
        if type == UTType.tiff.identifier { return CGImageSourceGetCount(source) > 1 }
        return fullSize && (type == UTType.jpeg.identifier || type == UTType.png.identifier)
    }

    /// The picture bounded in size and upright, as JPEG.
    static func prepare(_ bytes: Data) -> Data? {
        guard let source = CGImageSourceCreateWithData(bytes as CFData, nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixels,
            kCGImageSourceShouldCache: false,
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        return UIImage(cgImage: image).jpegData(compressionQuality: 0.85)
    }

}
