import Foundation
import ImageIO
import UIKit
import UniformTypeIdentifiers

/// Pictures read as the pages of a PDF, for the app and its share extension
/// alike: bounded in size, upright by EXIF, one page to a picture and one to
/// every page of a TIFF, the way a scanner or a fax hands over a letter.
/// What could not become a page is counted, so that whoever asks can say so
/// (until 2026-12-31 a TIFF gave its first page only, and nothing was said).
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

    /// A TIFF of more pages than this is not read to its end.
    private static let maxFrames = 10_000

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

    /// Which of the file's images are pages. A TIFF's all are, except the
    /// small copies it may keep of them; a GIF's are the moments of one
    /// moving picture, and a HEIC's are other takes of one photo.
    private static func frames(of source: CGImageSource, bytes: Data) -> [Int] {
        let count = min(CGImageSourceGetCount(source), maxFrames)
        guard count > 0 else { return [] }
        guard (CGImageSourceGetType(source) as String?) == UTType.tiff.identifier else {
            return [min(CGImageSourceGetPrimaryImageIndex(source), count - 1)]
        }
        let listed = images(inTIFF: bytes)
        // ImageIO leaves the small copies out by itself, and its places are then
        // not the file's: taking them out again lost a real page (GitHub's
        // iPhone, 2026-12-31). They are taken out only where it counts every
        // image the file lists; in any doubt all of its images are pages.
        guard listed.count == count else { return Array(0..<count) }
        let pages = (0..<count).filter { !listed.copies.contains($0) }
        return pages.isEmpty ? [0] : pages
    }

    /// How many images a TIFF lists, and which of them, by their place in the
    /// file, it marks as reduced copies of another (tag 254, bit 0). ImageIO
    /// does not say which those are, and the core leaves them out too (`warraq-pdf/src/tiff.rs`). Bounded: the
    /// file is anyone's, and its list of images may run in a circle.
    private static func images(inTIFF bytes: Data) -> (count: Int, copies: Set<Int>) {
        bytes.withUnsafeBytes { (raw: UnsafeRawBufferPointer) -> (count: Int, copies: Set<Int>) in
            guard raw.count >= 8 else { return (0, []) }
            let big = raw[0] == 0x4D
            func number(_ at: Int, _ length: Int) -> Int? {
                guard at >= 0, at <= raw.count - length else { return nil }
                var value = 0
                for k in 0..<length { value = value << 8 | Int(raw[big ? at + k : at + length - 1 - k]) }
                return value
            }
            // The larger kind of TIFF (43) is laid out differently and is left as it is.
            guard number(2, 2) == 42 else { return (0, []) }
            var copies: Set<Int> = []
            var seen: Set<Int> = []
            var tagsLeft = 200_000
            var at = number(4, 4) ?? 0
            var image = 0
            while at > 0, image < maxFrames, tagsLeft > 0, seen.insert(at).inserted, let tags = number(at, 2) {
                for k in 0..<tags {
                    tagsLeft -= 1
                    // The tags are in order, and this one is the lowest there is.
                    guard tagsLeft > 0, let tag = number(at + 2 + 12 * k, 2), tag <= 254 else { break }
                    if tag == 254 {
                        let short = number(at + 4 + 12 * k, 2) == 3
                        if (number(at + 10 + 12 * k, short ? 2 : 4) ?? 0) & 1 == 1 { copies.insert(image) }
                        break
                    }
                }
                image += 1
                at = number(at + 2 + 12 * tags, 4) ?? 0
            }
            return (image, copies)
        }
    }
}
