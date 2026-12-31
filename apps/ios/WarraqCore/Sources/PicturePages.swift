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
        CGImageSourceCreateWithData(bytes as CFData, nil).map { pages(of: $0, bytes: bytes).count } ?? 0
    }

    /// The picture's pages as JPEG, no side longer than `maxPixels`; nil for
    /// what is not a picture. `keepingOriginals` hands a JPEG or a PNG back
    /// as it is, because the core takes those without losing anything.
    public static func read(_ bytes: Data, maxPixels: Int, room: Room, keepingOriginals: Bool = false) -> Read? {
        guard let source = CGImageSourceCreateWithData(bytes as CFData, nil) else { return nil }
        let wanted = pages(of: source, bytes: bytes)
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
        // Copied only when a page of it has to be read by itself, and then once.
        var file = bytes
        for (k, wantedPage) in wanted.enumerated() {
            guard room.pages > 0, room.bytes > 0 else {
                read.over = wanted.count - k
                break
            }
            let page: Data? = autoreleasepool {
                let picture: CGImage?
                switch wantedPage {
                case let .place(place):
                    picture = CGImageSourceCreateThumbnailAtIndex(source, place, options as CFDictionary)
                case let .alone(image):
                    keep(only: image, inTIFF: &file)
                    picture = CGImageSourceCreateWithData(file as CFData, nil)
                        .flatMap { CGImageSourceCreateThumbnailAtIndex($0, 0, options as CFDictionary) }
                }
                return picture.flatMap { UIImage(cgImage: $0).jpegData(compressionQuality: 0.85) }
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

    /// Where a page is found in its file.
    private enum Page {
        /// ImageIO's place for it.
        case place(Int)
        /// A TIFF's image, read as if the file held no other.
        case alone(Listed)
    }

    /// One image of a TIFF: where its tags begin, and where the way on to the
    /// next image is written.
    private struct Listed {
        let start: Int
        let link: Int
        let isCopy: Bool
    }

    /// Which of the file's images are pages. A TIFF's all are, except the
    /// small copies it may keep of them; a GIF's are the moments of one
    /// moving picture, and a HEIC's are other takes of one photo.
    private static func pages(of source: CGImageSource, bytes: Data) -> [Page] {
        let count = min(CGImageSourceGetCount(source), maxFrames)
        guard count > 0 else { return [] }
        guard (CGImageSourceGetType(source) as String?) == UTType.tiff.identifier else {
            return [.place(min(CGImageSourceGetPrimaryImageIndex(source), count - 1))]
        }
        // ImageIO's places cannot be used beside a small copy: it leaves the
        // copies out of its count but not out of its places, so three pages
        // and a copy of the first came as page 1, the copy, page 2, and
        // page 3 was lost without a word (GitHub's iPhone, run 53024763879).
        // There each page is read by itself.
        let listed = images(inTIFF: bytes)
        let pages = listed.filter { !$0.isCopy }
        guard pages.count < listed.count, !pages.isEmpty, listed.count >= count else { return (0..<count).map { .place($0) } }
        return pages.map { .alone($0) }
    }

    /// Makes `image` the only one the TIFF lists. Nothing else moves: a TIFF
    /// says where everything is by its place in the file.
    private static func keep(only image: Listed, inTIFF file: inout Data) {
        let big = file.first == 0x4D
        func write(_ value: Int, at place: Int) {
            for k in 0..<4 { file[file.startIndex + place + k] = UInt8(value >> (8 * (big ? 3 - k : k)) & 255) }
        }
        write(image.start, at: 4)
        write(0, at: image.link)
    }

    /// The images a TIFF lists, and which of them it marks as reduced copies
    /// of another (tag 254, bit 0). ImageIO does not say which those are, and
    /// the core leaves them out too (`warraq-pdf/src/tiff.rs`). Bounded: the
    /// file is anyone's, and its list of images may run in a circle.
    private static func images(inTIFF bytes: Data) -> [Listed] {
        bytes.withUnsafeBytes { (raw: UnsafeRawBufferPointer) -> [Listed] in
            guard raw.count >= 8 else { return [] }
            let big = raw[0] == 0x4D
            func number(_ at: Int, _ length: Int) -> Int? {
                guard at >= 0, at <= raw.count - length else { return nil }
                var value = 0
                for k in 0..<length { value = value << 8 | Int(raw[big ? at + k : at + length - 1 - k]) }
                return value
            }
            // The larger kind of TIFF (43) is laid out differently and is left as it is.
            guard number(2, 2) == 42 else { return [] }
            var listed: [Listed] = []
            var seen: Set<Int> = []
            var tagsLeft = 200_000
            var at = number(4, 4) ?? 0
            while at > 0, listed.count < maxFrames, tagsLeft > 0, seen.insert(at).inserted, let tags = number(at, 2) {
                let link = at + 2 + 12 * tags
                // An image cut off before its end is not one that can be read alone.
                guard let next = number(link, 4) else { break }
                var isCopy = false
                for k in 0..<tags {
                    tagsLeft -= 1
                    // The tags are in order, and this one is the lowest there is.
                    guard tagsLeft > 0, let tag = number(at + 2 + 12 * k, 2), tag <= 254 else { break }
                    if tag == 254 {
                        let short = number(at + 4 + 12 * k, 2) == 3
                        isCopy = (number(at + 10 + 12 * k, short ? 2 : 4) ?? 0) & 1 == 1
                        break
                    }
                }
                listed.append(Listed(start: at, link: link, isCopy: isCopy))
                at = next
            }
            return listed
        }
    }
}
