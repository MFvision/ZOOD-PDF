@testable import PDFEditor
import PDFKit
import PencilKit
import UIKit
import WarraqCore
import XCTest

/// What a person did and has not saved: it is never written over, dropped or
/// left out without a word. Most of these were found by the break-test of
/// 2026-12-31 and failed before 1.0 (P1, P3 to P8, P24 and P25 there).
@MainActor
final class UnsavedWorkTests: XCTestCase {
    private var folder: URL!
    private var documents: URL { folder.appending(path: "Documents", directoryHint: .isDirectory) }

    private static let threePages = "chrome-notonaskh-justified-3pages"
    private static let invoice = "coretext-sfarabic-mixed-invoice"

    override func setUp() async throws {
        continueAfterFailure = true
        folder = try PartB.folder()
        try FileManager.default.createDirectory(at: documents, withIntermediateDirectories: true)
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: folder)
    }

    private struct Rotate: Encodable { let pages: [Int]; let quarterTurns: Int }

    private func rotate(_ model: DocumentModel, _ page: Int, _ undo: UndoManager? = nil) async throws {
        undo?.beginUndoGrouping()
        try await model.apply("pages.rotate", args: Rotate(pages: [page], quarterTurns: 1), undoManager: undo)
        undo?.endUndoGrouping()
    }

    private func rotation(_ model: DocumentModel, _ page: Int = 0) -> Int {
        model.pdf?.page(at: page)?.rotation ?? -1
    }

    private func rotation(at url: URL, _ page: Int = 0) -> Int {
        PDFDocument(url: url)?.page(at: page)?.rotation ?? -1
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

    @discardableResult
    private func put(_ fixture: String, as name: String) throws -> URL {
        let url = documents.appending(path: "\(name).pdf")
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try FileManager.default.copyItem(at: PartB.fixtureURL(fixture), to: url)
        return url
    }

    /// Opens a file in the Library and waits for it.
    private func open(_ url: URL, in library: LibraryModel) async throws -> DocumentModel {
        library.open(url: url)
        let model = try XCTUnwrap(library.opened)
        let ready = try await until { model.isReady }
        XCTAssertTrue(ready)
        return model
    }

    /// The safety copies there are now.
    private func copies(of library: LibraryModel) -> [URL] {
        let walker = FileManager.default.enumerator(at: library.unsavedFolder, includingPropertiesForKeys: nil)
        return (walker?.allObjects as? [URL] ?? []).filter { $0.pathExtension == "pdf" }
    }

    /// The first paragraph of the first page, as it reads now.
    private func reread(_ edit: EditModel) async throws -> Paragraph {
        await edit.read(page: 0)
        return try XCTUnwrap(edit.paragraphs(onPage: 0)?.first)
    }

    // MARK: - Undo after Save (P7)

    func testUndoAfterSavingGoesBack() async throws {
        let model = try await PartB.loadedModel(Self.threePages, in: folder)
        let undo = UndoManager()
        undo.groupsByEvent = false
        try await rotate(model, 0, undo)
        try await rotate(model, 0, undo)
        XCTAssertEqual(rotation(model), 180)
        try await model.save()
        undo.undo()
        _ = await model.readyEngine()
        let one = rotation(model)
        undo.undo()
        _ = await model.readyEngine()
        let two = rotation(model)
        XCTAssertEqual(one, 90)
        XCTAssertEqual(two, 0, "the second Undo goes back to the page as it was opened, not forward to the saved one")
        model.close()
    }

    func testUndoOfTheOnlyChangeAfterSaving() async throws {
        let model = try await PartB.loadedModel(Self.threePages, in: folder)
        let undo = UndoManager()
        undo.groupsByEvent = false
        try await rotate(model, 0, undo)
        try await model.save()
        undo.undo()
        _ = await model.readyEngine()
        XCTAssertEqual(rotation(model), 0, "Undo does something")
        model.close()
    }

    /// Undone after a save, the change counts as not saved, and Redo brings
    /// back what the file holds.
    func testUndoAfterSavingIsAChangeAndRedoIsNot() async throws {
        let model = try await PartB.loadedModel(Self.threePages, in: folder)
        let undo = UndoManager()
        undo.groupsByEvent = false
        try await rotate(model, 0, undo)
        try await model.save()
        undo.undo()
        XCTAssertTrue(model.isEdited, "the file still has the page turned")
        undo.redo()
        _ = await model.readyEngine()
        XCTAssertEqual(rotation(model), 90)
        XCTAssertFalse(model.isEdited, "the file and the screen are the same again")
        model.close()
    }

    // MARK: - The file changed somewhere else (P3)

    func testSavingDoesNotWriteOverSomeoneElsesChange() async throws {
        let model = try await PartB.loadedModel(Self.threePages, in: folder)
        let url = try XCTUnwrap(model.url)
        // The same file changed meanwhile (iCloud, OneDrive, another app).
        let theirs = try PartB.fixture(Self.invoice)
        try theirs.write(to: url, options: .atomic)
        try await rotate(model, 0)
        var refused = false
        do { try await model.save() } catch { refused = true }
        let files = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil).filter { $0.pathExtension == "pdf" }
        let kept = files.contains { (try? Data(contentsOf: $0)) == theirs }
        XCTAssertTrue(refused || kept, "someone else's version is not replaced without a word")
        model.close()
    }

    func testTheFileIsReplacedOnlyWhenAsked() async throws {
        let model = try await PartB.loadedModel(Self.threePages, in: folder)
        let url = try XCTUnwrap(model.url)
        try PartB.fixture(Self.invoice).write(to: url, options: .atomic)
        try await rotate(model, 0)
        do {
            try await model.save()
            XCTFail("saved over the other version")
        } catch {
            XCTAssertEqual(error as? DocumentSaveError, .changedElsewhere)
        }
        XCTAssertTrue(model.isEdited, "the work is still there to be saved")
        try await model.save(replacing: true)
        XCTAssertEqual(rotation(at: url), 90)
        XCTAssertFalse(model.isEdited)
        // From here on the file is the one written here: no more questions.
        try await rotate(model, 1)
        try await model.save()
        XCTAssertEqual(rotation(at: url, 1), 90)
        model.close()
    }

    func testMineIsKeptAsACopyBesideTheirs() async throws {
        let url = try put(Self.threePages, as: "Contracts/Lease")
        let library = library()
        let model = try await open(url, in: library)
        try await rotate(model, 0)
        let theirs = try PartB.fixture(Self.invoice)
        try theirs.write(to: url, options: .atomic)
        try await library.saveAsCopy(model)
        let copy = documents.appending(path: "Contracts/Lease 2.pdf")
        XCTAssertEqual(try Data(contentsOf: url), theirs, "theirs is untouched")
        XCTAssertEqual(rotation(at: copy), 90)
        XCTAssertEqual(model.url?.lastPathComponent, "Lease 2.pdf", "and the work goes on in the copy")
        XCTAssertFalse(model.isEdited)
        try await rotate(model, 1)
        try await model.save()
        XCTAssertEqual(rotation(at: copy, 1), 90)
        XCTAssertEqual(try Data(contentsOf: url), theirs)
        library.closeDocument()
    }

    /// Touched, and nothing changed in it: iCloud does this.
    func testAFileOnlyTouchedIsSaved() async throws {
        let model = try await PartB.loadedModel(Self.threePages, in: folder)
        let url = try XCTUnwrap(model.url)
        try model.bytes.write(to: url, options: .atomic)
        try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: 60)], ofItemAtPath: url.path)
        try await rotate(model, 0)
        try await model.save()
        XCTAssertEqual(rotation(at: url), 90)
        model.close()
    }

    /// Left, then Save chosen, with the file changed meanwhile: both are kept.
    func testSavingOnLeavingKeepsBothVersions() async throws {
        let url = try put(Self.threePages, as: "Report")
        let library = library()
        let model = try await open(url, in: library)
        try await rotate(model, 0)
        library.opened = nil
        XCTAssertEqual(library.leftUnsaved.count, 1)
        let theirs = try PartB.fixture(Self.invoice)
        try theirs.write(to: url, options: .atomic)
        library.resolveUnsaved(save: true)
        let copy = documents.appending(path: "Report 2.pdf")
        let kept = try await until { FileManager.default.fileExists(atPath: copy.path) }
        XCTAssertTrue(kept)
        XCTAssertEqual(rotation(at: copy), 90)
        XCTAssertEqual(try Data(contentsOf: url), theirs)
        library.closeDocument()
    }

    // MARK: - Opened again (P4)

    func testAFileOpenedAgainKeepsTheChangesNotSavedYet() async throws {
        let url = try put(Self.threePages, as: "Report")
        let library = library()
        library.open(url: url)
        let first = try XCTUnwrap(library.opened)
        let ready = try await until { first.isReady }
        XCTAssertTrue(ready)
        try await rotate(first, 0)
        // Opened again: from the recents, a widget, a search result.
        library.open(url: url)
        let second = try XCTUnwrap(library.opened)
        let secondReady = try await until { second.isReady }
        XCTAssertTrue(secondReady)
        XCTAssertEqual(rotation(second), 90, "the document opened again shows the work not saved yet")
        // The person answers Save to the question, goes on, and saves again.
        if first !== second {
            library.resolveUnsaved(save: true)
            let saved = try await until { self.rotation(at: url) == 90 }
            XCTAssertTrue(saved)
            try await rotate(second, 1)
            try await second.save()
            XCTAssertEqual(rotation(at: url, 0), 90, "the first change is still in the file")
            XCTAssertEqual(rotation(at: url, 1), 90)
        }
        library.closeDocument()
    }

    /// Left with changes, and opened again before the question is answered.
    func testAFileLeftAndOpenedAgainIsTheSameDocument() async throws {
        let url = try put(Self.threePages, as: "Report")
        let library = library()
        let model = try await open(url, in: library)
        try await rotate(model, 0)
        library.opened = nil
        XCTAssertEqual(library.leftUnsaved.count, 1)
        library.open(url: url, page: 2)
        XCTAssertTrue(library.opened === model)
        XCTAssertTrue(library.leftUnsaved.isEmpty, "it is open: nothing to ask")
        XCTAssertEqual(model.currentPage, 1)
        XCTAssertEqual(rotation(model), 90)
        library.closeDocument()
    }

    // MARK: - Words being typed (P5)

    func testWordsBeingTypedInEditSurviveLeavingAndClosing() async throws {
        let url = try put(Self.threePages, as: "Letter")
        let library = library()
        library.open(url: url)
        let model = try XCTUnwrap(library.opened)
        let ready = try await until { model.isReady }
        XCTAssertTrue(ready)
        let screen = model.screen
        let edit = EditModel(model: model)
        screen.edit = edit
        screen.editing = true
        await edit.read(page: 0)
        let paragraph = try XCTUnwrap(edit.paragraphs(onPage: 0)?.first)
        edit.begin(editing: paragraph, onPage: 0)
        edit.draft = "نص جديد كتبته الآن"

        // The app goes to the background, and the system ends it there.
        library.keepUnsavedCopies()
        // The words go into the page first; a busy Mac took more than the
        // 0.8 seconds this waited (2026-12-31).
        let left = Date()
        func kept() -> [URL] {
            let walker = FileManager.default.enumerator(at: library.unsavedFolder, includingPropertiesForKeys: nil)
            return (walker?.allObjects as? [URL] ?? []).filter { $0.pathExtension == "pdf" }
        }
        _ = try await until { !kept().isEmpty }
        let copies = kept()
        print("BREAK typed-words-time: kept \(Date().timeIntervalSince(left)) seconds after the app was left")
        XCTAssertFalse(copies.isEmpty, "the words typed are kept when the app is ended")

        // Save while the field is open.
        try await model.save()
        let onDisk = try await Core.open(bytes: Data(contentsOf: url))
        let text = try await onDisk.extractText(page: 0)
        XCTAssertTrue(text.contains("كتبته"), "Save takes the words on screen")

        XCTAssertFalse(model.isEdited, "nothing is left to save")

        // More is typed, then back to the Library with the field still open.
        let more = try await reread(edit)
        edit.begin(editing: more, onPage: 0)
        edit.draft = "كلمات أخرى بعد الحفظ"
        library.opened = nil
        _ = try await until { !library.leftUnsaved.isEmpty }
        XCTAssertEqual(library.leftUnsaved.count, 1, "leaving asks about the words typed")
        library.resolveUnsaved(save: true)
        let saved = try await until { library.leftUnsaved.isEmpty && !model.isEdited }
        XCTAssertTrue(saved)
        let again = try await Core.open(bytes: Data(contentsOf: url))
        let written = try await again.extractText(page: 0)
        XCTAssertTrue(written.contains("أخرى"), "and Save then writes them")
        library.closeDocument()
        withExtendedLifetime(screen) {}
    }

    /// Text, Pictures and Links in the bar: words in the field stay.
    func testWordsTypedAreKeptWhenAnotherPartOfTheEditorIsChosen() async throws {
        let model = try await PartB.loadedModel(Self.threePages, in: folder)
        let screen = model.screen
        let edit = EditModel(model: model)
        screen.edit = edit
        edit.begin(editing: try await reread(edit), onPage: 0)
        XCTAssertFalse(model.isEdited, "opening the field changes nothing")
        edit.draft = "نص جديد كتبته الآن"
        XCTAssertTrue(model.isEdited)
        await edit.choose(.pictures)
        XCTAssertEqual(edit.mode, .pictures)
        let text = try await PartB.text(of: model, page: 0)
        XCTAssertTrue(text.contains("كتبته"))
        // Cancel is the one button that throws the words away.
        await edit.choose(.text)
        try await model.save()
        edit.begin(editing: try await reread(edit), onPage: 0)
        edit.draft = "لا أريده"
        edit.cancel()
        XCTAssertFalse(model.isEdited)
        model.close()
        withExtendedLifetime(screen) {}
    }

    // MARK: - Deleting (P6)

    func testDeletingAnotherFileDoesNotThrowAwayWorkNotSaved() async throws {
        let a = try put(Self.threePages, as: "A")
        let b = try put(Self.invoice, as: "B")
        let library = library()
        library.open(url: a)
        let first = try XCTUnwrap(library.opened)
        let ready = try await until { first.isReady }
        XCTAssertTrue(ready)
        try await rotate(first, 0)
        library.open(url: b)
        XCTAssertEqual(library.leftUnsaved.count, 1)
        library.trash([b])
        XCTAssertEqual(library.leftUnsaved.count, 1, "deleting B leaves A's changes to be asked about")
        library.closeDocument()
    }

    func testDeletingAFileLetsGoOfItsOwnWorkOnly() async throws {
        let a = try put(Self.threePages, as: "A")
        let b = try put(Self.invoice, as: "B")
        let library = library()
        let first = try await open(a, in: library)
        try await rotate(first, 0)
        let second = try await open(b, in: library)
        try await rotate(second, 0)
        library.trash([a])
        XCTAssertTrue(library.leftUnsaved.isEmpty, "A is gone, and its changes with it")
        XCTAssertTrue(library.opened === second, "B stays on screen")
        XCTAssertTrue(second.isEdited)
        library.trash([b])
        XCTAssertNil(library.opened)
        library.closeDocument()
    }

    // MARK: - The app ended while it is in front (P8)

    func testACopyIsKeptWhileThePersonWorks() async throws {
        let url = try put(Self.threePages, as: "Report")
        let before = try Data(contentsOf: url)
        let library = library()
        let model = try await open(url, in: library)
        try await rotate(model, 0)
        let kept = try await until(12) { !self.copies(of: library).isEmpty }
        XCTAssertTrue(kept, "a copy is written without the app leaving the screen")
        let copy = try XCTUnwrap(copies(of: library).first)
        XCTAssertEqual(rotation(at: copy), 90)
        XCTAssertEqual(try Data(contentsOf: url), before, "the file itself is not touched")

        // It follows the work.
        try await rotate(model, 1)
        let followed = try await until(12) { self.copies(of: library).first.map { self.rotation(at: $0, 1) } == 90 }
        XCTAssertTrue(followed)
        XCTAssertEqual(copies(of: library).count, 1, "one copy, not one for each change")

        // Saved: it goes, and nothing turns up later as "(recovered)".
        try await model.save()
        let gone = try await until(12) { self.copies(of: library).isEmpty }
        XCTAssertTrue(gone)
        library.closeDocument()
    }

    /// What the next run of the app finds after this one ended in front.
    func testTheCopyComesBackInTheNextRun() async throws {
        let url = try put(Self.threePages, as: "Report")
        let library = library()
        let model = try await open(url, in: library)
        try await rotate(model, 0)
        let kept = try await until(12) { !self.copies(of: library).isEmpty }
        XCTAssertTrue(kept)
        // The folder of a run that is over has another run's name.
        let own = try XCTUnwrap(copies(of: library).first).deletingLastPathComponent()
        let earlier = library.unsavedFolder.appending(path: "an-earlier-run", directoryHint: .isDirectory)
        try FileManager.default.copyItem(at: own, to: earlier)
        library.takeUnsavedCopies()
        XCTAssertEqual(rotation(at: documents.appending(path: "Report (recovered).pdf")), 90)
        XCTAssertFalse(copies(of: library).isEmpty, "the document still open keeps its own copy")
        library.closeDocument()
    }

    // MARK: - Known as kept, and moved with its star (P24, P25)

    func testASavedFileInAFolderIsStillKnownAsKept() async throws {
        let url = try put(Self.threePages, as: "Contracts/Lease")
        let library = library()
        library.open(url: url)
        let model = try XCTUnwrap(library.opened)
        let ready = try await until { model.isReady }
        XCTAssertTrue(ready)
        try await rotate(model, 0)
        try await model.save()
        let known = library.isInLibrary(model.url, size: model.bytes.count)
        XCTAssertTrue(known, "it does not offer to add a file that is there already")
        library.closeDocument()
    }

    func testWhatIsHandedOverIsNotKeptYet() throws {
        let library = library()
        XCTAssertTrue(library.isInLibrary(documents.appending(path: "A.pdf")))
        XCTAssertTrue(library.isInLibrary(documents.appending(path: "Contracts/2026/A.pdf")))
        XCTAssertFalse(library.isInLibrary(documents.appending(path: "Inbox/A.pdf")), "iOS clears its Inbox")
        XCTAssertFalse(library.isInLibrary(folder.appending(path: "Elsewhere/A.pdf")))
    }

    func testMovingSeveralKeepsTheirStars() async throws {
        let file = try put(Self.invoice, as: "Starred")
        let into = documents.appending(path: "Folder", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: into, withIntermediateDirectories: true)
        let library = library()
        library.toggleStar(file)
        XCTAssertTrue(library.isStarred(file))
        library.move([file, into], into: into)
        let moved = into.appending(path: "Starred.pdf")
        let gone = FileManager.default.fileExists(atPath: moved.path)
        XCTAssertTrue(!gone || library.isStarred(moved), "a move that is refused moves nothing, or keeps the star")
        if library.isStarred(file) { library.toggleStar(file) }
        if library.isStarred(moved) { library.toggleStar(moved) }
    }

    /// One of three is gone from the disk: the others move with their stars.
    func testOneThatCannotMoveDoesNotCostTheOthersTheirStars() async throws {
        let a = try put(Self.invoice, as: "A")
        let gone = documents.appending(path: "Gone.pdf")
        let b = try put(Self.invoice, as: "B")
        let into = documents.appending(path: "Folder", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: into, withIntermediateDirectories: true)
        let library = library()
        library.toggleStar(a)
        library.toggleStar(b)
        library.move([a, gone, b], into: into)
        for name in ["A.pdf", "B.pdf"] {
            let moved = into.appending(path: name)
            XCTAssertTrue(FileManager.default.fileExists(atPath: moved.path), name)
            XCTAssertTrue(library.isStarred(moved), name)
            if library.isStarred(moved) { library.toggleStar(moved) }
        }
        XCTAssertNotNil(library.fileProblem, "and the one that could not go is said")
    }

    // MARK: - Signatures drawn in dark mode (P1)

    private func stroke() -> PKDrawing {
        let points = (0..<40).map { step in
            PKStrokePoint(location: CGPoint(x: 20 + Double(step) * 5, y: 60 + sin(Double(step) / 4) * 25),
                          timeOffset: Double(step) * 0.02, size: CGSize(width: 5, height: 5), opacity: 1, force: 1, azimuth: 0, altitude: .pi / 2)
        }
        let path = PKStrokePath(controlPoints: points, creationDate: Date(timeIntervalSince1970: 0))
        return PKDrawing(strokes: [PKStroke(ink: PKInk(.pen, color: .black), path: path)])
    }

    /// The mean brightness (0 black, 1 white) of the pixels that are drawn.
    private func brightness(_ image: UIImage) -> Double {
        guard let source = image.cgImage else { return -1 }
        let width = source.width
        let height = source.height
        var bytes = [UInt8](repeating: 0, count: width * height * 4)
        let drawn = bytes.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                                          space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            context.draw(source, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        guard drawn else { return -1 }
        var total = 0.0
        var count = 0.0
        for pixel in stride(from: 0, to: bytes.count, by: 4) where bytes[pixel + 3] > 200 {
            total += Double(bytes[pixel]) / Double(bytes[pixel + 3])
            count += 1
        }
        return count == 0 ? -1 : total / count
    }

    func testASignatureDrawnInDarkModeIsDark() {
        let drawing = stroke()
        var light = -2.0
        var dark = -2.0
        UITraitCollection(userInterfaceStyle: .light).performAsCurrent {
            light = brightness(SignatureSheet.image(of: drawing))
        }
        UITraitCollection(userInterfaceStyle: .dark).performAsCurrent {
            dark = brightness(SignatureSheet.image(of: drawing))
        }
        XCTAssertLessThan(light, 0.3)
        XCTAssertLessThan(dark, 0.3, "a signature drawn in dark mode is not white on the white page")
    }

    /// One kept in white ink by an earlier version is given back in black,
    /// and one in another colour is left as it is.
    func testASignatureKeptInWhiteIsGivenBackInBlack() {
        let white = brightness(SignatureStore.readable(ink(.white)))
        let blue = ink(.blue)
        XCTAssertGreaterThanOrEqual(white, 0)
        XCTAssertLessThan(white, 0.1)
        XCTAssertTrue(SignatureStore.readable(blue) === blue)
    }

    /// A line on nothing, as a signature is kept.
    private func ink(_ color: UIColor) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 2
        format.opaque = false
        return UIGraphicsImageRenderer(size: CGSize(width: 200, height: 80), format: format).image { _ in
            color.setStroke()
            let path = UIBezierPath()
            path.lineWidth = 5
            path.move(to: CGPoint(x: 10, y: 60))
            path.addCurve(to: CGPoint(x: 190, y: 20), controlPoint1: CGPoint(x: 60, y: 0), controlPoint2: CGPoint(x: 120, y: 80))
            path.stroke()
        }
    }
}
