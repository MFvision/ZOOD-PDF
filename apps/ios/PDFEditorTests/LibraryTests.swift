@testable import PDFEditor
import WarraqCore
import XCTest

/// The Library's index over corpus files, and the indexer that reads the
/// app's folders into it — with a fake recognizer standing in for OCR, so
/// the scan path is proven without Vision (whose Arabic on the simulator
/// is recorded by `testVisionLanguagesOnThisSimulator`).
final class LibraryTests: XCTestCase {
    private var folder: URL!

    override func setUp() async throws {
        folder = FileManager.default.temporaryDirectory.appending(path: "LibraryTests-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: folder)
    }

    private func fixture(_ name: String) throws -> Data {
        let url = try XCTUnwrap(Bundle(for: LibraryTests.self).url(forResource: name, withExtension: "pdf"), "\(name).pdf is in the test bundle")
        return try Data(contentsOf: url)
    }

    private func copyFixture(_ name: String, into destination: URL, as fileName: String? = nil) throws -> URL {
        let source = try XCTUnwrap(Bundle(for: LibraryTests.self).url(forResource: name, withExtension: "pdf"))
        let target = destination.appending(path: fileName ?? "\(name).pdf")
        try FileManager.default.copyItem(at: source, to: target)
        return target
    }

    // MARK: - The index

    func testIndexesCorpusFilesAndSearchesArabicWithoutTashkeel() async throws {
        let index = try await LibraryIndex.open(at: folder.appending(path: "library.wlx"))
        let invoice = try await index.add(key: "documents/invoice.pdf", name: "invoice", modified: 1, bytes: fixture("coretext-sfarabic-mixed-invoice"))
        XCTAssertTrue(invoice.added, "\(invoice)")
        XCTAssertEqual(invoice.guessedKind, .pdf)
        let tashkeel = try await index.add(key: "documents/albayan.pdf", name: "albayan", modified: 2, bytes: fixture("coretext-albayan-tashkeel"))
        XCTAssertTrue(tashkeel.added)
        let cairo = try await index.add(key: "documents/cairo.pdf", name: "cairo", modified: 3, bytes: fixture("chrome-cairo-mixed-invoice"))
        XCTAssertTrue(cairo.added)
        let documents = await index.documents
        XCTAssertEqual(documents, 3)

        // The invoice's word, written without its tashkeel and with a haa
        // for the taa marbuta: the index matches it all the same.
        let result = try await index.search("فاتوره")
        XCTAssertGreaterThan(result.total, 0)
        let names = Set(result.hits.map(\.name))
        XCTAssertTrue(names.contains("invoice"), "\(names)")
        let hit = try XCTUnwrap(result.hits.first { $0.name == "invoice" })
        XCTAssertEqual(hit.page, 1, "pages are counted from one")
        XCTAssertFalse(hit.spans.isEmpty, "the matched word is marked")
        let marked = String(hit.marked.characters)
        XCTAssertEqual(marked, hit.text)

        // A search of a word with tashkeel in the file, asked without any.
        let albayanText = try await Core.open(bytes: fixture("coretext-albayan-tashkeel")).extractText(page: 0)
        let word = try XCTUnwrap(albayanText.split(whereSeparator: { $0.isWhitespace }).map(String.init)
            .first { $0.unicodeScalars.contains { (0x064B...0x0652).contains($0.value) } && $0.count > 5 }, albayanText)
        let bare = word.unicodeScalars.filter { (0x0621...0x064A).contains($0.value) }.map { String($0) }.joined()
        let bareResult = try await index.search(bare)
        XCTAssertTrue(bareResult.hits.contains { $0.name == "albayan" }, "\(bare) not found: \(bareResult.hits.map(\.name))")

        // Filters: kinds and tags.
        let onlyScans = try await index.search("فاتوره", filters: SearchFilters(kinds: [.scan]))
        XCTAssertEqual(onlyScans.total, 0)
        _ = try await index.tag(key: "documents/invoice.pdf", add: ["فواتير"])
        let tagged = try await index.search("فاتوره", filters: SearchFilters(tags: ["فواتير"]))
        XCTAssertTrue(tagged.hits.allSatisfy { $0.key == "documents/invoice.pdf" })
        let stats = try await index.stats()
        XCTAssertEqual(stats.documents, 3)
        XCTAssertEqual(stats.tags["فواتير"], 1)

        // A rule tags by words, and applies to what is already there.
        let rules = try await index.rules(set: [TagRule(tag: "ضريبة", words: ["ضريبية"], all: nil, enabled: true, scope: "text", kinds: nil)], apply: true)
        XCTAssertEqual(rules.rules.count, 1)
        XCTAssertGreaterThan(rules.tagged, 0)
        let document = try await index.document(key: "documents/invoice.pdf")
        XCTAssertTrue(document?.tags.contains("ضريبة") == true, "\(String(describing: document))")
        let missing = try await index.document(key: "documents/nothing.pdf")
        XCTAssertNil(missing)

        // Saved, closed, reopened: everything is still there.
        try await index.save()
        await index.close()
        let again = try await LibraryIndex.open(at: folder.appending(path: "library.wlx"))
        let reopened = await again.documents
        XCTAssertEqual(reopened, 3)
        let found = try await again.search("فاتوره")
        XCTAssertEqual(found.total, result.total)
        let keptRules = try await again.rules()
        XCTAssertEqual(keptRules.rules.first?.tag, "ضريبة")
        try await again.forget(keys: ["documents/cairo.pdf"])
        let left = await again.documents
        XCTAssertEqual(left, 2)
        await again.close()
    }

    func testADamagedIndexFileIsSetAsideNotFatal() async throws {
        let url = folder.appending(path: "library.wlx")
        try Data("WRQLIB garbage".utf8).write(to: url)
        let index = try await LibraryIndex.open(at: url)
        let documents = await index.documents
        XCTAssertEqual(documents, 0)
        XCTAssertTrue(FileManager.default.fileExists(atPath: url.appendingPathExtension("damaged").path))
        await index.close()
    }

    // MARK: - The indexer

    /// A reader that answers fixed words for every picture, and counts how
    /// often it was asked.
    final class FakeRecognizer: PageTextReading, @unchecked Sendable {
        let words: [IndexedWord]
        private let lock = NSLock()
        private var count = 0
        var calls: Int { lock.withLock { count } }

        init(lines: [String]) {
            words = lines.enumerated().flatMap { line, text in
                text.split(separator: " ").map { IndexedWord(text: String($0), line: line) }
            }
        }

        func read(_ image: CGImage, languages: [String]) async throws -> [IndexedWord] {
            lock.withLock { count += 1 }
            XCTAssertGreaterThan(image.width, 100)
            return words
        }
    }

    @MainActor
    func testIndexerReadsDocumentsAndRecognizesScansThroughTheSeam() async throws {
        let documents = folder.appending(path: "Documents", directoryHint: .isDirectory)
        let thumbnails = folder.appending(path: "Thumbnails", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: documents, withIntermediateDirectories: true)
        _ = try copyFixture("coretext-sfarabic-mixed-invoice", into: documents)
        _ = try copyFixture("scan-arial-200dpi-bilevel", into: documents)
        try Data("not a pdf".utf8).write(to: documents.appending(path: "broken.pdf"))

        let fake = FakeRecognizer(lines: ["عقد إيجار سكني", "المستأجر أحمد"])
        PageOCR.reader = fake
        defer { PageOCR.reader = ScannerPageTextReader() }

        let index = try await LibraryIndex.open(at: folder.appending(path: "Index/library.wlx"))
        let indexer = LibraryIndexer(index: index, documentsFolder: documents, thumbnailsFolder: thumbnails)
        indexer.run(chosen: nil)
        XCTAssertTrue(indexer.isRunning)
        try await waitUntil { !indexer.isRunning }
        let summary = try XCTUnwrap(indexer.summary)
        XCTAssertEqual(summary.added, 2, "\(summary)")
        XCTAssertEqual(summary.skipped, 1, "the file that is not a PDF")
        XCTAssertEqual(summary.recognized, 1, "the scan's one page went through the seam")
        XCTAssertEqual(fake.calls, 1)
        XCTAssertEqual(indexer.catalog.count, 2)
        XCTAssertEqual(indexer.catalog["documents/scan-arial-200dpi-bilevel.pdf"]?.kind, .scan)
        XCTAssertEqual(indexer.catalog["documents/coretext-sfarabic-mixed-invoice.pdf"]?.kind, .pdf)
        XCTAssertNotNil(indexer.thumbnailURL(for: "documents/scan-arial-200dpi-bilevel.pdf"), "a thumbnail was drawn")
        XCTAssertNotNil(indexer.thumbnailURL(for: "documents/coretext-sfarabic-mixed-invoice.pdf"))

        // The recognized words are searchable, tashkeel or not, and lead to the scan.
        let hits = try await index.search("المستاجر")
        XCTAssertEqual(hits.hits.first?.key, "documents/scan-arial-200dpi-bilevel.pdf", "\(hits.hits)")
        XCTAssertEqual(hits.hits.first?.page, 1)
        let scansOnly = try await index.search("عقد", filters: SearchFilters(scannedOnly: true))
        XCTAssertEqual(scansOnly.total, 1)

        // A second run reads nothing again.
        indexer.run(chosen: nil)
        try await waitUntil { !indexer.isRunning }
        XCTAssertEqual(indexer.summary?.added, 0)
        XCTAssertEqual(indexer.summary?.unchanged, 2)
        XCTAssertEqual(fake.calls, 1)

        // A file taken away leaves the index on the next run.
        try FileManager.default.removeItem(at: documents.appending(path: "scan-arial-200dpi-bilevel.pdf"))
        indexer.run(chosen: nil)
        try await waitUntil { !indexer.isRunning }
        XCTAssertEqual(indexer.summary?.forgotten, 1)
        XCTAssertEqual(indexer.catalog.count, 1)
        let gone = try await index.search("المستاجر")
        XCTAssertEqual(gone.total, 0)
        XCTAssertTrue(FileManager.default.fileExists(atPath: folder.appending(path: "Index/library.wlx").path), "the index was saved")
        await index.close()
    }

    @MainActor
    func testStopEndsARunBetweenFiles() async throws {
        let documents = folder.appending(path: "Documents", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: documents, withIntermediateDirectories: true)
        for i in 0..<30 {
            _ = try copyFixture("chrome-cairo-mixed-invoice", into: documents, as: "file-\(i).pdf")
        }
        let index = try await LibraryIndex.open(at: folder.appending(path: "Index/library.wlx"))
        let indexer = LibraryIndexer(index: index, documentsFolder: documents, thumbnailsFolder: folder.appending(path: "Thumbnails"))
        indexer.run(chosen: nil)
        try await waitUntil { (indexer.progress?.done ?? 0) >= 1 }
        indexer.stop()
        try await waitUntil { !indexer.isRunning }
        let summary = try XCTUnwrap(indexer.summary)
        XCTAssertTrue(summary.stopped)
        XCTAssertLessThan(summary.added, 30, "stopped before the end")
        await index.close()
    }

    /// "Delete everything" pressed while files are still being read: the run
    /// has ended when it answers, and nothing of the files is written after it.
    @MainActor
    func testDeleteEverythingWhileFilesAreReadLeavesNoneOfTheirWords() async throws {
        let documents = folder.appending(path: "Documents", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: documents, withIntermediateDirectories: true)
        for i in 0..<12 {
            _ = try copyFixture("chrome-cairo-mixed-invoice", into: documents, as: "file-\(i).pdf")
        }
        let indexURL = folder.appending(path: "Index/library.wlx")
        let index = try await LibraryIndex.open(at: indexURL)
        let indexer = LibraryIndexer(index: index, documentsFolder: documents, thumbnailsFolder: folder.appending(path: "Thumbnails"))
        indexer.run(chosen: nil)
        // Asked for again meanwhile, as a file that arrives does.
        indexer.run(chosen: nil)
        try await waitUntil { (indexer.progress?.done ?? 0) >= 2 }
        await indexer.deleteEverything()

        XCTAssertFalse(indexer.isRunning, "no run goes on behind it")
        XCTAssertEqual(indexer.catalog.count, 0)
        let kept = await index.documents
        XCTAssertEqual(kept, 0, "the index holds none of them")
        XCTAssertFalse(FileManager.default.fileExists(atPath: folder.appending(path: "Index/library-keys.json").path), "nor their names")
        try await Task.sleep(for: .seconds(1))
        XCTAssertFalse(indexer.isRunning, "and none starts again")
        await index.close()
    }

    func testVisionLanguagesOnThisSimulator() {
        let languages = TextRecognizer.supportedLanguages()
        // Recorded in docs/STATUS.md: whether Arabic is among them here.
        print("VISION_LANGUAGES: \(languages)")
        XCTAssertFalse(languages.isEmpty)
    }

    func testTheLinesOfAPageComeBackFromItsWords() {
        let words = [
            IndexedWord(text: "ب", line: 1),
            IndexedWord(text: "أ", line: 0),
            IndexedWord(text: "ج", line: 1),
        ]
        XCTAssertEqual(PageOCR.lines(of: words), ["أ", "ب ج"])
    }

    @MainActor
    private func waitUntil(timeout: TimeInterval = 120, _ condition: @MainActor () -> Bool) async throws {
        let deadline = Date.now.addingTimeInterval(timeout)
        while !condition() {
            if Date.now > deadline {
                XCTFail("timed out waiting")
                throw CancellationError()
            }
            try await Task.sleep(for: .milliseconds(100))
        }
    }

    // MARK: - Home and adding to the Library

    /// Home is the only way to the tools in the Classic menu: its cards and
    /// tiles together are every tool, each once.
    func testHomeReachesEveryTool() {
        let shown = LibraryTool.homeCards + LibraryTool.homeTiles
        XCTAssertEqual(Set(shown), Set(LibraryTool.allCases))
        XCTAssertEqual(shown.count, LibraryTool.allCases.count, "no tool twice")
        XCTAssertTrue(LibraryTool.homeCards.contains(.cloud), "Cloud drives is a card on Home")
    }

    /// A file from outside (Files, a cloud drive's copy) is added as a copy
    /// in My documents; the original stays where it was.
    @MainActor
    func testAddingAFileFromOutsideKeepsACopyInMyDocuments() async throws {
        let documents = folder.appending(path: "Documents", directoryHint: .isDirectory)
        let outside = folder.appending(path: "Cloud", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: documents, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: outside, withIntermediateDirectories: true)
        let file = try copyFixture("coretext-sfarabic-mixed-invoice", into: outside, as: "فاتورة.pdf")
        let library = LibraryModel(documentsFolder: documents, indexURL: folder.appending(path: "index/library.wlx"))
        library.refresh()
        XCTAssertFalse(library.isInLibrary(file))

        let first = await library.addToLibrary(url: file)
        let added = try XCTUnwrap(first)
        XCTAssertEqual(added.deletingLastPathComponent().standardizedFileURL, documents.standardizedFileURL)
        XCTAssertEqual(added.lastPathComponent, "فاتورة.pdf")
        XCTAssertEqual(try Data(contentsOf: added), try Data(contentsOf: file))
        XCTAssertTrue(FileManager.default.fileExists(atPath: file.path), "the original is left where it was")
        XCTAssertTrue(library.isInLibrary(added))
        XCTAssertTrue(library.isInLibrary(file), "a copy with the same name and size counts as added")
        XCTAssertEqual(library.documents.count, 1)
        XCTAssertNotNil(library.notice)

        // Added again (another file of that name): a second copy, not an overwrite.
        let second = await library.addToLibrary(url: file)
        let again = try XCTUnwrap(second)
        XCTAssertEqual(again.lastPathComponent, "فاتورة 2.pdf")
    }

    // MARK: - My documents: folders, names, Recently deleted

    func testFoldersRenamesCopiesAndMoves() throws {
        let root = folder.appending(path: "Docs", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let file = try copyFixture("coretext-sfarabic-mixed-invoice", into: root, as: "فاتورة.pdf")
        try FileManager.default.createDirectory(at: root.appending(path: "Inbox"), withIntermediateDirectories: true)

        let contracts = try LibraryFiles.createFolder(named: " العقود/2025 ", in: root)
        XCTAssertEqual(contracts.lastPathComponent, "العقود-2025", "no slash in a name, trimmed")
        XCTAssertEqual(try LibraryFiles.createFolder(named: "العقود-2025", in: root).lastPathComponent, "العقود-2025 2")
        XCTAssertThrowsError(try LibraryFiles.createFolder(named: "  ", in: root))
        XCTAssertEqual(try LibraryFiles.createFolder(named: "..hidden", in: root).lastPathComponent, "hidden", "never a hidden name")

        let top = LibraryFiles.contents(of: root, root: root)
        XCTAssertEqual(Set(top.folders.map(\.name)), ["العقود-2025", "العقود-2025 2", "hidden"], "iOS's Inbox is not shown")
        XCTAssertEqual(top.files.map(\.name), ["فاتورة"])

        // Rename keeps the kind, refuses a taken name, takes the same name typed with its extension.
        let renamed = try LibraryFiles.rename(file, to: "فاتورة أكتوبر.pdf")
        XCTAssertEqual(renamed.lastPathComponent, "فاتورة أكتوبر.pdf")
        let copy = try LibraryFiles.duplicate(renamed)
        XCTAssertEqual(copy.lastPathComponent, "فاتورة أكتوبر 2.pdf")
        XCTAssertThrowsError(try LibraryFiles.rename(copy, to: "فاتورة أكتوبر")) { error in
            XCTAssertEqual(error as? LibraryFileError, .nameTaken)
        }

        // Moving into a folder; the key is the path inside My documents.
        let moved = try LibraryFiles.move([copy], into: contracts)
        XCTAssertEqual(moved.first?.deletingLastPathComponent().standardizedFileURL, contracts.standardizedFileURL)
        let inside = LibraryFiles.contents(of: contracts, root: root).files
        XCTAssertEqual(inside.first?.key, "documents/العقود-2025/فاتورة أكتوبر 2.pdf")
        XCTAssertEqual(LibraryFiles.contents(of: root, root: root).folders.first { $0.name == "العقود-2025" }?.count, 1)
        XCTAssertEqual(LibraryFiles.allDocuments(in: root, root: root).count, 2, "every PDF, its folders' too")

        // A folder never goes inside itself.
        XCTAssertThrowsError(try LibraryFiles.move([contracts], into: contracts)) { error in
            XCTAssertEqual(error as? LibraryFileError, .intoItself)
        }
        // The index lists the folder's files by the same key.
        let listed = LibraryListing.files(documentsFolder: root, chosen: nil).map(\.key)
        XCTAssertTrue(listed.contains("documents/العقود-2025/فاتورة أكتوبر 2.pdf"))
    }

    func testRecentlyDeletedKeepsAndPutsBack() throws {
        let root = folder.appending(path: "Docs", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let sub = try LibraryFiles.createFolder(named: "Contracts", in: root)
        let file = try copyFixture("coretext-sfarabic-mixed-invoice", into: sub, as: "Lease.pdf")
        let bytes = try Data(contentsOf: file)

        let item = try LibraryFiles.trash(file, root: root, now: Date(timeIntervalSince1970: 1_000_000))
        XCTAssertFalse(FileManager.default.fileExists(atPath: file.path))
        XCTAssertEqual(LibraryFiles.trashed(root: root).map(\.originalPath), ["Contracts/Lease.pdf"])
        XCTAssertTrue(LibraryFiles.allDocuments(in: root, root: root).isEmpty, "the bin is hidden from the Library")
        XCTAssertTrue(LibraryListing.files(documentsFolder: root, chosen: nil).isEmpty, "and from the index")

        // Its folder went too: it is made again on the way back.
        try FileManager.default.removeItem(at: sub)
        let back = try LibraryFiles.restore(item, root: root)
        XCTAssertEqual(LibraryFiles.relativePath(of: back, in: root), "Contracts/Lease.pdf")
        XCTAssertEqual(try Data(contentsOf: back), bytes)
        XCTAssertTrue(LibraryFiles.trashed(root: root).isEmpty)

        // Older than 30 days: deleted for good.
        let old = try LibraryFiles.trash(back, root: root, now: Date(timeIntervalSince1970: 1_000_000))
        let recent = try LibraryFiles.trash(try copyFixture("coretext-sfarabic-mixed-invoice", into: root, as: "New.pdf"), root: root)
        LibraryFiles.purge(root: root)
        XCTAssertEqual(LibraryFiles.trashed(root: root).map(\.id), [recent.id])
        XCTAssertFalse(FileManager.default.fileExists(atPath: LibraryFiles.storedURL(of: old, root: root).path))
    }

    /// A key can arrive from another app's link: it never reaches a file
    /// outside its folder.
    func testAKeyCannotClimbOutOfItsFolder() throws {
        let root = folder.appending(path: "Inside", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        _ = try copyFixture("coretext-sfarabic-mixed-invoice", into: root, as: "Mine.pdf")
        _ = try copyFixture("coretext-sfarabic-mixed-invoice", into: folder, as: "Outside.pdf")
        XCTAssertNotNil(LibraryListing.url(for: "documents/Mine.pdf", documentsFolder: root, chosen: nil))
        XCTAssertNil(LibraryListing.url(for: "documents/../Outside.pdf", documentsFolder: root, chosen: nil))
        XCTAssertNil(LibraryListing.url(for: "documents/sub/../../Outside.pdf", documentsFolder: root, chosen: nil))
    }

    /// The app's own files open at once; anything else is fetched away from
    /// the main thread first.
    @MainActor
    func testOnlyTheAppsOwnFilesOpenAtOnce() throws {
        XCTAssertTrue(LibraryModel.isOwn(FileManager.default.temporaryDirectory.appending(path: "a.pdf")))
        XCTAssertTrue(LibraryModel.isOwn(URL(filePath: NSHomeDirectory()).appending(path: "Documents/a.pdf")))
        XCTAssertFalse(LibraryModel.isOwn(URL(filePath: "/private/var/mobile/Library/Mobile Documents/com~apple~CloudDocs/a.pdf")))
    }

    /// Two Library windows on an iPad: one coming to the front neither drops
    /// nor "recovers" the copy the other keeps while it is out of sight.
    @MainActor
    func testOneWindowLeavesAnotherWindowsCopyAlone() async throws {
        let documents = folder.appending(path: "TwoWindows", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: documents, withIntermediateDirectories: true)
        let file = try copyFixture("coretext-sfarabic-mixed-invoice", into: documents, as: "Lease.pdf")
        let index = folder.appending(path: "index3/library.wlx")
        let first = LibraryModel(documentsFolder: documents, indexURL: index)
        let second = LibraryModel(documentsFolder: documents, indexURL: index)
        let model = try DocumentModel(url: file)
        await model.load()
        first.opened = model
        struct Turn: Encodable {
            let pages: [Int]
            let quarterTurns: Int
        }
        _ = try await model.apply("pages.rotate", args: Turn(pages: [0], quarterTurns: 1), undoManager: nil)
        XCTAssertTrue(model.isEdited)

        // The first window leaves the screen; the second comes to the front.
        first.keepUnsavedCopies()
        second.takeUnsavedCopies()
        XCTAssertEqual(pdfs(under: first.unsavedFolder), ["0-Lease.pdf"], "the other window's copy is still there")
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: documents.path).filter { $0.hasSuffix(".pdf") }, ["Lease.pdf"],
                       "and it was not taken for a run that ended")
        XCTAssertNil(second.notice)

        // Its own window comes back: the copy stays, since the app can end in
        // front too, and goes once the changes are in the file.
        first.takeUnsavedCopies()
        XCTAssertEqual(pdfs(under: first.unsavedFolder), ["0-Lease.pdf"])
        XCTAssertTrue(model.isEdited)
        try await model.save()
        try await waitForNoCopies(in: first.unsavedFolder)
    }

    /// The copies go a moment after they are no longer needed.
    @MainActor
    private func waitForNoCopies(in folder: URL) async throws {
        for _ in 0..<100 where !pdfs(under: folder).isEmpty { try await Task.sleep(for: .milliseconds(50)) }
        XCTAssertEqual(pdfs(under: folder), [])
    }

    /// Every PDF under a folder, by name.
    private func pdfs(under folder: URL) -> [String] {
        guard let walker = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: nil) else { return [] }
        var names: [String] = []
        for case let file as URL in walker where file.pathExtension == "pdf" {
            names.append(file.lastPathComponent)
        }
        return names.sorted()
    }

    /// Copies left by a run that was closed come back as "(recovered)".
    @MainActor
    func testRecoveredCopiesGoToMyDocuments() throws {
        let documents = folder.appending(path: "RecDocs", directoryHint: .isDirectory)
        let left = folder.appending(path: "Left/abc", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: documents, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: left, withIntermediateDirectories: true)
        _ = try copyFixture("coretext-sfarabic-mixed-invoice", into: left, as: "Lease.pdf")
        XCTAssertEqual(LibraryModel.recover(from: left.deletingLastPathComponent(), into: documents), 1)
        XCTAssertTrue(FileManager.default.fileExists(atPath: documents.appending(path: "Lease (recovered).pdf").path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: left.path))
    }

    /// An iPad window closed with changes not saved: the copy it kept while
    /// out of sight goes to My documents as the window goes.
    func testAWindowsUnsavedChangesAreKeptWhenItGoes() throws {
        let documents = folder.appending(path: "WindowDocs", directoryHint: .isDirectory)
        let unsaved = folder.appending(path: "WindowUnsaved", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: documents, withIntermediateDirectories: true)
        var window: WindowRecovery? = WindowRecovery(in: unsaved, documents: documents)
        let copies = try XCTUnwrap(window).folder
        try FileManager.default.createDirectory(at: copies, withIntermediateDirectories: true)
        try Data("%PDF-1.4 changed".utf8).write(to: copies.appending(path: LibraryModel.copyName(0, "Report")))
        XCTAssertFalse(FileManager.default.fileExists(atPath: documents.appending(path: "Report (recovered).pdf").path), "not while the window lives")
        let kept = documents.appending(path: "Report (recovered).pdf")
        let told = expectation(forNotification: LibraryModel.keptFromAWindow, object: nil) { note in
            (note.object as? [URL])?.map(\.lastPathComponent) == [kept.lastPathComponent]
        }
        window = nil
        wait(for: [told], timeout: 5)
        XCTAssertEqual(try Data(contentsOf: kept), Data("%PDF-1.4 changed".utf8))
    }

    /// A picture opened in a window of its own is shown as a page, as it is
    /// when it is opened in the Library. The window said "Cannot open this file".
    @MainActor
    func testAPictureOpensInAWindowOfItsOwn() async throws {
        let picture = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "id-front", withExtension: "jpg"))
        let reference = DocumentReference(url: picture)
        let model = try await DocumentWindow.document(at: XCTUnwrap(reference.resolveURL())).model
        await model.load()
        XCTAssertEqual(model.state, .ready)
        XCTAssertEqual(model.pageCount, 1)
        XCTAssertEqual(model.name, "id-front")
        model.close()

        let pdf = try copyFixture("coretext-sfarabic-mixed-invoice", into: folder, as: "Window.pdf")
        let (paper, note) = try await DocumentWindow.document(at: pdf)
        await paper.load()
        XCTAssertEqual(paper.state, .ready)
        XCTAssertEqual(paper.url, pdf, "a PDF is the file itself, so Save goes back to it")
        XCTAssertNil(note)
        paper.close()
    }

    /// A window whose changes were saved leaves no copy to turn up later as a
    /// file nobody asked for.
    @MainActor
    func testAWindowWhoseChangesWereSavedLeavesNoCopy() async throws {
        let documents = folder.appending(path: "WindowDocs2", directoryHint: .isDirectory)
        let unsaved = folder.appending(path: "WindowUnsaved2", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: documents, withIntermediateDirectories: true)
        let model = try await PartB.loadedModel("coretext-sfarabic-mixed-invoice", in: folder)
        var window: WindowRecovery? = WindowRecovery(in: unsaved, documents: documents)
        let copies = UnsavedCopies(folder: try XCTUnwrap(window).folder) { [model] }
        model.onChange = { copies.update() }
        struct Rotate: Encodable { let pages: [Int]; let quarterTurns: Int }
        try await model.apply("pages.rotate", args: Rotate(pages: [0], quarterTurns: 1))
        copies.writeNow()
        XCTAssertEqual(pdfs(under: unsaved).count, 1)
        try await model.save()
        try await waitForNoCopies(in: unsaved)
        window = nil
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: documents.path), [])
        model.onChange = nil
        model.close()
    }

    func testRecentlyDeletedSurvivesALostList() throws {
        let root = folder.appending(path: "Lost", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let first = try copyFixture("coretext-sfarabic-mixed-invoice", into: root, as: "One.pdf")
        let bytes = try Data(contentsOf: first)
        _ = try LibraryFiles.trash(first, root: root)
        // The list is damaged: what is in the bin is still shown, and a
        // later delete does not strand it.
        let list = LibraryFiles.trashFolder(root: root).appending(path: LibraryFiles.manifestName)
        try Data("not json".utf8).write(to: list)
        XCTAssertEqual(LibraryFiles.trashed(root: root).map(\.name), ["One.pdf"])
        _ = try LibraryFiles.trash(try copyFixture("coretext-sfarabic-mixed-invoice", into: root, as: "Two.pdf"), root: root)
        let items = LibraryFiles.trashed(root: root)
        XCTAssertEqual(Set(items.map(\.name)), ["One.pdf", "Two.pdf"])
        let one = try XCTUnwrap(items.first { $0.name == "One.pdf" })
        let back = try LibraryFiles.restore(one, root: root)
        XCTAssertEqual(LibraryFiles.relativePath(of: back, in: root), "One.pdf")
        XCTAssertEqual(try Data(contentsOf: back), bytes)
    }

    @MainActor
    func testStarsFollowAFoldersFiles() throws {
        let documents = folder.appending(path: "StarDocs", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: documents, withIntermediateDirectories: true)
        let library = LibraryModel(documentsFolder: documents, indexURL: folder.appending(path: "index2/library.wlx"))
        let sub = try XCTUnwrap(library.createFolder(named: "Contracts", in: documents))
        let file = try copyFixture("coretext-sfarabic-mixed-invoice", into: sub, as: "Lease.pdf")
        library.refresh()
        library.toggleStar(file)
        let renamed = try XCTUnwrap(library.rename(sub, to: "Contracts 2026"))
        let moved = renamed.appending(path: "Lease.pdf")
        XCTAssertTrue(library.isStarred(moved), "the star follows a file when its folder is renamed")
        XCTAssertFalse(library.isStarred(file))
        library.toggleStar(moved)
    }

    @MainActor
    func testDeleteFromTheLibraryCanBeUndone() throws {
        let documents = folder.appending(path: "Documents", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: documents, withIntermediateDirectories: true)
        _ = try copyFixture("coretext-sfarabic-mixed-invoice", into: documents, as: "Invoice.pdf")
        let library = LibraryModel(documentsFolder: documents, indexURL: folder.appending(path: "index/library.wlx"))
        library.refresh()
        let local = try XCTUnwrap(library.documents.first)
        library.toggleStar(local.url)

        let renamed = try XCTUnwrap(library.rename(local.url, to: "Invoice October"))
        XCTAssertTrue(library.isStarred(renamed), "the star follows the file")
        XCTAssertEqual(library.documents.map(\.name), ["Invoice October"])

        library.trash([renamed])
        XCTAssertTrue(library.documents.isEmpty)
        XCTAssertEqual(library.lastDeleted.count, 1)
        XCTAssertNotNil(library.notice)
        library.undoDelete()
        XCTAssertEqual(library.documents.map(\.name), ["Invoice October"])
        XCTAssertTrue(library.trashedItems.isEmpty)
    }

    /// A document left with changes not saved is kept until the person has
    /// answered, and saving then writes its file; the changes used to go
    /// with the document (launch review, 2026-11-15).
    @MainActor
    func testADocumentLeftUnsavedIsAskedAboutAndSaved() async throws {
        let documents = folder.appending(path: "Documents", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: documents, withIntermediateDirectories: true)
        let file = try copyFixture("coretext-sfarabic-mixed-invoice", into: documents, as: "a.pdf")
        let before = try Data(contentsOf: file)
        let library = LibraryModel(documentsFolder: documents, indexURL: folder.appending(path: "index/library.wlx"))
        let model = try DocumentModel(url: file)
        await model.load()
        library.opened = model
        struct Rotate: Encodable { let pages: [Int]; let quarterTurns: Int }
        try await model.apply("pages.rotate", args: Rotate(pages: [0], quarterTurns: 1))
        XCTAssertTrue(model.isEdited)

        // The app goes to the background: a copy waits, the file is untouched.
        library.keepUnsavedCopies()
        XCTAssertEqual(pdfs(under: library.unsavedFolder), ["0-a.pdf"])
        XCTAssertEqual(try Data(contentsOf: file), before)
        // Back in front, still not saved: the copy stays.
        library.takeUnsavedCopies()
        XCTAssertEqual(pdfs(under: library.unsavedFolder), ["0-a.pdf"])

        // Left by the back button: asked about, then saved.
        library.opened = nil
        XCTAssertEqual(library.leftUnsaved.count, 1)
        let left = try XCTUnwrap(library.leftUnsaved.first)
        await library.saveLeft(left)
        XCTAssertNotEqual(try Data(contentsOf: file), before)

        // A document with nothing unsaved is simply let go of.
        let again = try DocumentModel(url: file)
        library.opened = again
        library.opened = nil
        XCTAssertEqual(library.leftUnsaved.count, 1, "only the one still waiting for its answer")
        library.resolveUnsaved(save: false)
        XCTAssertTrue(library.leftUnsaved.isEmpty)
        try await waitForNoCopies(in: library.unsavedFolder)
    }

    /// Work a run left behind when it was ended in the background comes
    /// back as a copy in My documents.
    @MainActor
    func testUnsavedWorkOfARunThatEndedComesBackAsACopy() throws {
        let documents = folder.appending(path: "Documents", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: documents, withIntermediateDirectories: true)
        let library = LibraryModel(documentsFolder: documents, indexURL: folder.appending(path: "index/library.wlx"))
        try FileManager.default.createDirectory(at: library.unsavedFolder, withIntermediateDirectories: true)
        let bytes = try fixture("coretext-sfarabic-mixed-invoice")
        try bytes.write(to: library.unsavedFolder.appending(path: "0-عقد-2.pdf"))

        library.takeUnsavedCopies()
        let recovered = documents.appending(path: "عقد-2 (recovered).pdf")
        XCTAssertEqual(try Data(contentsOf: recovered), bytes)
        XCTAssertFalse(FileManager.default.fileExists(atPath: library.unsavedFolder.path))
        XCTAssertEqual(library.keptCopies.map(\.lastPathComponent), ["عقد-2 (recovered).pdf"], "the person is told until the line is put away")
        // The next look finds nothing new, and takes nothing back.
        library.takeUnsavedCopies()
        XCTAssertEqual(library.keptCopies.count, 1)
    }

    func testTheKeptCopysNameIsArabicInTheArabicApp() throws {
        let arabic = try XCTUnwrap(Bundle(path: XCTUnwrap(Bundle.main.path(forResource: "ar", ofType: "lproj"))))
        XCTAssertEqual(arabic.localizedString(forKey: "recovered", value: nil, table: nil), "مسترجع")
    }
}
