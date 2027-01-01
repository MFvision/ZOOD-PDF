@testable import PDFEditor
import WarraqCore
import XCTest

/// A file made from a protected one opens without its password, and nothing
/// said so (L26): a person sent the pages of a protected contract on,
/// believing they were still protected. It is said wherever a file is made,
/// and never of a file that opens for everybody.
@MainActor
final class OpensWithoutTests: XCTestCase {
    private static let locked = "variant-encrypted-aes256"
    private static let everybody = "variant-encrypted-aes256-owner-only"
    private static let threePages = "chrome-notonaskh-justified-3pages"
    private static let password = "warraq"

    private func place() throws -> URL {
        let folder = try PartB.folder()
        addTeardownBlock { try? FileManager.default.removeItem(at: folder) }
        return folder
    }

    private func settle(_ pages: PagesModel) async throws {
        let deadline = Date(timeIntervalSinceNow: 60)
        while pages.working, Date() < deadline { try await Task.sleep(for: .milliseconds(30)) }
        XCTAssertFalse(pages.working)
    }

    private func answer(_ pages: PagesModel, _ typed: String?) async throws {
        let deadline = Date(timeIntervalSinceNow: 20)
        while pages.question == nil, Date() < deadline { try await Task.sleep(for: .milliseconds(30)) }
        XCTAssertNotNil(pages.question, "it asks for the password")
        pages.answer(typed)
    }

    private func opensForEverybody(_ url: URL) async throws -> Bool {
        do {
            await (try await Core.open(bytes: Data(contentsOf: url))).close()
            return true
        } catch CoreError.password {
            return false
        }
    }

    // MARK: - Quick tools

    private func quick(_ tool: QuickTool, _ file: String, password: String? = nil) async throws -> QuickResult {
        try await QuickRunner.run(tool, .init(name: "Lease", bytes: PartB.fixture(file), password: password, pages: "1", newPassword: "4321"))
    }

    func testAQuickToolSaysWhenItsFilesOpenWithoutThePassword() async throws {
        for tool in [QuickTool.word, .excel, .powerPoint, .text, .jpg, .split, .keepPages] {
            let made = try await quick(tool, Self.locked, password: Self.password)
            XCTAssertTrue(made.note?.contains("Lease") == true, "\(tool): \(made.note ?? "nothing said")")
        }
        // What was said before is still said.
        let split = try await quick(.split, Self.locked, password: Self.password)
        XCTAssertTrue(split.note?.contains("3") == true, split.note ?? "")
        for file in split.files {
            let open = try await opensForEverybody(file)
            XCTAssertTrue(open, "it is true of \(file.lastPathComponent)")
        }
    }

    func testAQuickToolSaysNothingOfAFileThatKeepsItsPasswordOrNeverAskedForOne() async throws {
        for tool in [QuickTool.rotate, .deletePages, .protect] {
            let made = try await quick(tool, Self.locked, password: Self.password)
            XCTAssertNil(made.note, "\(tool)")
            let open = try await opensForEverybody(XCTUnwrap(made.files.first))
            XCTAssertFalse(open, "\(tool) keeps a password on the file")
        }
        // Taking the password off is what was asked for.
        let unlocked = try await quick(.unlock, Self.locked, password: Self.password)
        XCTAssertNil(unlocked.note)
        for file in [Self.threePages, Self.everybody] {
            for tool in [QuickTool.text, .keepPages] {
                let made = try await quick(tool, file)
                XCTAssertNil(made.note, "\(tool) of \(file)")
            }
        }
    }

    // MARK: - Batch

    private func batch(_ steps: [BatchStep], _ file: String) async throws -> (bare: Bool, opens: Bool) {
        let folder = try place()
        let url = folder.appending(path: "\(file).pdf")
        try PartB.fixture(file).write(to: url)
        let run = BatchRun()
        run.add([url])
        run.start(.init(steps: steps, password: Self.password, openPassword: "4321", ownerPassword: nil,
                        outputFolder: folder.appending(path: "out", directoryHint: .isDirectory), suffix: "processed",
                        languages: ["ar", "en"], locale: Locale(identifier: "en")))
        await run.finish()
        let input = try XCTUnwrap(run.inputs.first)
        guard case let .done(made) = run.state(of: input) else {
            XCTFail("done: \(run.state(of: input))")
            return (false, false)
        }
        var opens = true
        if made.pathExtension == "pdf" { opens = try await opensForEverybody(made) }
        return (run.bare.contains(input.id), opens)
    }

    func testABatchKnowsWhichResultsOpenWithoutThePassword() async throws {
        var extract = BatchStep(kind: .extractPages)
        extract.pages = "1-2"
        var turn = BatchStep(kind: .rotate)
        turn.quarterTurns = 1
        var text = BatchStep(kind: .export)
        text.exportFormat = .text
        let protect = BatchStep(kind: .protect)

        for steps in [[extract], [extract, turn], [turn, extract], [text]] {
            let made = try await batch(steps, Self.locked)
            XCTAssertTrue(made.bare && made.opens, "\(steps.map(\.kind)): \(made)")
        }
        for steps in [[turn], [extract, protect]] {
            let made = try await batch(steps, Self.locked)
            XCTAssertFalse(made.bare || made.opens, "\(steps.map(\.kind)): \(made)")
        }
        for file in [Self.threePages, Self.everybody] {
            let made = try await batch([extract], file)
            XCTAssertFalse(made.bare, file)
        }
    }

    // MARK: - The pages of an open document

    func testPagesTakenOutOfAProtectedDocumentAreSaidToOpenWithoutItsPassword() async throws {
        let model = try await PartB.loadedModel(Self.locked, in: place(), password: Self.password)
        let pages = PagesModel(model: model)
        pages.extract([0])
        try await settle(pages)
        let taken = try await opensForEverybody(XCTUnwrap(pages.produced.first))
        XCTAssertTrue(taken)
        XCTAssertTrue(pages.producedOpenBare)
        pages.produced = []
        pages.split(every: 1)
        try await settle(pages)
        XCTAssertEqual(pages.produced.count, 3)
        XCTAssertTrue(pages.producedOpenBare)
        model.close()

        for file in [Self.threePages, Self.everybody] {
            let open = try await PartB.loadedModel(file, in: place())
            let pages = PagesModel(model: open)
            pages.extract([0])
            try await settle(pages)
            XCTAssertEqual(pages.produced.count, 1)
            XCTAssertFalse(pages.producedOpenBare, file)
            open.close()
        }
    }

    func testPagesOfAProtectedFilePutIntoAnOpenOneAreNamed() async throws {
        let locked = try PartB.fixture(Self.locked)
        let model = try await PartB.loadedModel(Self.threePages, in: place())
        let pages = PagesModel(model: model)
        // Left out: nothing of it is in the document.
        pages.bring([.init(name: "left.pdf", bytes: locked)], to: .end)
        try await answer(pages, nil)
        try await settle(pages)
        XCTAssertEqual(pages.insertedFrom, [])
        // Of three files, the two that ask for a password.
        pages.bring([.init(name: "one.pdf", bytes: locked), .init(name: "open.pdf", bytes: try PartB.fixture(Self.everybody)),
                     .init(name: "two.pdf", bytes: locked)], to: .end)
        for _ in 0..<2 {
            try await answer(pages, Self.password)
            try await Task.sleep(for: .milliseconds(100))
        }
        try await settle(pages)
        XCTAssertNil(pages.error)
        XCTAssertEqual(pages.insertedFrom, ["one.pdf", "two.pdf"])
        // In the place of a page as well.
        pages.insertedFrom = []
        pages.bring([.init(name: "three.pdf", bytes: locked)], to: .inPlaceOf(0))
        try await answer(pages, Self.password)
        try await settle(pages)
        XCTAssertEqual(pages.insertedFrom, ["three.pdf"])
        model.close()
    }

    func testPagesPutIntoADocumentThatAsksForAPasswordAreNotNamed() async throws {
        let model = try await PartB.loadedModel(Self.locked, in: place(), password: Self.password)
        let pages = PagesModel(model: model)
        pages.bring([.init(name: "one.pdf", bytes: try PartB.fixture(Self.locked))], to: .end)
        try await answer(pages, Self.password)
        try await settle(pages)
        XCTAssertEqual(model.pageCount, 6)
        XCTAssertEqual(pages.insertedFrom, [])
        model.close()
    }
}
