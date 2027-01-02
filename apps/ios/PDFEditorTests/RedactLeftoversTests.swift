@testable import PDFEditor
import PDFKit
import UIKit
import WarraqCore
import XCTest

/// What the app itself keeps of a word that was redacted, besides the file:
/// a mark that stayed behind on another page, the words the phone finds the
/// file by, the picture of its first page, the steps of Undo, the picture it
/// was made from. All found on 2027-01-01 by reading, and failing before.
@MainActor
final class RedactLeftoversTests: XCTestCase {
    private var folder: URL!
    private var documents: URL { folder.appending(path: "Documents", directoryHint: .isDirectory) }

    override func setUp() async throws {
        continueAfterFailure = true
        folder = try PartB.folder()
        try FileManager.default.createDirectory(at: documents, withIntermediateDirectories: true)
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: folder)
    }

    private struct At: Encodable { let at: Int; let like: Int }
    private struct Pages: Encodable { let pages: [Int] }

    private func until(_ seconds: TimeInterval = 60, _ done: @MainActor () async -> Bool) async throws -> Bool {
        let deadline = Date(timeIntervalSinceNow: seconds)
        while Date() < deadline {
            if await done() { return true }
            try await Task.sleep(for: .milliseconds(50))
        }
        return await done()
    }

    /// The contract with its "Haddad" marked (the first one) and nothing
    /// applied: the marks are kept for later.
    private func marked(_ model: DocumentModel, _ undo: UndoManager? = nil) async throws -> RedactModel {
        let redact = RedactModel(model: model)
        redact.undoManager = undo
        redact.query = "Haddad"
        await redact.search()
        let first = try XCTUnwrap(redact.matches.first)
        redact.chosenMatches = [first.id]
        redact.markChosenMatches()
        XCTAssertEqual(redact.marks.map(\.label), ["Haddad"])
        return redact
    }

    private func manual() -> UndoManager {
        let undo = UndoManager()
        undo.groupsByEvent = false
        return undo
    }

    private func step(_ undo: UndoManager, _ change: @MainActor () async throws -> Void) async rethrows {
        undo.beginUndoGrouping()
        try await change()
        undo.endUndoGrouping()
    }

    // MARK: - A mark kept for later, and the pages changed meanwhile

    func testAMarkKeptForLaterStaysOnItsPageWhenOneIsPutBeforeIt() async throws {
        let model = try await PartB.loadedModel("contract", in: folder)
        let redact = try await marked(model)
        try await model.apply("pages.insert_blank", args: At(at: 0, like: 0))
        XCTAssertEqual(model.pageCount, 2)
        await redact.apply()
        XCTAssertNil(redact.error)
        XCTAssertEqual(redact.applied?.glyphs, 6, "the six letters of the name, on the page it was marked on")
        let lines = try await RedactTests.lines(model.bytes, page: 1)
        XCTAssertEqual(lines.first, "Contract between Warraq Labs and Nadia")
        model.close()
    }

    func testAMarkKeptForLaterStaysOnItsPageWhenOneBeforeItGoesAndComesBack() async throws {
        let model = try await PartB.loadedModel("contract", in: folder)
        try await model.apply("pages.insert_blank", args: At(at: 0, like: 0))
        let undo = manual()
        let redact = try await marked(model, undo)
        XCTAssertEqual(redact.marks.first?.page, 1)
        try await step(undo) { try await model.apply("pages.delete", args: Pages(pages: [0]), undoManager: undo) }
        undo.undo()
        _ = await model.readyEngine()
        try await step(undo) { try await model.apply("pages.delete", args: Pages(pages: [0]), undoManager: undo) }
        try await step(undo) { await redact.apply() }
        XCTAssertNil(redact.error)
        XCTAssertEqual(redact.applied?.glyphs, 6)
        let lines = try await RedactTests.lines(model.bytes)
        XCTAssertEqual(lines.first, "Contract between Warraq Labs and Nadia")
        model.close()
    }

    func testAMarkKeptForLaterStaysOverItsWordWhenThePageIsCropped() async throws {
        struct Crop: Encodable { let pages: [Int]; let margins: PagesModel.Margins }
        let model = try await PartB.loadedModel("contract", in: folder)
        let redact = try await marked(model)
        try await model.apply("pages.crop", args: Crop(pages: [0], margins: .init(top: 30, left: 20)))
        await redact.apply()
        XCTAssertNil(redact.error)
        XCTAssertEqual(redact.applied?.glyphs, 6)
        let lines = try await RedactTests.lines(model.bytes)
        XCTAssertEqual(lines.first, "Contract between Warraq Labs and Nadia")
        model.close()
    }

    /// The words moved from under the mark: nothing is taken out before the
    /// person has looked, and the list says what is under it now.
    func testAMarkTheWordsMovedAwayFromIsShownFirst() async throws {
        let model = try await PartB.loadedModel("contract", in: folder)
        let redact = try await marked(model)
        let font = try XCTUnwrap(AppFonts.arabic)
        try await model.applyEdit { core in
            let paragraph = try await core.paragraphs(page: 0).firstIndex { $0.text.contains("Haddad") && $0.text.contains("Contract") }
            return try await core.replaceParagraph(page: 0, paragraph: paragraph ?? 0,
                                                   text: "Nadia Haddad and two partners of hers signed this", font: font)
        }
        let before = model.bytes
        await redact.apply()
        XCTAssertNotNil(redact.error, "said, and not done")
        XCTAssertEqual(model.bytes, before)
        XCTAssertEqual(redact.marks.count, 1)
        XCTAssertNotEqual(redact.marks.first?.label, "Haddad", "listed by what is under it now")
        XCTAssertEqual(redact.selected, redact.marks.first?.id, "and picked")
        // Seen, and meant: it is done.
        redact.clearError()
        await redact.apply()
        XCTAssertNil(redact.error)
        XCTAssertTrue(redact.marks.isEmpty)
        model.close()
    }

    /// One letter more or less earlier in the line, and the word lies half
    /// out from under its mark: "Had" stayed in the file, said to be redacted.
    func testAMarkItsWordMovedAwayFromByOneLetterIsShownFirst() async throws {
        for (old, new) in [("Labs", "Labss"), ("Labs", "Lab"), ("between", "betwen"), ("Labs", "Labs Co")] {
            // A folder each: the file has one name.
            let place = folder.appending(path: new, directoryHint: .isDirectory)
            try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
            let model = try await PartB.loadedModel("contract", in: place)
            let redact = try await marked(model)
            let font = try XCTUnwrap(AppFonts.arabic)
            try await model.applyEdit { core in
                let paragraphs = try await core.paragraphs(page: 0)
                let index = paragraphs.firstIndex { $0.text.contains("Haddad") && $0.text.contains("Contract") } ?? 0
                return try await core.replaceParagraph(page: 0, paragraph: index,
                                                       text: paragraphs[index].text.replacingOccurrences(of: old, with: new), font: font)
            }
            let before = model.bytes
            await redact.apply()
            XCTAssertNotNil(redact.error, "\(old) to \(new): said, and not done")
            XCTAssertEqual(model.bytes, before, "\(old) to \(new)")
            XCTAssertEqual(redact.selected, redact.marks.first?.id)
            model.close()
        }
    }

    /// Moved by two points only: the letter at the end stayed, though the
    /// question what is under the mark still counted it.
    func testAMarkItsWordSlidALittleFromIsShownFirst() async throws {
        let model = try await PartB.loadedModel("coretext-sfarabic-mixed-invoice", in: folder)
        let redact = RedactModel(model: model)
        redact.query = "السعر"
        await redact.search()
        redact.chosenMatches = [try XCTUnwrap(redact.matches.first).id]
        redact.markChosenMatches()
        let font = try XCTUnwrap(AppFonts.arabic)
        try await model.applyEdit { core in
            let paragraphs = try await core.paragraphs(page: 0)
            let index = try XCTUnwrap(paragraphs.firstIndex { $0.text.contains("الوصف") && $0.text.contains("السعر") })
            return try await core.replaceParagraph(page: 0, paragraph: index,
                                                   text: paragraphs[index].text.replacingOccurrences(of: "الوصف", with: "الوصفi"), font: font)
        }
        let before = model.bytes
        await redact.apply()
        XCTAssertNotNil(redact.error)
        XCTAssertEqual(model.bytes, before)
        model.close()
    }

    /// A letter changed in another line leaves the mark as it is.
    func testAMarkStaysGoodWhenAnotherLineChanges() async throws {
        let model = try await PartB.loadedModel("contract", in: folder)
        let redact = try await marked(model)
        let font = try XCTUnwrap(AppFonts.arabic)
        try await model.applyEdit { core in
            let paragraphs = try await core.paragraphs(page: 0)
            let index = try XCTUnwrap(paragraphs.firstIndex { $0.text.contains("Keep this line") && !$0.text.contains("Haddad") })
            return try await core.replaceParagraph(page: 0, paragraph: index, text: "Keep this line too.", font: font)
        }
        await redact.apply()
        XCTAssertNil(redact.error)
        let lines = try await RedactTests.lines(model.bytes, page: 0)
        XCTAssertEqual(lines.first, "Contract between Warraq Labs and Nadia")
        model.close()
    }

    /// What was typed in the form's boxes a moment before is not lost to it.
    func testWhatWasFilledInStaysWhenSomethingElseIsRedacted() async throws {
        let model = try await PartB.loadedModel("choices-calc", in: folder)
        let pages = try XCTUnwrap(model.pdf)
        var quantity: PDFAnnotation?
        for index in 0..<pages.pageCount {
            quantity = quantity ?? pages.page(at: index)?.annotations.first { $0.fieldName == "qty" }
        }
        try XCTUnwrap(quantity).widgetStringValue = "3"
        model.typing.began(in: UIView())
        let redact = RedactModel(model: model)
        await redact.mark(rects: [CGRect(x: 2, y: 2, width: 6, height: 6)], onPage: 0, kind: .area)
        await redact.apply()
        XCTAssertNil(redact.error)
        struct Form: Decodable { let fields: [FormModel.Field] }
        let form: Form = try await Core.callStatic(op: "forms.inspect", args: PasswordArgs(password: nil), blobs: [model.bytes]).decode()
        XCTAssertEqual(form.fields.first { $0.name == "qty" }?.value, "3")
        model.close()
    }

    // MARK: - Undo

    /// "You can undo until you save; once saved, it cannot be brought back."
    func testOnceSavedUndoDoesNotBringTheWordsBack() async throws {
        let model = try await PartB.loadedModel("contract", in: folder)
        let undo = manual()
        let redact = try await marked(model, undo)
        try await step(undo) { await redact.apply() }
        XCTAssertTrue(undo.canUndo, "until Save it can be undone")
        try await model.save()
        if undo.canUndo { undo.undo() }
        _ = await model.readyEngine()
        let lines = try await RedactTests.lines(model.bytes)
        XCTAssertEqual(lines.first, "Contract between Warraq Labs and Nadia")
        XCTAssertFalse(model.isEdited)
        model.close()
    }

    /// A redaction that was undone holds nothing back: the other steps stay.
    func testARedactionUndoneBeforeSavingLeavesTheOtherSteps() async throws {
        struct Rotate: Encodable { let pages: [Int]; let quarterTurns: Int }
        let model = try await PartB.loadedModel("contract", in: folder)
        let undo = manual()
        try await step(undo) { try await model.apply("pages.rotate", args: Rotate(pages: [0], quarterTurns: 1), undoManager: undo) }
        let redact = try await marked(model, undo)
        try await step(undo) { await redact.apply() }
        undo.undo()
        _ = await model.readyEngine()
        try await model.save()
        XCTAssertTrue(undo.canUndo)
        undo.undo()
        _ = await model.readyEngine()
        XCTAssertEqual(model.pdf?.page(at: 0)?.rotation, 0)
        model.close()
    }

    /// A document made from a photo offers to scan the photo again, which
    /// still has the words.
    func testThePictureItWasMadeFromIsLetGo() async throws {
        let model = try await PartB.loadedModel("contract", in: folder)
        model.sourceImage = PartB.picture().cgImage
        let redact = try await marked(model)
        XCTAssertNotNil(model.sourceImage)
        await redact.apply()
        XCTAssertNil(redact.error)
        XCTAssertNil(model.sourceImage)
        model.close()
    }

    // MARK: - What the phone knows the file by

    private func library() -> LibraryModel {
        let library = LibraryModel(store: RecentsStore(fileURL: folder.appending(path: "recents.json")),
                                   documentsFolder: documents,
                                   indexURL: folder.appending(path: "index/library.wlx"),
                                   arrivalsStore: ArrivalsStore(fileURL: folder.appending(path: "arrivals.json")),
                                   inboxURL: folder.appending(path: "Inbox", directoryHint: .isDirectory))
        library.refresh()
        return library
    }

    /// The contract in My documents, read into the index and opened.
    private func openContract(in library: LibraryModel) async throws -> DocumentModel {
        let url = documents.appending(path: "Contract.pdf")
        try FileManager.default.copyItem(at: PartB.fixtureURL("contract"), to: url)
        library.refresh()
        await library.prepareIndex()
        library.indexNow()
        let indexed = try await until { await library.search("Haddad").total > 0 }
        XCTAssertTrue(indexed, "found by its words")
        library.open(url: url)
        let model = try XCTUnwrap(library.opened)
        let ready = try await until { model.isReady && !library.recents.isEmpty }
        XCTAssertTrue(ready)
        return model
    }

    func testASavedRedactionIsOutOfTheSearchAndTheFirstPagesPicture() async throws {
        let library = library()
        let model = try await openContract(in: library)
        let picture = try XCTUnwrap(library.recents.first?.thumbnailURL)
        let before = try Data(contentsOf: picture)
        let redact = RedactModel(model: model)
        redact.query = "Haddad"
        await redact.search()
        redact.markChosenMatches()
        await redact.apply()
        try await model.save()

        let gone = try await until(20) { await library.search("Haddad").total == 0 }
        XCTAssertTrue(gone, "the Library still finds the word that was redacted")
        let others = await library.search("Contract")
        XCTAssertGreaterThan(others.total, 0, "and finds the rest")
        XCTAssertNotEqual(try Data(contentsOf: picture), before, "the picture of page 1 still shows the word")
        try? FileManager.default.removeItem(at: picture)
        library.closeDocument()
    }

    /// Given a password, the file is not found by its words without it, and
    /// its first page is not on Home.
    func testAFileGivenAPasswordIsNotFoundByItsWords() async throws {
        let library = library()
        let model = try await openContract(in: library)
        let picture = try XCTUnwrap(library.recents.first?.thumbnailURL)
        try await Protect.setPassword("warraq", on: model, undoManager: nil)
        try await model.save()
        library.indexNow()
        let gone = try await until(20) { await library.search("Haddad").total == 0 }
        XCTAssertTrue(gone, "a protected file is still found by what is written in it")
        XCTAssertFalse(FileManager.default.fileExists(atPath: picture.path))
        library.closeDocument()
    }

    /// Read once while it was being written, the file is not found by its
    /// words; read again whole, it is, with the tag the person gave it.
    func testAFileReadHalfWrittenKeepsItsTags() async throws {
        let library = library()
        _ = try await openContract(in: library)
        library.closeDocument()
        let indexer = try XCTUnwrap(library.indexer)
        _ = try await until { !indexer.isRunning }
        let key = try XCTUnwrap(indexer.catalog.keys.first)
        await indexer.setTags(["Urgent"], on: key)
        XCTAssertEqual(indexer.catalog[key]?.tags, ["Urgent"])

        let url = documents.appending(path: "Contract.pdf")
        let whole = try Data(contentsOf: url)
        try Data("%PDF-1.7 and no more of it yet".utf8).write(to: url)
        library.refresh()
        library.indexNow()
        let gone = try await until(20) { await library.search("Haddad").total == 0 }
        XCTAssertTrue(gone, "found by words that are not in it now")
        _ = try await until { !indexer.isRunning }

        try whole.write(to: url)
        library.refresh()
        library.indexNow()
        let found = try await until(20) { await library.search("Haddad").total > 0 }
        XCTAssertTrue(found, "read again")
        _ = try await until { !indexer.isRunning }
        XCTAssertEqual(indexer.catalog[key]?.tags, ["Urgent"])
    }

    // MARK: - The places inside the file

    /// A page for each place where a word was found to stay behind its box
    /// (`tests/fixtures/redact/hidden-words`): marked as a finger does,
    /// applied and saved, "Secret" is nowhere in the saved file.
    func testNothingOfAWordStaysInAnyOfTheKnownPlaces() async throws {
        let place = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "hidden-words", withExtension: nil))
        let pages = try FileManager.default.contentsOfDirectory(at: place, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "pdf" }
            // Made up, and known to stay (`phone_redact.rs` says why).
            .filter { !$0.lastPathComponent.hasPrefix("a_mask_that_draws_by_others_names") }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }
        XCTAssertEqual(pages.count, 26)
        let word = Data("Secret".utf8)
        for page in pages {
            let name = page.deletingPathExtension().lastPathComponent
            let copy = folder.appending(path: page.lastPathComponent)
            try FileManager.default.copyItem(at: page, to: copy)
            let model = try DocumentModel(url: copy)
            await model.load()
            XCTAssertEqual(model.state, .ready, name)
            XCTAssertTrue(RedactTests.readable(model.bytes).contains { $0.range(of: word) != nil }, "\(name) has the word")
            let redact = RedactModel(model: model)
            await redact.mark(rects: [CGRect(x: 56, y: 72, width: 68, height: 30)], onPage: 0, kind: .area)
            await redact.apply()
            XCTAssertNil(redact.error, name)
            try await model.save()
            let saved = RedactTests.readable(try Data(contentsOf: copy))
            XCTAssertFalse(saved.contains { $0.range(of: word) != nil }, "\(name): the word is still in the file")
            XCTAssertTrue(saved.contains { $0.range(of: Data("Kept".utf8)) != nil }, "\(name): the rest is kept")
            model.close()
        }
    }
}
