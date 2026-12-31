import ImageIO
@testable import PDFEditor
import PDFKit
import SwiftUI
import UniformTypeIdentifiers
import WarraqCore
import XCTest

/// Pictures and other files handed to the app to become pages: every page
/// of a TIFF is one, and whatever could not go in is said (row J15 of the bug
/// list, 2026-12-31: all of it used to be dropped without a word).
@MainActor
final class PicturesTests: XCTestCase {
    private static let invoice = "coretext-sfarabic-mixed-invoice"
    private var folder: URL!
    private var documents: URL { folder.appending(path: "Documents", directoryHint: .isDirectory) }
    private var inbox: URL { folder.appending(path: "Inbox", directoryHint: .isDirectory) }

    override func setUp() async throws {
        folder = try PartB.folder()
        for url in [documents, inbox] { try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true) }
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: folder)
    }

    // MARK: - Combine

    func testEveryPageOfATIFFIsAPage() async throws {
        let made = try await combine([put(Self.tiff(pages: 3, smallCopyAt: 1), "fax.tiff")])
        XCTAssertEqual(made.pages, 3, "three pages, and not the small copy of the first")
        XCTAssertEqual(made.said, "", "nothing is missing")
        // Each page has a width of its own, so a page lost or in another's place shows.
        for smallCopy in [0, 1, 3] {
            let file = Self.tiff(pages: 3, smallCopyAt: smallCopy)
            XCTAssertEqual(PicturePages.count(of: file), 3)
            let read = PicturePages.read(file, maxPixels: 2200, room: .app)
            XCTAssertEqual(read?.pages.map { UIImage(data: $0)?.cgImage?.width }, [120, 121, 122], "the pages in order, the small copy at \(smallCopy) left out")
            XCTAssertEqual(read?.missing, 0)
        }
    }

    func testCombiningNamesAPictureThatCannotBeRead() async throws {
        let made = try await combine([put(PartB.fixture(Self.invoice), "invoice.pdf"), put(Self.broken, "holiday.jpg")])
        XCTAssertEqual(made.pages, 1, "the good file is not lost with the bad one")
        XCTAssertTrue(made.said.contains("holiday.jpg"), "said: \(made.said)")
    }

    func testCombiningNamesAFileOfAnotherKind() async throws {
        let made = try await combine([put(PartB.fixture(Self.invoice), "invoice.pdf"), put(Data("PK\u{3}\u{4} not a PDF".utf8), "letter.docx")])
        XCTAssertEqual(made.pages, 1)
        XCTAssertTrue(made.said.contains("letter.docx"), "said: \(made.said)")
    }

    func testCombiningNamesTheDamagedAndTheProtectedPDF() async throws {
        let made = try await combine([
            put(PartB.fixture(Self.invoice), "invoice.pdf"),
            put(Data("%PDF-1.7\nnothing of a PDF follows".utf8), "damaged.pdf"),
            put(PartB.fixture("variant-encrypted-aes256"), "locked.pdf"),
        ])
        XCTAssertEqual(made.pages, 1)
        XCTAssertTrue(made.said.contains("damaged.pdf") && made.said.contains("locked.pdf"), "said: \(made.said)")
    }

    // MARK: - Pages › pictures

    func testInsertedPicturesSayWhatWasLeftOut() async throws {
        let (model, pages) = try await openPages()
        let png = try XCTUnwrap(PartB.picture().pngData())
        pages.insert(pictures: [png, Self.broken], at: 0)
        try await settle(pages)
        XCTAssertEqual(pages.pageCount, 2, "the good picture is a page")
        XCTAssertNil(pages.error)
        XCTAssertNotNil(pages.note, "the picture left out is said")
        model.close()
    }

    /// The iPhone's camera writes HEIC, which the core does not read.
    func testAnInsertedHEICIsAPage() async throws {
        let picture = try XCTUnwrap(PartB.picture(width: 300, height: 400, color: .blue).cgImage)
        let bytes = NSMutableData()
        let file = try XCTUnwrap(CGImageDestinationCreateWithData(bytes, UTType.heic.identifier as CFString, 1, nil), "this simulator writes HEIC")
        CGImageDestinationAddImage(file, picture, nil)
        XCTAssertTrue(CGImageDestinationFinalize(file), "this simulator writes HEIC")

        let (model, pages) = try await openPages()
        pages.insert(pictures: [bytes as Data], at: 0)
        try await settle(pages)
        XCTAssertEqual(pages.pageCount, 2)
        XCTAssertNil(pages.error)
        XCTAssertNil(pages.note)
        model.close()
    }

    // MARK: - The share sheet

    func testASharedTIFFKeepsItsPages() async throws {
        let taken = try await share([put(Self.tiff(pages: 3), "fax.tiff")].map(Self.provider))
        XCTAssertEqual(taken.saved, 1)
        XCTAssertEqual(taken.unreadable, 0)
        let made = try XCTUnwrap(ShareInbox.waiting(in: inbox).first)
        XCTAssertEqual(PDFDocument(url: made)?.pageCount, 3)
    }

    func testTheShareSheetCountsWhatItCouldNotTake() async throws {
        let files = try [put(PartB.fixture(Self.invoice), "invoice.pdf"), put(Self.broken, "holiday.jpg"), put(Data("PK\u{3}\u{4}".utf8), "letter.docx")]
        // What an app sends along with a file is not a file of the person's.
        let extras = [NSItemProvider(object: "Have a look" as NSString), NSItemProvider(object: try XCTUnwrap(NSURL(string: "https://example.com")))]
        let taken = try await share(files.map(Self.provider) + extras)
        XCTAssertEqual(taken.saved, 1)
        XCTAssertEqual(taken.unreadable, 2, "the broken picture and the Word file")
    }

    // MARK: - Helpers

    private static let broken = Data([0xFF, 0xD8, 0xFF, 0xE0] + Array(repeating: UInt8(7), count: 200))

    private func put(_ bytes: Data, _ name: String) throws -> URL {
        let url = folder.appending(path: name)
        try bytes.write(to: url)
        return url
    }

    /// Combines the files as the Library does and answers how many pages came
    /// out and what the person was told.
    private func combine(_ urls: [URL]) async throws -> (pages: Int, said: String) {
        let library = LibraryModel(store: RecentsStore(fileURL: folder.appending(path: "recents.json")),
                                   documentsFolder: documents, indexURL: folder.appending(path: "index/library.wlx"),
                                   arrivalsStore: ArrivalsStore(fileURL: folder.appending(path: "arrivals.json")), inboxURL: inbox)
        library.combine(urls: urls)
        let deadline = Date(timeIntervalSinceNow: 30)
        while library.opened == nil, library.leftOut == nil, library.error == nil {
            guard Date() < deadline else { XCTFail("nothing was made and nothing was said"); break }
            try await Task.sleep(for: .milliseconds(30))
        }
        let said = library.leftOut?.note ?? library.error.map { String(describing: $0) } ?? ""
        let made = try FileManager.default.contentsOfDirectory(at: documents, includingPropertiesForKeys: nil).first { $0.pathExtension == "pdf" }
        library.closeDocument()
        return (made.flatMap { PDFDocument(url: $0)?.pageCount } ?? 0, said)
    }

    private func openPages() async throws -> (DocumentModel, PagesModel) {
        let model = try await PartB.loadedModel(Self.invoice, in: folder)
        return (model, PagesModel(model: model))
    }

    private func settle(_ pages: PagesModel) async throws {
        let deadline = Date(timeIntervalSinceNow: 30)
        while pages.working {
            guard Date() < deadline else { XCTFail("the pages did not settle"); return }
            try await Task.sleep(for: .milliseconds(30))
        }
    }

    nonisolated private static func provider(_ url: URL) -> NSItemProvider {
        NSItemProvider(contentsOf: url) ?? NSItemProvider()
    }

    /// As the share extension does it.
    private func share(_ providers: [NSItemProvider]) async throws -> ShareIntake.Taken {
        await ShareIntake.take(
            providers, into: inbox, picturesName: "Pictures",
            read: { data, pages, bytes in
                await PicturePages.reading(data, maxPixels: 2200, room: .init(pages: pages, bytes: bytes))
                    .map { ShareIntake.Pages(pages: $0.pages, unreadable: $0.unreadable, over: $0.over) }
            },
            makePDF: { try? await PicturePages.pdf(of: $0) })
    }

    /// A grey TIFF of `pages` pages, written by hand so that the small copy
    /// some scanners keep of the first page can be put in, after it or elsewhere.
    static func tiff(pages: Int, smallCopyAt: Int? = nil) -> Data {
        var out: Data = Data("II".utf8) + word(42) + long(0)
        var link = 4
        var images = (0..<pages).map { (width: 120 + $0, height: 160, copy: 0) }
        if let smallCopyAt { images.insert((width: 30, height: 40, copy: 1), at: smallCopyAt) }
        for image in images {
            let pixels = out.count
            out += Data(repeating: 180, count: image.width * image.height)
            let start = out.count
            out.replaceSubrange(link..<link + 4, with: long(start))
            // Type 3 is a short number, 4 a long one; one value each.
            let tags: [(tag: Int, type: Int, value: Int)] = [
                (254, 4, image.copy), (256, 4, image.width), (257, 4, image.height), (258, 3, 8), (259, 3, 1), (262, 3, 1),
                (273, 4, pixels), (277, 3, 1), (278, 4, image.height), (279, 4, image.width * image.height),
            ]
            out += word(tags.count)
            for tag in tags { out += word(tag.tag) + word(tag.type) + long(1) + long(tag.value) }
            link = out.count
            out += long(0)
        }
        return out
    }

    private static func word(_ value: Int) -> Data { Data([UInt8(value & 255), UInt8(value >> 8 & 255)]) }
    private static func long(_ value: Int) -> Data { word(value & 65_535) + word(value >> 16) }
}
