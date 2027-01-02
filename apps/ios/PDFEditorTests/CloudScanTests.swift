@testable import PDFEditor
import SwiftUI
import UIKit
import WarraqCore
import XCTest

/// A drive in memory: what a file is, at which version, and what was made
/// beside it. A save checks the version it was made from, as OneDrive does.
private actor FakeDrive: CloudDrive {
    struct File {
        var name: String
        var version: Int
        var bytes: Data
    }

    nonisolated let provider = CloudProvider.onedrive
    private(set) var files: [String: File]
    /// Names of the files made beside another ("… (from iPhone).pdf").
    private(set) var made: [String] = []
    private var online = true
    private var takesNewFiles = true

    init(_ files: [String: File]) { self.files = files }

    func go(online: Bool) { self.online = online }
    func refuseNewFiles() { takesNewFiles = false }
    func changedElsewhere(_ key: String, _ text: String) {
        files[key]?.bytes = Data(text.utf8)
        files[key]?.version += 1
    }
    func text(_ key: String) -> String? { files[key].map { String(decoding: $0.bytes, as: UTF8.self) } }

    private func saved(_ key: String) throws -> CloudSaved {
        guard let file = files[key] else { throw CloudError.notFound }
        return CloudSaved(key: key, name: file.name, version: String(file.version), parentKey: "folder")
    }

    func account() -> String { "someone" }
    func list(folder _: String?, next _: String?) -> CloudListing { CloudListing(entries: [], next: nil) }
    func search(_: String, next _: String?) -> CloudListing { CloudListing(entries: [], next: nil) }

    func open(_ key: String) throws -> (saved: CloudSaved, bytes: Data) {
        guard online else { throw CloudError.offline }
        return (try saved(key), files[key]?.bytes ?? Data())
    }

    func saveRevision(_ key: String, bytes: Data, expected: String?) async throws -> CloudSaved {
        // An upload takes a while, and another can come in meanwhile.
        try await Task.sleep(for: .milliseconds(120))
        guard online else { throw CloudError.offline }
        guard let file = files[key] else { throw CloudError.notFound }
        guard expected == String(file.version) else { throw CloudError.conflict }
        files[key] = File(name: file.name, version: file.version + 1, bytes: bytes)
        return try saved(key)
    }

    func saveNew(folder _: String?, name: String, bytes: Data) throws -> CloudSaved {
        guard online, takesNewFiles else { throw CloudError.offline }
        let key = "new-\(made.count)"
        made.append(name)
        files[key] = File(name: name, version: 1, bytes: bytes)
        return try saved(key)
    }
}

/// The copies of cloud files on this device, and "Delete everything"
/// (faults P2 and P23 of the break-test of 2026-12-31).
@MainActor
final class CloudScanTests: XCTestCase {
    private var folder: URL!

    override func setUp() async throws {
        folder = try PartB.folder()
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: folder)
    }

    private func until(_ seconds: TimeInterval = 40, _ done: () -> Bool) async throws -> Bool {
        let deadline = Date(timeIntervalSinceNow: seconds)
        while Date() < deadline {
            if done() { return true }
            try await Task.sleep(for: .milliseconds(50))
        }
        return done()
    }

    // MARK: - Cloud copies

    /// OneDrive for work: a drive's number is some 66 letters, the same for
    /// every file in it; the file's own comes after.
    private static let workDrive = "b!Xk3v9QmT7kW1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT1uV2wX3yZ4aB5cD6eF7gH8iJ"
    private var first: String { OneDriveClient.key(drive: Self.workDrive, item: "01ABCDEFGHIJKLMNOPQRSTUVWX234567AA") }
    private var second: String { OneDriveClient.key(drive: Self.workDrive, item: "01ZYXWVUTSRQPONMLKJIHGFEDC765432BB") }

    private func drive() -> FakeDrive {
        FakeDrive([first: .init(name: "Invoice.pdf", version: 1, bytes: Data("first".utf8)),
                   second: .init(name: "Invoice.pdf", version: 1, bytes: Data("second".utf8))])
    }

    private func center(_ drive: FakeDrive) -> CloudCenter {
        CloudCenter(folder: folder, listens: false) { _ in drive }
    }

    private func entry(_ key: String) -> CloudEntry { CloudEntry(key: key, name: "Invoice.pdf", kind: .pdf) }

    private func text(_ url: URL) throws -> String { String(decoding: try Data(contentsOf: url), as: UTF8.self) }

    private func edit(_ url: URL, _ text: String) throws { try Data(text.utf8).write(to: url, options: .atomic) }

    func testTwoCloudFilesOfOneNameHaveCopiesOfTheirOwn() async throws {
        let drive = drive(), center = center(drive)
        let one = try await center.fetch(entry(first), from: .onedrive)
        let two = try await center.fetch(entry(second), from: .onedrive)
        XCTAssertNotEqual(one, two)
        XCTAssertEqual(try text(one), "first")
        XCTAssertEqual(try text(two), "second")

        // What is saved in one goes back to that one.
        try edit(one, "first, signed")
        await center.saved(one)?.value
        let left = await drive.text(first), right = await drive.text(second)
        XCTAssertEqual(left, "first, signed")
        XCTAssertEqual(right, "second", "the other file in the drive is not touched")
    }

    func testTwoSavesInARowAreNotTakenForSomeoneElsesChange() async throws {
        let drive = drive(), center = center(drive)
        let copy = try await center.fetch(entry(first), from: .onedrive)
        try edit(copy, "one change")
        let sending = center.saved(copy)
        try await Task.sleep(for: .milliseconds(30))
        try edit(copy, "two changes")
        center.saved(copy)
        await sending?.value
        let there = await drive.text(first), made = await drive.made
        XCTAssertEqual(there, "two changes", "the last save is the one in the drive")
        XCTAssertEqual(made, [], "no copy beside it")
        XCTAssertEqual(center.link(for: copy)?.waiting, nil)
    }

    func testAChangeNotSentYetIsNotWrittenOverByOpeningTheFileAgain() async throws {
        let drive = drive(), center = center(drive)
        let copy = try await center.fetch(entry(first), from: .onedrive)
        await drive.go(online: false)
        try edit(copy, "changed on the plane")
        await center.saved(copy)?.value
        guard case .failed = center.status else { return XCTFail("the person is told: \(center.status)") }
        XCTAssertEqual(center.link(for: copy)?.waiting, true)

        // Opened from the drive's list again, still without a connection.
        do {
            _ = try await center.fetch(entry(first), from: .onedrive)
            XCTFail("the older version is not put over the change")
        } catch {
            XCTAssertEqual(error as? CloudError, .unsent)
        }
        XCTAssertEqual(try text(copy), "changed on the plane")

        // Another run of the app, online: what waited goes by itself.
        await drive.go(online: true)
        let later = self.center(drive)
        later.sendWaiting()
        let sent = try await until { later.link(for: copy)?.waiting == nil }
        XCTAssertTrue(sent)
        let there = await drive.text(first)
        XCTAssertEqual(there, "changed on the plane")
        let again = try await later.fetch(entry(first), from: .onedrive)
        XCTAssertEqual(try text(again), "changed on the plane")
    }

    func testSomeoneElsesChangeIsKeptAndSaidTruly() async throws {
        let drive = drive(), center = center(drive)
        let copy = try await center.fetch(entry(first), from: .onedrive)
        await drive.changedElsewhere(first, "theirs")
        try edit(copy, "mine")

        // The copy cannot be put beside it: that is not said to be done.
        await drive.refuseNewFiles()
        await center.saved(copy)?.value
        XCTAssertNotEqual(center.status, .failed(CloudError.conflict.localizedDescription), "nothing was saved beside it")
        XCTAssertEqual(center.link(for: copy)?.waiting, true)
        let there = await drive.text(first)
        XCTAssertEqual(there, "theirs")

        let other = self.drive(), working = CloudCenter(folder: folder.appending(path: "other"), listens: false) { _ in other }
        let mine = try await working.fetch(entry(first), from: .onedrive)
        await other.changedElsewhere(first, "theirs")
        try edit(mine, "mine")
        await working.saved(mine)?.value
        XCTAssertEqual(working.status, .failed(CloudError.conflict.localizedDescription))
        let kept = await other.text(first), beside = await other.text("new-0")
        XCTAssertEqual(kept, "theirs")
        XCTAssertEqual(beside, "mine")
    }

    /// iOS gives the app's folder another path at every update; the list kept
    /// before 2026-12-31 named the copies by the old one.
    func testACopyStillKnowsItsDriveFileAfterTheAppWasUpdated() async throws {
        let place = "onedrive/abc/Invoice.pdf"
        let file = folder.appending(path: place)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try edit(file, "changed after the update")
        let link = CloudCenter.Link(provider: .onedrive, saved: CloudSaved(key: first, name: "Invoice.pdf", version: "1", parentKey: nil))
        let old = "/var/mobile/Containers/Data/Application/6F1C2D5A-0000-4000-8000-000000000000/Library/Application Support/Cloud/" + place
        try JSONEncoder().encode([old: link]).write(to: folder.appending(path: "links.json"))

        let drive = drive(), center = center(drive)
        XCTAssertEqual(center.link(for: file)?.saved.key, first)
        await center.saved(file)?.value
        let there = await drive.text(first)
        XCTAssertEqual(there, "changed after the update")
    }

    // MARK: - Delete everything

    func testDeleteEverythingLeavesNothingOfThePersons() async throws {
        let documents = folder.appending(path: "Documents", directoryHint: .isDirectory)
        let library = LibraryModel(store: RecentsStore(fileURL: folder.appending(path: "recents.json")),
                                   documentsFolder: documents,
                                   indexURL: folder.appending(path: "Library/library.wlx"),
                                   arrivalsStore: ArrivalsStore(fileURL: folder.appending(path: "arrivals.json")),
                                   inboxURL: folder.appending(path: "Shared", directoryHint: .isDirectory))
        let temporary = FileManager.default.temporaryDirectory
        let written = [
            "a document": documents.appending(path: "Salary.pdf"),
            "a Word file Batch made": documents.appending(path: "Salary.docx"),
            "a note of the scanner": documents.appending(path: "Scan 2026-12-31 10.20.txt"),
            "the originals Sort put aside": documents.appending(path: "\(SortPlan.asideName)/1.pdf"),
            "a file another app copied in": documents.appending(path: "Inbox/Letter.pdf"),
            "work an earlier run left": library.unsavedFolder.appending(path: "earlier/0-Salary.pdf"),
            "the copy of a cloud file": CloudCenter.root.appending(path: "onedrive/cloud-scan-test/Salary.pdf"),
            "the drawn signature": SignatureStore().fileURL,
            "a copy made to share": temporary.appending(path: "share-\(UUID().uuidString)/Salary.pdf"),
            "an export": temporary.appending(path: "export-\(UUID().uuidString)/Salary.docx"),
        ]
        for url in written.values {
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data("%PDF-1.4".utf8).write(to: url)
        }
        // Not the app's: a picture someone put in its folder with Files.
        let theirs = documents.appending(path: "Holiday.jpg")
        try Data("picture".utf8).write(to: theirs)
        let settings = [SettingsKey.theme, SettingsKey.startScreen, "library.sort", "remote.lastPC"]
        let defaults = UserDefaults.standard
        let hadSeen = defaults.object(forKey: SettingsKey.onboardingSeen)
        for key in settings { defaults.set("something", forKey: key) }
        defaults.set(true, forKey: SettingsKey.onboardingSeen)
        library.refresh()

        await library.deleteEverything()

        let left = written.filter { FileManager.default.fileExists(atPath: $0.value.path) }.map(\.key).sorted()
        XCTAssertEqual(left, [], "still on the device")
        XCTAssertEqual(settings.filter { defaults.object(forKey: $0) != nil }, [], "settings still there")
        XCTAssertTrue(defaults.bool(forKey: SettingsKey.onboardingSeen), "the welcome does not come back")
        XCTAssertTrue(FileManager.default.fileExists(atPath: theirs.path))
        defaults.set(hadSeen, forKey: SettingsKey.onboardingSeen)
    }

    // MARK: - The scanner (P9, P10, P11)

    private func picture(_ width: Int = 60, _ height: Int = 80) throws -> CGImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let image = UIGraphicsImageRenderer(size: CGSize(width: width, height: height), format: format).image { context in
            UIColor.white.setFill()
            context.fill(CGRect(x: 0, y: 0, width: width, height: height))
            UIColor.gray.setFill()
            context.fill(CGRect(x: width / 2 - 2, y: 0, width: 4, height: height))
        }
        return try XCTUnwrap(image.cgImage)
    }

    /// A message as its words and numbers. Two keys with the very same ones
    /// were once not equal to SwiftUI (2027-01-02), after eight runs in which they were.
    private func said(_ message: LocalizedStringKey?) -> String {
        String(describing: message)
    }

    func testABookScannedPastTheLimitKeepsItsPagesAndSaysWhatIsLeftOut() async throws {
        let session = ScanSession(documentsFolder: folder)
        let image = try picture(400, 300)
        await session.add(images: Array(repeating: image, count: 49), origin: .documentCamera, detect: false)
        XCTAssertNil(session.error, "49 pages fit")
        session.mode = .book
        // A spread is two pages and there is room for one: it does not come in halved.
        await session.add(images: [image], origin: .documentCamera, detect: false)
        XCTAssertEqual(session.pages.count, 49)
        XCTAssertEqual(said(session.error), said("A scan holds \(50) pages. Pictures left out: \(1). Save this scan, then scan the rest as a new one."))
        session.clearError()
        session.mode = .document
        await session.add(images: [image, image], origin: .documentCamera, detect: false)
        XCTAssertEqual(session.pages.count, 50)
        XCTAssertNotNil(session.error)
        session.clearError()
        // Full, and asked again: this is where the app ended.
        session.mode = .book
        await session.add(images: [image], origin: .documentCamera, detect: false)
        XCTAssertEqual(session.pages.count, 50)
        XCTAssertNotNil(session.error)
    }

    func testTheScannerSaysHowManyPagesDidNotComeIn() async throws {
        let image = try picture()
        let whole = ScanSession(documentsFolder: folder)
        await whole.add(images: Array(repeating: image, count: 60), origin: .documentCamera, detect: false)
        XCTAssertEqual(whole.pages.count, 50)
        XCTAssertEqual(said(whole.error), said("A scan holds \(50) pages. Pictures left out: \(10). Save this scan, then scan the rest as a new one."))
        XCTAssertTrue(whole.isErrorAboutPagesLeftOut)

        // The camera hands over no more than a scan holds, and says how many there were.
        let camera = ScanSession(documentsFolder: folder)
        await camera.add(images: [image], origin: .documentCamera, detect: false, beyond: 7, unreadable: 2)
        XCTAssertEqual(camera.pages.count, 1)
        XCTAssertEqual(said(camera.error), said("A scan holds \(50) pages. Pictures left out: \(7), and \(2) more could not be read. Save this scan, then scan the rest as a new one."))
        camera.clearError()
        await camera.add(images: [image], origin: .picture, detect: false, unreadable: 3)
        XCTAssertEqual(said(camera.error), said("Pictures that could not be read, and were left out: \(3)."))
        camera.clearError()
        XCTAssertNil(camera.error)
        XCTAssertFalse(camera.isErrorAboutPagesLeftOut)
    }

    /// SwiftUI can build the scanner's view twice around one session: what it
    /// was opened with still comes in once.
    func testTheScannerTakesWhatItWasOpenedWithOnce() {
        let session = ScanSession(documentsFolder: folder)
        XCTAssertTrue(session.takesStart())
        XCTAssertFalse(session.takesStart())
    }

    /// The text read belongs to the pages it was read from: with a page more,
    /// less, moved or changed it is read again. The sheet showed the old words
    /// and had no button to read the new page.
    func testTheTextReadIsForgottenWhenThePagesChange() async throws {
        let session = ScanSession(documentsFolder: folder)
        let image = try picture()
        await session.add(images: [image, image], origin: .documentCamera, detect: false)
        await session.recognize()
        XCTAssertNotNil(session.recognizedText, "read, with or without words")

        await session.add(images: [image], origin: .documentCamera, detect: false)
        XCTAssertNil(session.recognizedText, "a page was added")
        await session.recognize()
        XCTAssertNotNil(session.recognizedText)

        session.move(session.pages[2].id, before: session.pages[0].id)
        XCTAssertNil(session.recognizedText, "a page was moved")
        await session.recognize()

        session.remove(session.pages[0].id)
        XCTAssertNil(session.recognizedText, "a page was removed")
        await session.recognize()

        session.setQuad(Quad.whole(CGSize(width: 30, height: 40)), for: session.pages[0].id)
        XCTAssertNil(session.recognizedText, "a page was cut anew")
        await session.recognize()
        XCTAssertNotNil(session.recognizedText)
    }

    private struct ReadingFailed: Error {}

    /// A page that could not be read is not a page with no words: it is said,
    /// in the text's sheet and after the PDF is saved, and the pages are kept.
    func testAPageThatCouldNotBeReadIsSaid() async throws {
        let session = ScanSession(documentsFolder: folder)
        await session.add(images: [try picture(), try picture(80, 60)], origin: .documentCamera, detect: false)
        session.reader = { picture, languages in
            // The second page, which lies on its side.
            guard picture.width < picture.height else { throw ReadingFailed() }
            let box = CGRect(x: 5, y: 5, width: 20, height: 8)
            return Recognition(lines: [RecognizedLine(text: "words", box: box, words: [RecognizedWord(text: "words", box: box, confidence: 1)],
                                                      confidence: 1, isRightToLeft: false)],
                               languages: languages, imageSize: CGSize(width: picture.width, height: picture.height))
        }
        await session.recognize()
        XCTAssertEqual(session.recognizedText, "words")
        XCTAssertEqual(session.unreadPages, 1)

        let url = try await session.savePDF(named: "Half read")
        XCTAssertEqual(session.unreadPages, 1, "said after saving too")
        let core = try await Core.open(bytes: try Data(contentsOf: url))
        let pages = await core.pageCount
        XCTAssertEqual(pages, 2)
        let found = try await core.search("words")
        XCTAssertEqual(found, [0])

        session.reader = { _, languages in Recognition(lines: [], languages: languages, imageSize: .zero) }
        await session.recognize()
        XCTAssertEqual(session.recognizedText, "")
        XCTAssertEqual(session.unreadPages, 0, "no words is no failure")
    }

    func testEveryCardHasAPageOfItsOwnInThePDF() async throws {
        let session = ScanSession(mode: .idCard, documentsFolder: folder)
        let image = try picture(320, 200)
        await session.add(images: Array(repeating: image, count: 5), origin: .documentCamera, detect: false)
        let done = try await until { !session.isProcessing && session.composedPage != nil }
        XCTAssertTrue(done)
        XCTAssertEqual(session.pages.map(\.side), [.front, .back, .front, .back, .front])
        XCTAssertEqual(session.outputs().map(\.sides.count), [2, 2, 1])
        XCTAssertEqual(session.outputCount, 3)
        XCTAssertEqual(session.outputPictures().count, 3)

        // The stage shows the card chosen on the strip.
        XCTAssertEqual(session.selectedOutput, 2, "the last picture taken")
        session.selectedID = session.pages[1].id
        XCTAssertEqual(session.selectedOutput, 0)

        session.ocrEnabled = false
        let url = try await session.savePDF(named: "Cards")
        let core = try await Core.open(bytes: try Data(contentsOf: url))
        let pages = await core.pageCount
        XCTAssertEqual(pages, 3)

        // Passports: a page each.
        session.passport = true
        XCTAssertEqual(session.outputCount, 5)
        XCTAssertEqual(session.outputs().map(\.sides.count), [1, 1, 1, 1, 1])
        // And no card at all: every picture is a page.
        session.mode = .document
        XCTAssertEqual(session.outputCount, 5)
        XCTAssertNil(session.outputs().first?.kind)
    }
}
