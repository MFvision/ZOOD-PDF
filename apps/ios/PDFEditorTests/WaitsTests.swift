@testable import PDFEditor
import PDFKit
import WarraqCore
import XCTest

/// Files that have to be waited for, as those of iCloud Drive and OneDrive do:
/// the app goes on meanwhile, and iOS has no reason to end it (rows P74 to
/// P79, 2027-01-02). The simulator has no such drive, so here another holds the
/// file for four seconds, which the app waits out in the same way.
@MainActor
final class WaitsTests: XCTestCase {
    private var folder: URL!
    private var outside: URL!
    private var bookmark: Data?
    private var documents: URL { folder.appending(path: "Documents", directoryHint: .isDirectory) }

    private static let threePages = "chrome-notonaskh-justified-3pages"
    private static let invoice = "coretext-sfarabic-mixed-invoice"
    /// How long a file is held, and how long the screen may stand still: a
    /// busy Mac stops it for a moment too, never for most of that time.
    nonisolated private static let held: TimeInterval = 4
    private static let still = Duration.seconds(2.5)

    override func setUp() async throws {
        continueAfterFailure = true
        folder = try PartB.folder()
        try FileManager.default.createDirectory(at: documents, withIntermediateDirectories: true)
        // Outside the app's own storage, as a file of a drive is.
        outside = URL(filePath: "/private/tmp/warraq-waits-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: outside, withIntermediateDirectories: true)
        bookmark = UserDefaults.standard.data(forKey: ChosenFolder.bookmarkKey)
        ChosenFolder.forget()
    }

    override func tearDown() async throws {
        UserDefaults.standard.set(bookmark, forKey: ChosenFolder.bookmarkKey)
        try? FileManager.default.removeItem(at: folder)
        try? FileManager.default.removeItem(at: outside)
    }

    // MARK: - Helpers

    /// Has its turn with a file, as a drive does while it fetches one, and
    /// gives it back after `held` seconds; `atEnd` is done to the file first.
    private func hold(_ url: URL, atEnd: @escaping @Sendable (URL) -> Void = { _ in }) async {
        await withCheckedContinuation { (begun: CheckedContinuation<Void, Never>) in
            Thread.detachNewThread {
                var error: NSError?
                var has = false
                NSFileCoordinator().coordinate(writingItemAt: url, options: [], error: &error) { place in
                    has = true
                    begun.resume()
                    Thread.sleep(forTimeInterval: Self.held)
                    atEnd(place)
                }
                if !has { begun.resume() }
            }
        }
    }

    /// The longest the main thread stood still.
    @MainActor
    private final class Beat {
        private(set) var longest = Duration.zero
        private var last = ContinuousClock.now
        private var task: Task<Void, Never>?

        init() {
            task = Task { [weak self] in
                while !Task.isCancelled {
                    self?.note()
                    try? await Task.sleep(for: .milliseconds(20))
                }
            }
        }

        private func note() {
            let now = ContinuousClock.now
            longest = max(longest, now - last)
            last = now
        }

        func stop() -> Duration {
            note()
            task?.cancel()
            return longest
        }
    }

    private func until(_ seconds: TimeInterval = 40, _ done: () -> Bool) async throws -> Bool {
        let deadline = Date(timeIntervalSinceNow: seconds)
        while Date() < deadline {
            if done() { return true }
            try await Task.sleep(for: .milliseconds(30))
        }
        return done()
    }

    private func library() -> LibraryModel {
        LibraryModel(store: RecentsStore(fileURL: folder.appending(path: "recents.json")),
                     documentsFolder: documents,
                     indexURL: folder.appending(path: "index/library.wlx"),
                     arrivalsStore: ArrivalsStore(fileURL: folder.appending(path: "arrivals.json")),
                     inboxURL: folder.appending(path: "Inbox", directoryHint: .isDirectory))
    }

    private func put(_ fixture: String, in place: URL, as name: String) throws -> URL {
        let url = place.appending(path: name)
        try FileManager.default.copyItem(at: PartB.fixtureURL(fixture), to: url)
        return url
    }

    private struct Rotate: Encodable { let pages: [Int]; let quarterTurns: Int }

    private func rotate(_ model: DocumentModel, _ page: Int) async throws {
        try await model.apply("pages.rotate", args: Rotate(pages: [page], quarterTurns: 1))
    }

    private func opened(_ url: URL) async throws -> DocumentModel {
        let model = try await DocumentModel.reading(url)
        await model.load()
        XCTAssertTrue(model.isReady)
        return model
    }

    // MARK: - The chosen folder

    /// Each time the app came to the front the folder was listed before the
    /// screen could answer. A drive makes that long; thousands of files do too.
    func testTheChosenFolderIsListedAwayFromTheScreen() async throws {
        for part in 0 ..< 30 {
            let inner = outside.appending(path: "Folder \(part)", directoryHint: .isDirectory)
            try FileManager.default.createDirectory(at: inner, withIntermediateDirectories: true)
            for file in 0 ..< 100 {
                FileManager.default.createFile(atPath: inner.appending(path: "Paper \(file).pdf").path, contents: nil)
            }
        }
        let clock = ContinuousClock()
        let listing = clock.measure {
            XCTAssertEqual(LibraryListing.files(documentsFolder: documents, chosen: ChosenFolder(url: outside)).count, 3000)
        }
        let library = self.library()
        try ChosenFolder.choose(outside)
        let waited = clock.measure { library.refresh() }
        XCTAssertLessThan(waited, listing / 3, "the list took \(listing), and the screen stood still for \(waited)")
        let listed = try await until { library.folderFiles.count == 3000 }
        XCTAssertTrue(listed, "\(library.folderFiles.count) of 3000 files")
        XCTAssertEqual(library.chosenFolder?.name, outside.lastPathComponent)

        // Let go of while it is being listed: it does not come back.
        library.refresh()
        await library.forgetFolder()
        try await Task.sleep(for: listing * 2 + .milliseconds(500))
        XCTAssertTrue(library.folderFiles.isEmpty)
        XCTAssertNil(library.chosenFolder)
    }

    /// The app starts, and the index is read before the folder is known: what
    /// was read in the folder is not taken for gone, and one of its documents
    /// opens from a search of the phone at once.
    func testAStartKeepsWhatWasReadInTheChosenFolder() async throws {
        _ = try put(Self.invoice, in: outside, as: "Invoice.pdf")
        try ChosenFolder.choose(outside)
        let key = "folder/Invoice.pdf"
        for start in 1 ... 2 {
            let library = self.library()
            library.refresh()
            await library.prepareIndex()
            library.indexNow()
            // The run over My documents can come first, and the folder's after it.
            let read = try await until {
                library.indexer?.summary != nil && library.indexer?.isRunning == false && library.indexer?.catalog[key] != nil
            }
            XCTAssertTrue(read, "start \(start)")
            XCTAssertEqual(library.indexer?.summary?.forgotten, 0, "start \(start)")
            XCTAssertEqual(library.indexer?.summary?.added, start == 1 ? 1 : 0, "start \(start)")
        }
        let library = self.library()
        library.refresh()
        library.open(key: key)
        let shown = try await until { library.opened?.isReady == true }
        XCTAssertTrue(shown)
        XCTAssertNil(library.error)
        library.closeDocument()
    }

    /// A folder that cannot be read just now (OneDrive signed out) is not an
    /// empty one: what was read in it is still found, and what is new in My
    /// documents is read all the same. "Delete everything" takes that too.
    func testAFolderOutOfReachIsNotForgotten() async throws {
        _ = try put(Self.invoice, in: outside, as: "Invoice.pdf")
        try await stays("folder/Invoice.pdf", without: outside)
    }

    /// Nor is a folder inside it, when the rest answers.
    func testAPartOfTheFolderOutOfReachIsNotForgotten() async throws {
        let part = outside.appending(path: "Part", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: part, withIntermediateDirectories: true)
        _ = try put(Self.invoice, in: part, as: "Invoice.pdf")
        _ = try put(Self.invoice, in: outside, as: "Beside.pdf")
        try await stays("folder/Part/Invoice.pdf", without: part)
    }

    private func stays(_ key: String, without place: URL) async throws {
        try ChosenFolder.choose(outside)
        let before = self.library()
        before.refresh()
        await before.prepareIndex()
        before.indexNow()
        let read = try await until { before.indexer?.isRunning == false && before.indexer?.catalog[key] != nil }
        XCTAssertTrue(read)

        let manager = FileManager.default
        try manager.setAttributes([.posixPermissions: 0], ofItemAtPath: place.path)
        defer { try? manager.setAttributes([.posixPermissions: 0o755], ofItemAtPath: place.path) }
        _ = try put(Self.invoice, in: documents, as: "New.pdf")
        let library = self.library()
        library.refresh()
        await library.prepareIndex()
        library.indexNow()
        let new = try await until {
            library.indexer?.isRunning == false && library.indexer?.catalog.keys.contains { $0.hasSuffix("New.pdf") } == true
        }
        XCTAssertTrue(new, "a new file was not read while the folder is out of reach")
        // A run that follows the folder's list ends as well.
        try await Task.sleep(for: .seconds(1))
        _ = try await until { library.indexer?.isRunning == false }
        let indexer = try XCTUnwrap(library.indexer)
        let kept = try? await indexer.index.document(key: key)
        XCTAssertNotNil(kept, "the folder's papers were forgotten")

        await indexer.deleteEverything()
        let left = try? await indexer.index.document(key: key)
        XCTAssertNil(left)
    }

    // MARK: - Save

    func testSavingDoesNotHoldTheScreen() async throws {
        let file = try put(Self.threePages, in: outside, as: "Lease.pdf")
        let model = try await opened(file)
        try await rotate(model, 0)
        await hold(file)
        let beat = Beat()
        try await model.save()
        let longest = beat.stop()
        XCTAssertLessThan(longest, Self.still, "the screen stood still for \(longest)")
        XCTAssertFalse(model.isEdited)
        XCTAssertEqual(PDFDocument(url: file)?.page(at: 0)?.rotation, 90)
        model.close()
    }

    /// What is changed while the file is being saved is not lost, and not
    /// called saved.
    func testAChangeMadeWhileSavingIsStillToBeSaved() async throws {
        let file = try put(Self.threePages, in: outside, as: "Lease.pdf")
        let model = try await opened(file)
        try await rotate(model, 0)
        await hold(file)
        let saving = Task { try await model.save() }
        try await Task.sleep(for: .milliseconds(200))
        try await rotate(model, 1)
        try await saving.value
        XCTAssertTrue(model.isEdited, "the second page's turn is not in the file")
        XCTAssertEqual(PDFDocument(url: file)?.page(at: 0)?.rotation, 90)
        XCTAssertEqual(PDFDocument(url: file)?.page(at: 1)?.rotation, 0)
        try await model.save()
        XCTAssertFalse(model.isEdited)
        XCTAssertEqual(PDFDocument(url: file)?.page(at: 1)?.rotation, 90)
        model.close()
    }

    /// Left while it is being saved: nobody is asked about changes that are on
    /// their way into the file, and they arrive.
    func testLeavingWhileItIsSavedAsksNothing() async throws {
        let file = try put(Self.threePages, in: outside, as: "Lease.pdf")
        let library = self.library()
        library.refresh()
        library.open(url: file)
        let ready = try await until { library.opened?.isReady == true }
        XCTAssertTrue(ready)
        let model = try XCTUnwrap(library.opened)
        try await rotate(model, 0)
        await hold(file)
        let saving = Task { try await model.save() }
        try await Task.sleep(for: .milliseconds(200))
        library.opened = nil
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertTrue(library.leftUnsaved.isEmpty, "asked about while it was being saved")
        try await saving.value
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertTrue(library.leftUnsaved.isEmpty)
        XCTAssertEqual(PDFDocument(url: file)?.page(at: 0)?.rotation, 90)
    }

    // MARK: - Other files

    func testAddingToMyDocumentsDoesNotHoldTheScreen() async throws {
        let file = try put(Self.invoice, in: outside, as: "Invoice.pdf")
        let library = self.library()
        library.refresh()
        await hold(file)
        let beat = Beat()
        let added = await library.addToLibrary(url: file)
        let longest = beat.stop()
        XCTAssertLessThan(longest, Self.still, "the screen stood still for \(longest)")
        XCTAssertEqual(try added.map { try Data(contentsOf: $0) }, try PartB.fixture(Self.invoice))
        XCTAssertEqual(library.documents.count, 1)
    }

    /// A file picked while the drive is still bringing it: it was read as it
    /// lay there, and called one that cannot be read.
    func testAPickedFileStillOnItsWayIsWaitedFor() async throws {
        let whole = try PartB.fixture(Self.invoice)
        let arrives: @Sendable (URL) -> Void = { try? whole.write(to: $0) }

        let compared = outside.appending(path: "Older.pdf")
        try Data("%PDF-1.7".utf8).write(to: compared)
        await hold(compared, atEnd: arrives)
        let compare = CompareModel(this: CompareSide(name: "this", bytes: whole))
        let beat = Beat()
        await compare.choose(url: compared)
        let longest = beat.stop()
        XCTAssertLessThan(longest, Self.still, "the screen stood still for \(longest)")
        XCTAssertFalse(compare.otherUnreadable)
        XCTAssertEqual(compare.other?.bytes, whole)

        let joined = outside.appending(path: "Joined.pdf")
        try Data("%PDF-1.7".utf8).write(to: joined)
        await hold(joined, atEnd: arrives)
        let library = self.library()
        library.refresh()
        library.combine(urls: [joined, compared])
        let made = try await until { library.opened?.isReady == true || library.leftOut != nil || library.error != nil }
        XCTAssertTrue(made)
        XCTAssertNil(library.leftOut?.note)
        XCTAssertEqual(library.opened?.pageCount, 2)
        library.closeDocument()
    }

    /// A drive that is signed out answers as if the file were gone. It was
    /// taken off Recents for that, for good.
    func testARecentFileThatIsNotFoundStaysInRecents() async throws {
        let file = try put(Self.invoice, in: outside, as: "Invoice.pdf")
        let library = self.library()
        let recent = RecentDocument(name: "Invoice", bookmark: try file.bookmarkData(options: .minimalBookmark), pageCount: 1)
        try library.store.remember(recent)
        library.refresh()
        try FileManager.default.removeItem(at: file)
        library.open(recent)
        let said = try await until { library.error != nil }
        XCTAssertTrue(said, "the person is told")
        XCTAssertEqual(library.store.load().map(\.id), [recent.id])

        // One of the app's own that is gone is gone.
        library.error = nil
        let own = try put(Self.invoice, in: documents, as: "Own.pdf")
        let second = RecentDocument(name: "Own", bookmark: try own.bookmarkData(options: .minimalBookmark), pageCount: 1)
        try library.store.remember(second)
        library.refresh()
        try FileManager.default.removeItem(at: own)
        library.open(second)
        XCTAssertNotNil(library.error)
        XCTAssertEqual(library.store.load().map(\.id), [recent.id])
    }

    /// A file that was given up for another one says nothing when it fails.
    func testAFileGivenUpForAnotherSaysNothing() async throws {
        let file = try put(Self.invoice, in: outside, as: "Slow.pdf")
        let own = try put(Self.threePages, in: documents, as: "Own.pdf")
        let library = self.library()
        library.refresh()
        await hold(file) { try? FileManager.default.removeItem(at: $0) }
        library.open(url: file)
        XCTAssertEqual(library.arriving, file)
        library.open(url: own)
        let ready = try await until { library.opened?.isReady == true }
        XCTAssertTrue(ready)
        try await Task.sleep(for: .seconds(Self.held + 1.5))
        XCTAssertNil(library.error, "an error about a file nobody waits for, over the one that is open")
        XCTAssertEqual(library.opened?.url, own)
        library.closeDocument()
    }
}
