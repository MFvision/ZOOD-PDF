@testable import PDFEditor
import ImageIO
import PDFKit
import UniformTypeIdentifiers
import WarraqCore
import XCTest

/// The faults found in the page tools on 2026-12-31: pages, files or an order
/// lost, and nothing said. In `BatchTests`, which GitHub's Mac runs.
extension BatchTests {
    private static let threePages = "chrome-notonaskh-justified-3pages"
    private static let invoice = "coretext-sfarabic-mixed-invoice"
    private static let form = "acroform-pdflib-arabic-fields"

    private func place() throws -> URL {
        let folder = try PartB.folder()
        addTeardownBlock { try? FileManager.default.removeItem(at: folder) }
        return folder
    }

    /// A document of `count` pages, "Page 1", "Page 2", …
    private func numbered(_ count: Int) -> Data {
        UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 595, height: 842)).pdfData { context in
            for page in 1...count {
                context.beginPage()
                ("Page \(page)" as NSString).draw(at: CGPoint(x: 60, y: 60), withAttributes: [.font: UIFont.systemFont(ofSize: 14)])
            }
        }
    }

    private func settle(_ model: PagesModel, _ what: String = "") async throws {
        let deadline = Date(timeIntervalSinceNow: 60)
        while model.working, Date() < deadline { try await Task.sleep(for: .milliseconds(30)) }
        XCTAssertFalse(model.working, "finished \(what)")
    }

    private func start(of model: DocumentModel, page: Int) async -> String {
        String((await model.text(ofPage: page) ?? "").prefix(60))
    }

    // MARK: - Organize

    func testWhereAPageIsAfterAChange() {
        XCTAssertEqual(PageChange.inserted(at: 1, count: 2).page(0), 0)
        XCTAssertEqual(PageChange.inserted(at: 1, count: 2).page(1), 3)
        XCTAssertEqual(PageChange.inserted(at: 1, count: 2).place(1), 3, "what goes in next comes after")
        XCTAssertEqual(PageChange.removed([1, 3]).page(4), 2)
        XCTAssertNil(PageChange.removed([1, 3]).page(3))
        XCTAssertEqual(PageChange.removed([1, 3]).place(4), 2)
        XCTAssertEqual(PageChange.reordered([2, 0, 1]).page(2), 0)
        XCTAssertEqual(PageChange.reordered([2, 0, 1]).place(1), 2, "still after the page it was after")
        XCTAssertEqual(PageChange.reordered([2, 0, 1]).place(3), 3, "the end is the end")
    }

    func testTheChosenPagesStayChosenWhenPagesAreAddedOrTakenAway() async throws {
        let model = try await PartB.loadedModel(Self.threePages, in: place())
        let pages = PagesModel(model: model)
        let undo = UndoManager()
        pages.undoManager = undo
        let third = await start(of: model, page: 2)
        pages.selection = [2]
        pages.insertBlank(after: 0)
        try await settle(pages)
        XCTAssertEqual(pages.selection, [3])
        let chosen = await start(of: model, page: 3)
        XCTAssertEqual(chosen, third)

        // A page before it deleted from its own menu.
        pages.delete([1])
        try await settle(pages)
        XCTAssertEqual(pages.selection, [2])

        // Undo puts pages back where this cannot follow: nothing stays chosen.
        undo.undo()
        pages.noticeOtherChanges()
        XCTAssertTrue(pages.selection.isEmpty)
        model.close()
    }

    /// Asked for while the page before it was still going in: the page the
    /// person chose goes, not the one that is in its place by then.
    func testDeleteAskedForDuringAnInsertTakesTheRightPage() async throws {
        let model = try await PartB.loadedModel(Self.threePages, in: place())
        let pages = PagesModel(model: model)
        let first = await start(of: model, page: 0)
        let second = await start(of: model, page: 1)
        pages.insertBlank(after: 0)
        pages.delete([2])
        try await settle(pages)
        XCTAssertNil(pages.error)
        XCTAssertEqual(model.pageCount, 3)
        let now = [await start(of: model, page: 0), await start(of: model, page: 2)]
        XCTAssertEqual(now, [first, second])
        model.close()
    }

    func testMergedFilesKeepTheirOrderTheProtectedOneToo() async throws {
        let model = try await PartB.loadedModel(Self.invoice, in: place())
        let pages = PagesModel(model: model)
        let locked = try PartB.fixture("variant-encrypted-aes256")
        let plain = pages.pageCount
        pages.bring([
            .init(name: "locked.pdf", bytes: locked),
            .init(name: "gone.pdf", bytes: nil),
            .init(name: "chapters.pdf", bytes: try PartB.fixture(Self.threePages)),
        ], to: .end)
        // The password: wrong once, then right.
        for (typed, wrong) in [("not it", false), (Self.password, true)] {
            let deadline = Date(timeIntervalSinceNow: 20)
            while pages.question == nil, Date() < deadline { try await Task.sleep(for: .milliseconds(30)) }
            XCTAssertEqual(pages.question, .init(name: "locked.pdf", wrong: wrong))
            pages.answer(typed)
        }
        try await settle(pages)
        let lockedCount = try await Core.open(bytes: locked, password: Self.password).pageCount
        XCTAssertEqual(model.pageCount, plain + lockedCount + 3)
        let chapter = await start(of: model, page: plain + lockedCount)
        XCTAssertTrue(chapter.contains("الفصل"), chapter)
        XCTAssertTrue("\(String(describing: pages.error))".contains("gone.pdf"), "the file that could not be read is named")
        model.close()
    }

    func testReplacingWithAProtectedFileReplacesAndLeavingItOutChangesNothing() async throws {
        let model = try await PartB.loadedModel(Self.threePages, in: place())
        let pages = PagesModel(model: model)
        // The second page: the protected file begins with this file's own first page, word for word.
        let second = await start(of: model, page: 1)
        let locked = try PartB.fixture("variant-encrypted-aes256")
        for typed in [nil, Self.password] {
            pages.bring([.init(name: "locked.pdf", bytes: locked)], to: .inPlaceOf(1))
            let deadline = Date(timeIntervalSinceNow: 20)
            while pages.question == nil, Date() < deadline { try await Task.sleep(for: .milliseconds(30)) }
            pages.answer(typed)
            try await settle(pages)
            let now = await start(of: model, page: 1)
            XCTAssertEqual(now == second, typed == nil)
            if typed == nil { XCTAssertEqual(model.pageCount, 3) }
        }
        let lockedCount = try await Core.open(bytes: locked, password: Self.password).pageCount
        XCTAssertEqual(model.pageCount, 2 + lockedCount)
        model.close()
    }

    func testAPhotoFromTheIPhonesOwnCameraIsAdded() async throws {
        let model = try await PartB.loadedModel(Self.invoice, in: place())
        let pages = PagesModel(model: model)
        let count = pages.pageCount
        let heic = try XCTUnwrap(PartB.picture(width: 300, height: 400).heicData())
        pages.insert(pictures: [heic], at: 0)
        try await settle(pages)
        XCTAssertNil(pages.error)
        XCTAssertEqual(pages.pageCount, count + 1)
        pages.insert(pictures: [heic], unreadable: 1, at: 0)
        try await settle(pages)
        XCTAssertEqual(pages.pageCount, count + 2)
        XCTAssertNotNil(pages.note, "one of the two chosen could not be fetched, and it is said")
        model.close()
    }

    func testTakingOutManyPagesMakesAFile() async throws {
        let url = try place().appending(path: "Long.pdf")
        try numbered(120).write(to: url)
        let model = try DocumentModel(url: url)
        await model.load()
        let pages = PagesModel(model: model)
        pages.extract(Array(0..<120))
        try await settle(pages)
        XCTAssertNil(pages.error)
        XCTAssertEqual(pages.produced.map(\.lastPathComponent), ["Long – pages 1-120.pdf"])
        // Every other page: too many to list, so how many.
        pages.extract(Array(stride(from: 0, to: 120, by: 2)))
        try await settle(pages)
        let made = try XCTUnwrap(pages.produced.first)
        XCTAssertTrue(made.lastPathComponent.contains("60"), made.lastPathComponent)
        XCTAssertEqual(PDFDocument(url: made)?.pageCount, 60)
        model.close()
    }

    func testNamesFitTheDevice() {
        XCTAssertEqual(FileNames.pageList([0, 1, 2, 4]), "1-3,5")
        XCTAssertEqual(FileNames.pageList([2, 0]), "3,1", "in the order asked")
        XCTAssertNil(FileNames.pageList(Array(stride(from: 0, to: 120, by: 2))))
        let long = String(repeating: "عقد ", count: 60)
        let name = FileNames.fitting(long, suffix: " – 7", ext: "pdf")
        XCTAssertLessThanOrEqual(name.utf8.count, FileNames.maxBytes)
        XCTAssertTrue(name.hasPrefix("عقد عقد") && name.hasSuffix(" – 7.pdf"), name)
        XCTAssertEqual(FileNames.fitting("Lease", ext: "pdf"), "Lease.pdf")
        XCTAssertEqual(FileNames.fitting("Lease", suffix: " 2", ext: ""), "Lease 2")
    }

    // MARK: - Quick tools

    func testQuickSplitGivesEveryPage() async throws {
        let long = String(repeating: "تقرير ", count: 24)
        let result = try await QuickRunner.run(.split, QuickRunner.Input(name: long, bytes: numbered(305)))
        XCTAssertEqual(result.files.count, 305)
        XCTAssertEqual(Set(result.files.map(\.lastPathComponent)).count, 305)
        let last = try XCTUnwrap(result.files.last)
        XCTAssertEqual(PDFDocument(url: last)?.string?.contains("Page 305"), true)
    }

    // MARK: - Combine

    /// What can be read is joined, and each file left out is named.
    func testCombiningNamesTheFilesItCannotUse() async throws {
        let good = try PartB.fixture(Self.invoice)
        let locked = try PartB.fixture("variant-encrypted-aes256")
        let one = try XCTUnwrap(PDFDocument(data: good)).pageCount
        let made = try await PDFMaker.make(fromFiles: [
            ("a.pdf", good), ("contract.pdf", Data("%PDF-1.7 not really".utf8)), ("note.jpg", Data("text".utf8)),
            ("locked.pdf", locked), ("b.pdf", good),
        ])
        XCTAssertEqual(Set(made.unreadable), ["contract.pdf", "note.jpg"])
        XCTAssertEqual(made.locked, ["locked.pdf"])
        XCTAssertEqual(PDFDocument(data: made.bytes)?.pageCount, 2 * one)
        let note = try XCTUnwrap(made.note)
        for name in ["contract.pdf", "note.jpg", "locked.pdf"] { XCTAssertTrue(note.contains(name), note) }
        // Alone, a protected file is kept as it is.
        let alone = try await PDFMaker.make(fromFiles: [("locked.pdf", locked)])
        XCTAssertEqual(alone.bytes, locked)
        XCTAssertNil(alone.note)
    }

    /// With one file left to join, it used to be handed back unopened: a
    /// damaged PDF came out as the combined file, and only the other was named.
    func testCombiningFilesOfWhichNoneCanBeReadIsRefusedAndNamesEach() async throws {
        let bad = ("contract.pdf", Data("%PDF-1.7 not really".utf8))
        let note = ("note.jpg", Data("text".utf8))
        let locked = ("locked.pdf", try PartB.fixture("variant-encrypted-aes256"))
        for files in [[bad, note], [bad], [note, locked]] {
            do {
                _ = try await PDFMaker.make(fromFiles: files)
                XCTFail("a PDF was made of \(files.map(\.0))")
            } catch let refused as PDFMaker.NothingToAdd {
                let said = try XCTUnwrap(refused.errorDescription)
                for (name, _) in files { XCTAssertTrue(said.contains(name), "\(name) in: \(said)") }
            }
        }
        // One that can be read is still made, and the damaged one beside it named.
        let good = try PartB.fixture(Self.invoice)
        let made = try await PDFMaker.make(fromFiles: [bad, ("a.pdf", good)])
        XCTAssertEqual(made.unreadable, ["contract.pdf"])
        XCTAssertEqual(PDFDocument(data: made.bytes)?.pageCount, PDFDocument(data: good)?.pageCount)
    }

    func testAScanOfSeveralPagesInOneTIFFGivesEveryPage() async throws {
        let tiff = NSMutableData()
        let destination = try XCTUnwrap(CGImageDestinationCreateWithData(tiff, UTType.tiff.identifier as CFString, 3, nil))
        for _ in 0..<3 { CGImageDestinationAddImage(destination, try XCTUnwrap(PartB.picture(width: 200, height: 300).cgImage), nil) }
        XCTAssertTrue(CGImageDestinationFinalize(destination))
        let made = try await PDFMaker.make(fromFiles: [("scan.tiff", tiff as Data)])
        XCTAssertEqual(PDFDocument(data: made.bytes)?.pageCount, 3)
        XCTAssertNil(made.note)
    }

    // MARK: - A PDF from another file

    private func words(of pdf: Data) async throws -> String {
        let core = try await Core.open(bytes: pdf)
        var out = ""
        for page in 0..<(await core.pageCount) { out += try await core.extractText(page: page) + "\n" }
        await core.close()
        return out.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    func testATextFileMadeAPDFReadsBackSavedByAnIPhoneOrAnOlderWindows() async throws {
        let folder = try place()
        let words = "مرحبا بكم في زود"
        let windows = String.Encoding(rawValue: CFStringConvertEncodingToNSStringEncoding(CFStringEncoding(CFStringEncodings.windowsArabic.rawValue)))
        for (name, encoding) in [("plain.txt", String.Encoding.utf8), ("windows.txt", windows), ("unicode.log", .utf16)] {
            let file = folder.appending(path: name)
            try XCTUnwrap(words.data(using: encoding)).write(to: file)
            let read = try await self.words(of: try await MakePDF.pdf(from: file))
            XCTAssertTrue(read.contains(words), "\(name): \(read)")
        }
        let junk = folder.appending(path: "junk.txt")
        try Data([0, 1, 2, 3]).write(to: junk)
        do {
            _ = try await MakePDF.pdf(from: junk)
            XCTFail("what is not text is refused")
        } catch {}
    }

    func testAWordFileMadeAPDFReadsBack() async throws {
        let letter = try XCTUnwrap(Bundle(for: BatchTests.self).url(forResource: "letter-ar", withExtension: "docx"))
        let made = try await MakePDF.made(from: letter)
        let read = try await words(of: made.bytes)
        for part in ["شركة الأفق للتطوير العقاري", "INV-C01136/2026", "45,250.00"] {
            XCTAssertTrue(read.contains(part), "\(part) in: \(read.prefix(300))")
        }
        XCTAssertEqual(made.letters, 0)
        print("BREAK word-to-pdf: \(PDFDocument(data: made.bytes)?.pageCount ?? 0) pages: \(read.prefix(120))")
    }

    /// Office's formats of before 2007, and RTF. Until 2026-12-31 they looked
    /// right and read back wrong ("ا6وقع" for "الموقع", "ووتتححتتهه" for
    /// "وتحته"), and an .xls gave its first sheet alone.
    func testOldOfficeFilesMadePDFsReadBack() async throws {
        let cases: [(name: String, ending: String, says: [String])] = [
            ("report-ar", "doc", ["التقرير السنوي", "مكتبة", "مقدمة", "وتحته خط", "وملوّن", "الموقع", "البند الأول", "المبيعات", "السعر الكمية الصنف", "المجموع", "لأن قسمها"]),
            ("report-ar", "rtf", ["التقرير السنوي", "مكتبة", "مقدمة", "وتحته خط", "وملوّن", "الموقع", "البند الأول", "المبيعات", "السعر الكمية الصنف", "المجموع", "لأن قسمها"]),
            ("budget-ar", "xls", ["الميزانية", "الرواتب", "125,000.50", "المجموع", "Summary"]),
            ("slides-ar", "ppt", ["أرقام الربع", "المبيعات", "المدينة", "ملاحظة مهمة"]),
        ]
        for one in cases {
            let source = try XCTUnwrap(Bundle(for: BatchTests.self).url(forResource: one.name, withExtension: one.ending), "\(one.name).\(one.ending)")
            try await assertReadsBack(source, says: one.says)
        }
    }

    /// Sakkal Majalla is in half the letters written on Windows here, and on no iPhone.
    func testAnOldFileInAFaceThisDeviceLacksReadsBack() async throws {
        let source = try XCTUnwrap(Bundle(for: BatchTests.self).url(forResource: "report-ar", withExtension: "rtf"))
        let words = try String(contentsOf: source, encoding: .isoLatin1)
        XCTAssertTrue(words.contains("Times New Roman"))
        let file = try place().appending(path: "majalla.rtf")
        try words.replacingOccurrences(of: "Times New Roman", with: "Sakkal Majalla").write(to: file, atomically: true, encoding: .isoLatin1)
        try await assertReadsBack(file, says: ["التقرير السنوي", "مكتبة", "مقدمة", "الموقع", "البند الأول"])
    }

    private func assertReadsBack(_ source: URL, says: [String]) async throws {
        let made = try await MakePDF.made(from: source)
        let read = try await words(of: made.bytes)
        let name = source.lastPathComponent
        print("BREAK old-office \(name): \(PDFDocument(data: made.bytes)?.pageCount ?? 0) pages, unread \(made.unread), first sheet only \(made.firstSheetOnly): \(read.prefix(700))")
        let missing = says.filter { !read.contains($0) }
        XCTAssertEqual(missing, [], name)
        // A page break or a picture's place is no letter.
        XCTAssertFalse(read.contains("\u{FFFD}"), name)
        XCTAssertEqual(made.unread, 0, name)
        XCTAssertFalse(made.firstSheetOnly, name)
        if !missing.isEmpty || made.unread > 0 || read.contains("\u{FFFD}") {
            // The file itself, to be looked into where there is no Mac: a line of the log holds a thousand letters.
            let all = Array(made.bytes.base64EncodedString().utf8)
            for from in stride(from: 0, to: min(all.count, 400_000), by: 900) {
                print("BREAK old-office-file \(name) \(from / 900): \(String(decoding: all[from..<min(from + 900, all.count)], as: UTF8.self))")
            }
        }
    }

    /// The face a document names, where this device has it.
    func testAFaceOfThisDeviceIsUsedAndOneItLacksIsNot() async throws {
        let arial = OfficeFonts.installed(family: "Arial", text: "Invoice فاتورة 2026")
        print("BREAK installed-face: Arial \(arial?.count ?? 0) bytes")
        if let arial { XCTAssertNotNil(CGDataProvider(data: arial as CFData).flatMap(CGFont.init), "a font file the system reads") }
        XCTAssertNil(OfficeFonts.installed(family: "No Such Face", text: "Invoice"))
        XCTAssertEqual(OfficeFonts.bundled().map(\.name), ["Amiri", "Cairo", "Inter", "NotoSansSymbols2"])
        let data = OfficeFonts.file(of: ["glyf": Data([1, 2, 3]), "OS/2": Data(count: 4)])
        XCTAssertEqual(data.count, 12 + 32 + 4 + 4)
        XCTAssertEqual(data[12..<16], Data("OS/2".utf8), "tables in the order of their tags")
    }

    // MARK: - Sort with ZOOD

    func testSortNeverPutsAsideAFileThatIsInNoDocument() async throws {
        let folder = try place()
        let documents = folder.appending(path: "Documents", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: documents, withIntermediateDirectories: true)
        let library = LibraryModel(store: RecentsStore(fileURL: folder.appending(path: "recents.json")), documentsFolder: documents,
                                   indexURL: folder.appending(path: "index/library.wlx"))
        let (one, two, long) = (documents.appending(path: "scan 1.pdf"), documents.appending(path: "scan 2.pdf"), documents.appending(path: "Pack.pdf"))
        try PartB.fixture(Self.invoice).write(to: one)
        try Data("not a pdf".utf8).write(to: two)
        try numbered(60).write(to: long)

        let joined = await SortRun.apply([.merge(files: [one, two], name: "scan")], in: library)
        XCTAssertEqual(joined.left, ["scan 1.pdf", "scan 2.pdf"])
        XCTAssertTrue(FileManager.default.fileExists(atPath: one.path) && FileManager.default.fileExists(atPath: two.path))

        // Only the first pages were read; the parts still hold every page.
        let file = SortPlan.File(url: long, pages: ["Page 1 of 20", "words", "Page 1 of 58"], pageCount: 60)
        let split = try XCTUnwrap(SortPlan.suggestions(for: [file]).first { if case .split = $0 { true } else { false } })
        let parted = await SortRun.apply([split], in: library)
        XCTAssertEqual(parted.left, [])
        XCTAssertEqual(parted.made.compactMap { PDFDocument(url: $0)?.pageCount }, [2, 58])
    }

    private static let password = "warraq"
}
