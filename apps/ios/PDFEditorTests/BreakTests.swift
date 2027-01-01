@testable import PDFEditor
import PDFKit
import PencilKit
import SwiftUI
import WarraqCore
import XCTest

/// Break-tests of 2026-12-31 (thread "Break-test the iPhone and iPad app").
/// Each says what the app ought to do, so a failure here is a fault found,
/// not a broken test. Every one prints what it saw on a line that starts
/// with BREAK, because a cloud session can read only the log.
@MainActor
final class BreakTests: XCTestCase {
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

    private func say(_ id: String, _ text: String) {
        print("BREAK \(id): \(text.replacingOccurrences(of: "\n", with: " / "))")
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

    private static let threePages = "chrome-notonaskh-justified-3pages"
    private static let invoice = "coretext-sfarabic-mixed-invoice"

    /// A PDF of `count` pages, "Page n" on each.
    private func manyPages(_ count: Int, lines: Int = 1) -> Data {
        let bounds = CGRect(x: 0, y: 0, width: 595, height: 842)
        return UIGraphicsPDFRenderer(bounds: bounds).pdfData { context in
            for page in 1...count {
                context.beginPage()
                for line in 0..<lines {
                    ("Page \(page) line \(line + 1) of the long report" as NSString)
                        .draw(at: CGPoint(x: 60, y: 60 + CGFloat(line) * 16), withAttributes: [.font: UIFont.systemFont(ofSize: 11)])
                }
            }
        }
    }

    // MARK: - A finger on the page

    /// Which view a finger on the page reaches while a markup tool is in
    /// hand: the overlay over the page, or PDFKit's own page under it. The
    /// older screen tests that drag or tap on the page all failed on
    /// 2026-12-31 while everything else passed.
    func testAFingerOnThePageReachesTheToolInHand() async throws {
        let model = try await PartB.loadedModel(Self.invoice, in: folder)
        let pdf = try XCTUnwrap(model.pdf)
        let editor = AnnotationEditor(model: model)
        let host = PDFViewHost()
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 780))
        window.windowScene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        func show(_ tool: AnnotationTool?) -> PDFKitView {
            PDFKitView(document: pdf, displaysRTL: true, layout: .continuous, night: false, editor: editor, tool: tool,
                       host: host, highlights: [], currentHighlight: nil, currentPage: .constant(0))
        }
        let controller = UIHostingController(rootView: show(nil))
        window.rootViewController = controller
        window.makeKeyAndVisible()
        try await Task.sleep(for: .seconds(2))
        for tool in [AnnotationTool.highlight, .ink] {
            editor.tool = tool
            controller.rootView = show(tool)
            try await Task.sleep(for: .seconds(1))
            let view = try XCTUnwrap(host.view)
            // First as the app itself sets PDFKit's markup mode for the tool
            // (that is what counts), then off and on, for the log alone: off,
            // iOS 26 gives the touch to PDFKit's own page.
            for forced in [nil, false, true] as [Bool?] {
                if let forced { view.isInMarkupMode = forced }
                let markup = view.isInMarkupMode
                try await Task.sleep(for: .milliseconds(300))
                let page = try XCTUnwrap(pdf.page(at: 0))
                let point = view.convert(CGPoint(x: page.bounds(for: .cropBox).midX, y: page.bounds(for: .cropBox).midY), from: page)
                var chain: [String] = []
                var hit = view.hitTest(point, with: nil)
                var reached = false
                while let at = hit, at !== view {
                    chain.append(String(describing: type(of: at)))
                    if at is PageOverlayView { reached = true }
                    hit = at.superview
                }
                say("touch-on-page", "iOS \(UIDevice.current.systemVersion), \(tool.rawValue), PDFKit's markup mode \(markup)\(forced == nil ? ", as the app sets it" : ""): reaches the tool \(reached): \(chain.joined(separator: " < "))")
                if forced == nil { XCTAssertTrue(reached, "\(tool.rawValue): a finger on the page reaches the tool in hand") }
            }
            view.isInMarkupMode = false
        }
        window.isHidden = true
        model.close()
    }

    // MARK: - Read aloud

    /// Three pages: words, a picture of words (a scan), then words or nothing.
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

    /// Reads from page 1, paused, and steps past its last sentence.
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
        // The first picture a fresh simulator reads is slow: nothing had come
        // in thirty seconds, where the page after it took six (iPad, 2027-01-01).
        let asked = Date()
        _ = try await until(150) { reader.page > 0 || reader.state == .idle }
        say("read-aloud-scan", "it took \(Int(Date().timeIntervalSince(asked))) s; after page 1 it is on page \(reader.page + 1), saying \(reader.sentences.map(\.text)); page 2 is a scan")
        XCTAssertEqual(reader.page, 1, "the scanned page is read, or said to be left out")
        reader.stop()
        model.close()
    }

    func testReadAloudEndsQuietlyOnABlankLastPage() async throws {
        let model = try DocumentModel(url: readAloudFile("blank-last", last: nil))
        await model.load()
        let reader = ReadAloudController()
        try await stepPastPageOne(reader, model)
        // Without this the test passed while the blank page was still being
        // read off its picture (iPhone, 2027-01-01).
        let asked = Date()
        _ = try await until(150) { reader.state == .idle }
        say("read-aloud-end", "it took \(Int(Date().timeIntervalSince(asked))) s; at the end of a file whose last page is blank: state \(reader.state), message \(reader.error.map { "\($0)" } ?? "none")")
        XCTAssertEqual(reader.state, .idle, "the reading ends after the blank page")
        XCTAssertNil(reader.error, "a reading that went to the end does not end by saying there is no text")
        reader.stop()
        model.close()
    }

    // MARK: - Undo and save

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
        say("undo-after-save", "turned twice (180), saved, Undo once: \(one), Undo again: \(two); should be 90 then 0")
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
        say("undo-one-after-save", "turned once (90), saved, Undo: \(rotation(model)); should be 0")
        XCTAssertEqual(rotation(model), 0, "Undo does something")
        model.close()
    }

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
        say("open-twice", "same document: \(first === second), waiting to be asked about: \(library.leftUnsaved.count), page 1 turned in the one now open: \(rotation(second)) (90 expected)")
        XCTAssertEqual(rotation(second), 90, "the document opened again shows the work not saved yet")
        // The person answers Save to the question, goes on, and saves again.
        if first !== second {
            library.resolveUnsaved(save: true)
            let saved = try await until { self.rotation(at: url) == 90 }
            XCTAssertTrue(saved)
            try await rotate(second, 1)
            try await second.save()
            say("open-twice", "after Save, then a change to page 2 and Save: page 1 is \(rotation(at: url, 0)) (90 expected), page 2 is \(rotation(at: url, 1)) (90 expected)")
            XCTAssertEqual(rotation(at: url, 0), 90, "the first change is still in the file")
            XCTAssertEqual(rotation(at: url, 1), 90)
        }
        library.closeDocument()
    }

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
        say("save-over-newer", "refused: \(refused), the other version is still somewhere: \(kept)")
        XCTAssertTrue(refused || kept, "someone else's version is not replaced without a word")
        model.close()
    }

    // MARK: - Work in hand that is not in the file yet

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
        say("typed-words-background", "copies kept when the app goes to the background: \(copies.count) (1 expected), counted as edited: \(model.isEdited)")
        XCTAssertFalse(copies.isEmpty, "the words typed are kept when the app is ended")

        // Save while the field is open.
        try await model.save()
        let onDisk = try await Core.open(bytes: Data(contentsOf: url))
        let text = try await onDisk.extractText(page: 0)
        say("typed-words-save", "Save while typing: the words are in the file: \(text.contains("كتبته")); draft still open: \(edit.editing != nil)")
        XCTAssertTrue(text.contains("كتبته"), "Save takes the words on screen")

        // Save took the words, so there is nothing left to ask about: more is
        // typed, then back to the Library with the field still open. (Found by
        // the thread that fixed this: without it a right app fails here.)
        await edit.read(page: 0)
        let more = try XCTUnwrap(edit.paragraphs(onPage: 0)?.first)
        edit.begin(editing: more, onPage: 0)
        edit.draft = "كلمات أخرى بعد الحفظ"
        library.opened = nil
        _ = try await until { !library.leftUnsaved.isEmpty }
        say("typed-words-leave", "documents asked about after leaving: \(library.leftUnsaved.count) (1 expected)")
        XCTAssertEqual(library.leftUnsaved.count, 1, "leaving asks about the words typed")
        library.closeDocument()
        withExtendedLifetime(screen) {}
    }

    /// One number corrected in an address: the other lines stay lines. The
    /// core hands the paragraph over with a line break where its writer ended
    /// a line; the field and Apply have to keep it. The file is read from the
    /// sources: it comes with the core's own tests of the same thing.
    func testACorrectedAddressKeepsItsLines() async throws {
        let sources = URL(filePath: #filePath).deletingLastPathComponent()
            .appending(path: "../../../tests/fixtures/edit/line-ends.pdf").standardizedFileURL
        let bytes = try Data(contentsOf: sources)
        for (page, old, new) in [(0, "Gate 4", "Gate 14"), (2, "بوابة 4", "بوابة 14")] {
            let url = documents.appending(path: "address-\(page).pdf")
            try bytes.write(to: url)
            let library = library()
            library.open(url: url)
            let model = try XCTUnwrap(library.opened)
            let ready = try await until { model.isReady }
            XCTAssertTrue(ready)
            let edit = EditModel(model: model)
            await edit.read(page: page)
            let found = edit.paragraphs(onPage: page) ?? []
            let address = try XCTUnwrap(found.first { $0.text.components(separatedBy: "\n").contains(old) },
                                        "the address is one text whose lines are known: \(found.prefix(3).map(\.text))")
            let wanted = address.text.components(separatedBy: "\n").map { $0 == old ? new : $0 }
            XCTAssertEqual(wanted.count, 4, "\(wanted)")
            edit.begin(editing: address, onPage: page)
            XCTAssertEqual(edit.draft, address.text, "the field starts with the lines as they are")
            edit.draft = wanted.joined(separator: "\n")
            await edit.commit()
            XCTAssertNil(edit.error)
            try await model.save()
            let saved = try await Core.open(bytes: Data(contentsOf: url))
            let lines = try await saved.extractText(page: page).components(separatedBy: .newlines)
            say("address", "page \(page): the first lines after one number was corrected: \(lines.prefix(5))")
            XCTAssertEqual(Array(lines.prefix(4)), wanted, "every line of the address is a line of its own")
            library.closeDocument()
        }
    }

    func testRedactionMarksWaitingAreAskedAbout() async throws {
        let url = try put(Self.threePages, as: "Secret")
        let library = library()
        library.open(url: url)
        let model = try XCTUnwrap(library.opened)
        let ready = try await until { model.isReady }
        XCTAssertTrue(ready)
        let redact = RedactModel(model: model)
        await redact.mark(rects: [CGRect(x: 60, y: 60, width: 200, height: 40)], onPage: 0, kind: .area)
        XCTAssertEqual(redact.marks.count, 1)
        library.opened = nil
        try await Task.sleep(for: .milliseconds(500))
        say("redact-marks-leave", "marked for redaction, not applied, then left: asked about \(library.leftUnsaved.count)")
        library.closeDocument()
    }

    func testRecoveredWorkWithALongArabicNameIsNotDeleted() throws {
        let unsaved = folder.appending(path: "Unsaved", directoryHint: .isDirectory)
        let old = unsaved.appending(path: "an-earlier-run", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: old, withIntermediateDirectories: true)
        let name = String(repeating: "تقرير ", count: 20)
        let file = old.appending(path: LibraryModel.copyName(0, name))
        try PartB.fixture(Self.invoice).write(to: file)
        let kept = LibraryModel.recoverCopies(leftIn: unsaved, into: documents)
        let back = try FileManager.default.contentsOfDirectory(atPath: documents.path)
        say("recover-long-name", "name of \(name.utf8.count) bytes: brought back \(kept), in My documents \(back.count), copy still waiting \(FileManager.default.fileExists(atPath: file.path))")
        XCTAssertTrue(kept == 1 || FileManager.default.fileExists(atPath: file.path), "the unsaved work is brought back, or at least not deleted")
    }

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
        say("delete-other", "A has changes to be asked about, B is deleted: still asked about \(library.leftUnsaved.count) (1 expected)")
        XCTAssertEqual(library.leftUnsaved.count, 1, "deleting B leaves A's changes to be asked about")
        library.closeDocument()
    }

    // MARK: - Signature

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
        say("dark-signature", "brightness of the ink, light mode \(light), dark mode \(dark) (0 is black, 1 is white)")
        XCTAssertLessThan(light, 0.3)
        XCTAssertLessThan(dark, 0.3, "a signature drawn in dark mode is not white on the white page")
    }

    // MARK: - Pages

    private func settle(_ pages: PagesModel) async throws {
        try await Task.sleep(for: .milliseconds(200))
        let done = try await until(60) { !pages.working }
        XCTAssertTrue(done)
        try await Task.sleep(for: .milliseconds(500))
    }

    func testMergedFilesComeInTheOrderChosen() async throws {
        let model = try await PartB.loadedModel(Self.threePages, in: folder)
        let pages = PagesModel(model: model)
        // What PagesGridView.handleImport does with two files chosen in Merge.
        for bytes in [try PartB.fixture(Self.invoice), try PartB.fixture("acroform-pdflib-arabic-fields")] {
            pages.insert(pdf: bytes, at: pages.pageCount)
        }
        let all = try await until(60) { model.pageCount >= 5 && !pages.working }
        try await Task.sleep(for: .seconds(1))
        let fourth = await model.text(ofPage: 3) ?? ""
        let last = await model.text(ofPage: model.pageCount - 1) ?? ""
        say("merge-order", "pages \(model.pageCount) \(all), page 4: \(fourth.prefix(50)) | last page: \(last.prefix(50))")
        XCTAssertTrue(fourth.contains("فاتورة"), "the file chosen first comes first")
        model.close()
    }

    func testTheRightPagesStayChosenAfterAPageIsAdded() async throws {
        let model = try await PartB.loadedModel(Self.threePages, in: folder)
        let pages = PagesModel(model: model)
        pages.selection = [2]
        let chosen = await model.text(ofPage: 2) ?? ""
        pages.insertBlank(after: 0)
        try await settle(pages)
        XCTAssertEqual(model.pageCount, 4)
        let now = pages.selection.first ?? -1
        let text = now >= 0 ? (await model.text(ofPage: now) ?? "") : ""
        say("selection-after-insert", "page 3 chosen (\(chosen.prefix(20))), a blank page added after page 1: chosen now is page \(now + 1) (\(text.prefix(20)))")
        XCTAssertTrue(pages.selection.isEmpty || text == chosen, "Delete would take the page that was chosen")
        model.close()
    }

    func testExtractingManyPages() async throws {
        let url = documents.appending(path: "Long.pdf")
        try manyPages(120).write(to: url)
        let model = try DocumentModel(url: url)
        await model.load()
        let pages = PagesModel(model: model)
        pages.extract(Array(0..<120))
        try await settle(pages)
        say("extract-many", "120 pages taken out into a file: files made \(pages.produced.count), error: \(String(describing: pages.error))")
        XCTAssertEqual(pages.produced.count, 1)
        model.close()
    }

    func testQuickSplitGivesEveryPage() async throws {
        let result = try await QuickRunner.run(.split, QuickRunner.Input(name: "Long", bytes: manyPages(305)))
        say("quick-split", "305 pages: \(result.files.count) files, said: \(result.note ?? "")")
        XCTAssertEqual(result.files.count, 305, "no page is left out without a word")
    }

    // MARK: - Files

    func testCombiningSaysWhichFileCouldNotBeRead() async throws {
        let good = try PartB.fixture(Self.invoice)
        let files: [(name: String, bytes: Data)] = [("a.pdf", good), ("contract.pdf", Data("not a pdf at all".utf8)), ("b.pdf", good)]
        var refused = "no"
        var count = 0
        do {
            let made = try await PDFMaker.make(fromFiles: files)
            count = PDFDocument(data: made.bytes)?.pageCount ?? 0
            // Left out and named is what a person needs; it used to say nothing.
            if let note = made.note { refused = "said: \(note)" }
            XCTAssertEqual(made.unreadable, ["contract.pdf"], "the file is named, and only that one")
        } catch {
            refused = "yes: \(error)"
        }
        say("combine-unreadable", "3 files, the second cannot be read: refused \(refused), pages made \(count)")
        XCTAssertNotEqual(refused, "no", "a file left out is said")
    }

    func testCombiningWithAProtectedFile() async throws {
        let good = try PartB.fixture(Self.invoice)
        let locked = try PartB.fixture("variant-encrypted-aes256")
        do {
            let made = try await PDFMaker.make(fromFiles: [("a.pdf", good), ("locked.pdf", locked)])
            say("combine-protected", "made \(PDFDocument(data: made.bytes)?.pageCount ?? -1) pages, and the person reads: \(made.note ?? "nothing")")
            XCTAssertEqual(made.locked, ["locked.pdf"], "the protected file is named")
        } catch {
            say("combine-protected", "refused, and the person reads: \(error.localizedDescription)")
            XCTAssertFalse(error.localizedDescription.contains("CoreError"), "in words, not a code: \(error.localizedDescription)")
        }
    }

    /// Two files, neither of which can be read: one says it is a PDF and is
    /// not, the other is no picture. Nothing is left to combine.
    func testCombiningTwoFilesThatCannotBeReadSaysBoth() async throws {
        let files = [("contract.pdf", Data("%PDF-1.7 not really".utf8)), ("note.jpg", Data("text".utf8))]
        do {
            let made = try await PDFMaker.make(fromFiles: files)
            say("combine-none", "made \(PDFDocument(data: made.bytes)?.pageCount ?? -1) pages (-1: it does not open), and the person reads: \(made.note ?? "nothing")")
            XCTAssertNotNil(PDFDocument(data: made.bytes), "what is handed back as a PDF opens")
            XCTAssertEqual(Set(made.unreadable), ["contract.pdf", "note.jpg"], "both are named")
        } catch {
            say("combine-none", "refused, and the person reads: \(error.localizedDescription)")
        }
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
        say("move-partly", "a file and the folder itself moved into the folder: file moved \(gone), still starred \(library.isStarred(moved)), said: \(String(describing: library.fileProblem))")
        XCTAssertTrue(!gone || library.isStarred(moved), "a move that is refused moves nothing, or keeps the star")
        if library.isStarred(file) { library.toggleStar(file) }
        if library.isStarred(moved) { library.toggleStar(moved) }
    }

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
        say("saved-in-folder", "a file in a folder of My documents, changed and saved: known as kept \(known)")
        XCTAssertTrue(known, "it does not offer to add a file that is there already")
        library.closeDocument()
    }

    func testTwoCloudFilesOfOneNameHavePlacesOfTheirOwn() {
        // OneDrive for work: a drive's id is some 66 letters, the same for every file.
        let drive = "b!Xk3v9QmT7kW1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT1uV2wX3yZ4aB5cD6eF7gH8iJ"
        let first = OneDriveClient.key(drive: drive, item: "01ABCDEFGHIJKLMNOPQRSTUVWX234567AA")
        let second = OneDriveClient.key(drive: drive, item: "01ZYXWVUTSRQPONMLKJIHGFEDC765432BB")
        let one = CloudCenter.folderName(for: first)
        let two = CloudCenter.folderName(for: second)
        say("cloud-same-name", "folders of two different files: \(one == two ? "THE SAME" : "different")")
        XCTAssertNotEqual(one, two, "two files of the same name in one drive must not share one copy here")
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

    // MARK: - Conversion

    /// A page with a ruled table made an Excel file: codes stay as written, and
    /// amounts are numbers to add up. (The app's own reader of numbers, which
    /// lost the zeros, is gone: the computer's converter does this now.)
    func testExcelKeepsNumbersAsWritten() async throws {
        let codes = ["00123", "0551234", "007"]
        let amounts: [(String, String)] = [("(1,234.50)", "-1234.5"), ("$12,000", "12000"), ("1,250.50", "1250.5")]
        let rows = [["Code", "Amount"]] + zip(codes, amounts).map { [$0, $1.0] }
        let bytes = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 595, height: 842)).pdfData { context in
            context.beginPage()
            for (row, cells) in rows.enumerated() {
                for (column, text) in cells.enumerated() {
                    let cell = CGRect(x: 60 + CGFloat(column) * 200, y: 80 + CGFloat(row) * 30, width: 200, height: 30)
                    UIColor.black.setStroke()
                    context.stroke(cell)
                    (text as NSString).draw(at: CGPoint(x: cell.minX + 8, y: cell.minY + 8), withAttributes: [.font: UIFont.systemFont(ofSize: 12)])
                }
            }
        }
        let url = documents.appending(path: "Table.pdf")
        try bytes.write(to: url)
        let model = try DocumentModel(url: url)
        await model.load()
        let book = try Data(contentsOf: await Exporter.excel(model))
        let sheet = try XCTUnwrap(ZipReader.entry(named: "xl/worksheets/sheet1.xml", in: book).flatMap { String(data: $0, encoding: .utf8) })
        let styles = ZipReader.entry(named: "xl/styles.xml", in: book).flatMap { String(data: $0, encoding: .utf8) } ?? ""
        say("excel-sheet", "\(sheet.range(of: "<sheetData>").map { String(sheet[$0.lowerBound...].prefix(900)) } ?? "no rows")")
        say("excel-format", "a format with decimals: \(styles.contains("0.0")), thousands: \(styles.contains("#,##0"))")
        for code in codes { XCTAssertTrue(sheet.contains(">\(code)</t>"), "\(code) is a code, not a quantity: its zeros are lost") }
        for (text, value) in amounts { XCTAssertTrue(sheet.contains("<v>\(value)</v>"), "\(text) is a number to add up") }
        model.close()
    }

    func testPicturesAreAsSharpAsPromised() async throws {
        let model = try await PartB.loadedModel(Self.invoice, in: folder)
        let files = try Exporter.images(model)
        let image = try XCTUnwrap(UIImage(contentsOfFile: XCTUnwrap(files.first).path)?.cgImage)
        let size = try await XCTUnwrap(model.engine).pageSize(0)
        let wanted = Double(size.width) * 150 / 72
        say("picture-size", "page \(size.width) points wide: picture \(image.width) pixels, 150 dots an inch is \(Int(wanted))")
        XCTAssertEqual(Double(image.width), wanted, accuracy: 4)
        model.close()
    }

    func testTextFilesOfWindowsAndArabicWordsReadBack() async throws {
        let words = "مرحبا بكم في زود"
        let plain = folder.appending(path: "plain.txt")
        try words.write(to: plain, atomically: true, encoding: .utf8)
        let made = try await MakePDF.pdf(from: plain)
        let text = try await Core.open(bytes: made).extractText(page: 0)
        say("text-to-pdf", "an Arabic text file as PDF reads back: \(text.prefix(60))")
        XCTAssertTrue(text.contains("مرحبا"), text)

        let word = folder.appending(path: "word.docx")
        let source = try await Core.open(bytes: PartB.fixture(Self.threePages))
        try await OfficeConverter.file(.word, of: source, name: "t").write(to: word)
        let fromWord = try await MakePDF.pdf(from: word)
        let wordText = try await Core.open(bytes: fromWord).extractText(page: 0)
        say("word-to-pdf", "an Arabic Word file as PDF reads back: \(wordText.prefix(80))")
        XCTAssertTrue(wordText.contains("الفصل"), wordText)

        let windows = folder.appending(path: "windows.txt")
        let encoding = String.Encoding(rawValue: CFStringConvertEncodingToNSStringEncoding(CFStringEncoding(CFStringEncodings.windowsArabic.rawValue)))
        try XCTUnwrap(words.data(using: encoding)).write(to: windows)
        do {
            let fromWindows = try await MakePDF.pdf(from: windows)
            let read = try await Core.open(bytes: fromWindows).extractText(page: 0)
            say("windows-text", "made: \(read.prefix(60))")
            XCTAssertTrue(read.contains("مرحبا"), read)
        } catch {
            say("windows-text", "an Arabic text file saved by Windows is refused: \(error)")
            XCTFail("an Arabic text file saved by Windows is refused")
        }
    }

    // MARK: - Ask ZOOD

    func testAskZoodDoesNotTakeAnOrdinaryRequestForACommand() {
        let questions = [
            "اكتب لي فقرة حول السعودية", "كم عدد سكان الرياض", "متى ينزل المرتب", "اكتب رسالة أطلب فيها دعم المدير",
            "عندي مشكلة مع زميلي في العمل", "اكتب نص عن تنظيم الوقت",
            "Write a paragraph about the Watergate scandal", "Tell me about cloud computing",
            "Write an email that says I will join the meeting", "Help me write a reply to a customer",
            "Find me a good title for my report", "Give me ideas for a holiday resort",
        ]
        var wrong: [String] = []
        for question in questions {
            if let command = CommandBook.match(question) {
                wrong.append("\(question) → \(command)")
            }
        }
        say("ask-commands", "\(wrong.count) of \(questions.count) ordinary requests taken for a command: \(wrong.joined(separator: "; "))")
        XCTAssertTrue(wrong.isEmpty, "\(wrong)")
    }

    /// "Invoice number", "passport number": «رقم» is also what is said to
    /// number the pages, and one of the words after it is a kind of file.
    func testAskZoodDoesNotTakeANumberAskedForAsACommand() {
        let asked = ["رقم الفاتورة", "رقم جواز السفر", "رقم الهوية", "رقم العقد", "رقم البطاقة"]
        let wrong = asked.compactMap { said in CommandBook.match(said).map { "\(said) → \($0)" } }
        say("ask-number", "\(wrong.count) of \(asked.count) numbers asked for taken for a command: \(wrong.joined(separator: "; "))")
        XCTAssertTrue(wrong.isEmpty, "\(wrong)")
        XCTAssertEqual(CommandBook.match("رقّم الصفحات"), .tool(.quickTools), "numbering the pages stays a command")
    }

    func testAskZoodOpensOnlyWhatWasNamed() {
        let names = ["Credit note 14", "عقد إيجار المكتب", "Meeting with Ahmed"]
        let files = names.map { LocalDocument(url: documents.appending(path: "\($0).pdf"), name: $0, size: 1, modified: .now) }
        for said in ["it", "the salary with bonus", "الملف في المجلد"] {
            let found = CommandBook.bestDocument(named: said, in: files)?.name
            say("ask-open", "open “\(said)” opens: \(found ?? "nothing")")
            XCTAssertNil(found, "“\(said)” names none of these")
        }
    }

    // MARK: - Arabic words of the interface

    func testTheArabicInterfaceHasArabicWords() throws {
        let path = try XCTUnwrap(Bundle.main.path(forResource: "ar", ofType: "lproj"))
        let arabic = try XCTUnwrap(Bundle(path: path))
        let keys = [
            "Ask ZOOD anything, or tell it what to do.", "Ask or tell ZOOD…", "Summarize my last document", "Compress a PDF", "How do I sign a PDF?",
            "Choose files in My files", "ZOOD suggests", "Suggest", "Sorted. Undo puts everything back as it was.", "Invoices", "Contracts",
            "1. Choose a PDF", "From Files…", "2. Tap a tool: it runs at once and makes a new file. Your PDF stays as it is.", "Make a PDF from another file",
            "Guides", "Report a problem", "Sign out", "Show more", "Pick files in Google Drive…", "Sign in again to reach these files.",
            "Quick tools and Sort", "Quick tools", "Sort with ZOOD",
        ]
        let missing = keys.filter { arabic.localizedString(forKey: $0, value: "§none§", table: nil) == "§none§" }
        say("arabic-missing", "\(missing.count) of \(keys.count) have no Arabic in the built app: \(missing.joined(separator: " | "))")
        XCTAssertTrue(missing.isEmpty)
    }

    // MARK: - Scanning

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

    // MARK: - Large files

    func testALongReport() async throws {
        let clock = ContinuousClock()
        let bytes = manyPages(2000, lines: 40)
        let url = documents.appending(path: "Big.pdf")
        try bytes.write(to: url)
        var model: DocumentModel?
        let load = try await clock.measure {
            let made = try DocumentModel(url: url)
            await made.load()
            model = made
        }
        let opened = try XCTUnwrap(model)
        XCTAssertEqual(opened.state, .ready)
        let turn = try await clock.measure { try await rotate(opened, 0) }
        let find = try await clock.measure { _ = try await opened.search("line 40") }
        let save = try await clock.measure { try await opened.save() }
        say("long-report", "2,000 pages, \(bytes.count / 1_000_000) MB (debug engine, slower than the real app): open \(load), turn a page \(turn), find \(find), save \(save)")
        XCTAssertEqual(rotation(at: url), 90)
        opened.close()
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
