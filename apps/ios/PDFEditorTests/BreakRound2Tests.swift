@testable import PDFEditor
import PDFKit
import SwiftUI
import WarraqCore
import XCTest

/// The tester's own checks (PR 166), for one run only: taken out again after it.
@MainActor
final class BreakRound2Tests: XCTestCase {
    private var folder: URL!
    private var documents: URL { folder.appending(path: "Documents", directoryHint: .isDirectory) }
    private static let invoice = "coretext-sfarabic-mixed-invoice"

    override func setUp() async throws {
        continueAfterFailure = true
        folder = try PartB.folder()
        try FileManager.default.createDirectory(at: documents, withIntermediateDirectories: true)
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: folder)
    }

    private func say(_ id: String, _ text: String) {
        print("BREAK \(id): \(text.replacingOccurrences(of: "\n", with: " / "))")
    }

    private func until(_ seconds: TimeInterval = 40, _ done: () -> Bool) async throws -> Bool {
        let deadline = Date(timeIntervalSinceNow: seconds)
        while Date() < deadline {
            if done() { return true }
            try await Task.sleep(for: .milliseconds(50))
        }
        return done()
    }

    private func library() -> LibraryModel {
        let library = LibraryModel(store: RecentsStore(fileURL: folder.appending(path: "recents.json")),
                                   documentsFolder: documents,
                                   indexURL: folder.appending(path: "index/library.wlx"),
                                   arrivalsStore: ArrivalsStore(fileURL: folder.appending(path: "arrivals.json")),
                                   inboxURL: folder.appending(path: "Inbox", directoryHint: .isDirectory))
        library.refresh()
        return library
    }

    private func dot(_ width: Int = 60, _ height: Int = 80) throws -> CGImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let image = UIGraphicsImageRenderer(size: CGSize(width: width, height: height), format: format).image { context in
            UIColor.white.setFill()
            context.fill(CGRect(x: 0, y: 0, width: width, height: height))
            UIColor.black.setFill()
            context.fill(CGRect(x: 10, y: 10, width: 20, height: 4))
        }
        return try XCTUnwrap(image.cgImage)
    }

    private func readAloudFile(_ name: String, last: String?) throws -> URL {
        let bounds = CGRect(x: 0, y: 0, width: 595, height: 842)
        let font = UIFont.systemFont(ofSize: 28)
        let picture = UIGraphicsImageRenderer(size: CGSize(width: 480, height: 120)).image { context in
            UIColor.white.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 480, height: 120))
            ("Payment is due in March" as NSString).draw(at: CGPoint(x: 20, y: 40), withAttributes: [.font: font])
        }
        let bytes = UIGraphicsPDFRenderer(bounds: bounds).pdfData { context in
            context.beginPage()
            ("The first page has words." as NSString).draw(at: CGPoint(x: 60, y: 80), withAttributes: [.font: font])
            if last != nil {
                context.beginPage()
                picture.draw(at: CGPoint(x: 60, y: 80))
            }
            context.beginPage()
            if let last { (last as NSString).draw(at: CGPoint(x: 60, y: 80), withAttributes: [.font: font]) }
        }
        let url = documents.appending(path: "\(name).pdf")
        try bytes.write(to: url)
        return url
    }

    private func stepPastPageOne(_ reader: ReadAloudController, _ model: DocumentModel) async throws {
        reader.start(model, from: 0)
        _ = try await until { !reader.sentences.isEmpty || reader.state == .idle }
        reader.pause()
        for _ in 0..<max(1, reader.sentences.count) { reader.next() }
    }

    func testReadAloudDoesNotSkipAScannedPageSilently() async throws {
        let model = try DocumentModel(url: readAloudFile("scan-between", last: "The third page has words."))
        await model.load()
        let reader = ReadAloudController()
        try await stepPastPageOne(reader, model)
        _ = try await until(30) { reader.page > 0 || reader.state == .idle }
        say("read-aloud-scan", "after page 1 it is on page \(reader.page + 1), saying \(reader.sentences.map(\.text)); page 2 is a scan")
        XCTAssertEqual(reader.page, 1, "the scanned page is read, or said to be left out")
        reader.stop()
        model.close()
    }

    func testReadAloudEndsQuietlyOnABlankLastPage() async throws {
        let model = try DocumentModel(url: readAloudFile("blank-last", last: nil))
        await model.load()
        let reader = ReadAloudController()
        try await stepPastPageOne(reader, model)
        _ = try await until(30) { reader.state == .idle }
        say("read-aloud-end", "at the end of a file whose last page is blank: state \(reader.state), message \(reader.error.map { "\($0)" } ?? "none")")
        XCTAssertNil(reader.error, "a reading that went to the end does not end by saying there is no text")
        reader.stop()
        model.close()
    }

    func testDeleteEverythingDeletesEverything() async throws {
        let library = library()
        let store = SignatureStore()
        let hadSignature = store.exists
        try FileManager.default.createDirectory(at: store.fileURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        if !hadSignature { try Data("kept".utf8).write(to: store.fileURL) }
        let cloud = CloudCenter.root.appending(path: "onedrive/break-test", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: cloud, withIntermediateDirectories: true)
        try PartB.fixture(Self.invoice).write(to: cloud.appending(path: "Salary.pdf"))
        let sorted = documents.appending(path: ".zood-sort-undo", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: sorted, withIntermediateDirectories: true)
        try PartB.fixture(Self.invoice).write(to: sorted.appending(path: "1.pdf"))
        UserDefaults.standard.set("zood", forKey: SettingsKey.theme)
        await library.deleteEverything()
        let left = [
            ("the drawn signature", store.exists),
            ("the copy of a cloud document", FileManager.default.fileExists(atPath: cloud.appending(path: "Salary.pdf").path)),
            ("the originals Sort put aside", FileManager.default.fileExists(atPath: sorted.appending(path: "1.pdf").path)),
            ("the theme", UserDefaults.standard.string(forKey: SettingsKey.theme) != nil),
        ].filter(\.1).map(\.0)
        say("delete-everything", "still on the device after Delete everything: \(left.isEmpty ? "nothing" : left.joined(separator: ", "))")
        XCTAssertTrue(left.isEmpty, "still there: \(left)")
        try? FileManager.default.removeItem(at: cloud)
        if !hadSignature { try? FileManager.default.removeItem(at: store.fileURL) }
        UserDefaults.standard.removeObject(forKey: SettingsKey.theme)
    }

    func testTheScannerSaysWhenItIsFull() async throws {
        let session = ScanSession(documentsFolder: documents)
        let image = try dot()
        await session.add(images: Array(repeating: image, count: 60), origin: .documentCamera, detect: false)
        say("scan-limit", "60 pages from the camera: \(session.pages.count) kept, said: \(String(describing: session.error))")
        XCTAssertTrue(session.pages.count == 60 || session.error != nil, "pages left out are said")
    }

    func testASecondCardIsNotLost() async throws {
        let session = ScanSession(mode: .idCard, documentsFolder: documents)
        let image = try dot(320, 200)
        await session.add(images: [image, image, image, image], origin: .documentCamera, detect: false)
        let done = try await until { !session.isProcessing && session.composedPage != nil }
        XCTAssertTrue(done)
        say("scan-two-cards", "4 pictures of 2 cards: \(session.pages.count) on the strip, \(session.outputPictures().count) page in the PDF (first card only), said: \(String(describing: session.error))")
        XCTAssertGreaterThan(session.outputPictures().count, 1, "the second card is in the PDF, or its loss is said")
    }

}

/// The one that ends the app itself: last, and alone, so what it takes down
/// is only its own.
@MainActor
final class ZBreakCrashTests: XCTestCase {
    func testABookScannedPastTheLimitDoesNotEndTheApp() async throws {
        let folder = try PartB.folder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let session = ScanSession(documentsFolder: folder)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let picture = UIGraphicsImageRenderer(size: CGSize(width: 400, height: 300), format: format).image { context in
            UIColor.white.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 400, height: 300))
            UIColor.gray.setFill()
            context.fill(CGRect(x: 198, y: 0, width: 4, height: 300))
        }
        let image = try XCTUnwrap(picture.cgImage)
        await session.add(images: Array(repeating: image, count: 49), origin: .documentCamera, detect: false)
        session.mode = .book
        await session.add(images: [image], origin: .documentCamera, detect: false)
        print("BREAK scan-past-limit: 49 pages and one book spread: \(session.pages.count) pages (the limit is \(ScanSession.maxPages)); adding one more now")
        await session.add(images: [image], origin: .documentCamera, detect: false)
        print("BREAK scan-past-limit: the app is still running, \(session.pages.count) pages")
        XCTAssertLessThanOrEqual(session.pages.count, ScanSession.maxPages + 1)
    }
}
