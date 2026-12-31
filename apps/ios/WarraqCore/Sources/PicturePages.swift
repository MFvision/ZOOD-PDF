import Foundation
import ImageIO
import UIKit
import UniformTypeIdentifiers

/// Pictures read as the pages of a PDF, for the app and its share extension
/// alike: bounded in size, upright by EXIF, one page to a picture.
public enum PicturePages {
    /// How much may still be taken: each page is held in memory until the
    /// PDF is made, and a share extension is given very little of it.
    public struct Room: Sendable {
        public var pages: Int
        public var bytes: Int

        public init(pages: Int, bytes: Int) {
            self.pages = pages
            self.bytes = bytes
        }

        /// What the app itself takes in one go.
        public static let app = Room(pages: 500, bytes: 200_000_000)
    }

    /// What one picture file gave.
    public struct Read: Sendable {
        /// Pictures `create.images` takes, in order.
        public var pages: [Data]
        /// Pages it has that could not be read.
        public var unreadable = 0
        /// Pages it has that there was no room for.
        public var over = 0

        public var missing: Int { unreadable + over }
    }

    /// How many pages this file would give; 0 for what is not a picture.
    public static func count(of bytes: Data) -> Int {
        CGImageSourceCreateWithData(bytes as CFData, nil).map { frames(of: $0, bytes: bytes).count } ?? 0
    }

    /// The picture's pages as JPEG, no side longer than `maxPixels`; nil for
    /// what is not a picture. `keepingOriginals` hands a JPEG or a PNG back
    /// as it is, because the core takes those without losing anything.
    public static func read(_ bytes: Data, maxPixels: Int, room: Room, keepingOriginals: Bool = false) -> Read? {
        guard let source = CGImageSourceCreateWithData(bytes as CFData, nil) else { return nil }
        let wanted = frames(of: source, bytes: bytes)
        guard !wanted.isEmpty else { return nil }
        var room = room
        var read = Read(pages: [])
        if keepingOriginals, let type = CGImageSourceGetType(source) as String?,
           type == UTType.jpeg.identifier || type == UTType.png.identifier {
            if room.pages > 0, room.bytes > 0 { read.pages = [bytes] } else { read.over = 1 }
            return read
        }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixels,
            kCGImageSourceShouldCache: false,
        ]
        for (k, frame) in wanted.enumerated() {
            guard room.pages > 0, room.bytes > 0 else {
                read.over = wanted.count - k
                break
            }
            let page: Data? = autoreleasepool {
                CGImageSourceCreateThumbnailAtIndex(source, frame, options as CFDictionary)
                    .flatMap { UIImage(cgImage: $0).jpegData(compressionQuality: 0.85) }
            }
            guard let page else {
                read.unreadable += 1
                continue
            }
            read.pages.append(page)
            room.pages -= 1
            room.bytes -= page.count
        }
        return read.pages.isEmpty && read.over == 0 ? nil : read
    }

    /// `read`, away from the screen's own thread.
    public static func reading(_ bytes: Data, maxPixels: Int, room: Room, keepingOriginals: Bool = false) async -> Read? {
        await Task.detached(priority: .userInitiated) {
            read(bytes, maxPixels: maxPixels, room: room, keepingOriginals: keepingOriginals)
        }.value
    }

    /// One PDF of `pages`, each at the picture's own size (`create.images`),
    /// and how many of them the core left out.
    public static func pdf(of pages: [Data]) async throws -> (bytes: Data, leftOut: Int) {
        struct Args: Encodable {
            let paper = "own"
            let orientation = "auto"
            let margin = 0
        }
        struct Answer: Decodable { let leftOut: [Int] }
        let reply = try await Core.callStatic(op: "create.images", args: Args(), blobs: pages)
        guard let bytes = reply.blobs.first else { throw CoreError.badReply("create.images answered no bytes") }
        return (bytes, try reply.decode(Answer.self).leftOut.count)
    }

    /// Which of the file's images are pages: the first.
    private static func frames(of source: CGImageSource, bytes: Data) -> [Int] {
        CGImageSourceGetCount(source) > 0 ? [0] : []
    }
}
