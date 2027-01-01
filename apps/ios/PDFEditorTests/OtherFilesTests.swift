@testable import PDFEditor
import UniformTypeIdentifiers
import XCTest

/// Files that are not PDFs (the owner's ask of 2026-12-21): which go to the
/// editor and which are shown as they are, and the copy the previewer reads.
final class OtherFilesTests: XCTestCase {
    private func file(_ name: String) -> URL {
        URL(filePath: "/tmp/\(name)")
    }

    func testPDFsAndPicturesStillGoToTheEditor() {
        XCTAssertTrue(OtherFiles.opensInEditor(file("عقد.pdf")))
        XCTAssertTrue(OtherFiles.opensInEditor(file("SCAN.PDF")))
        XCTAssertTrue(OtherFiles.opensInEditor(file("photo.jpg")))
        XCTAssertTrue(OtherFiles.opensInEditor(file("photo.heic")))
        // A name that does not say what the file is: the editor reads it and
        // says so if it is no PDF, as it always did.
        XCTAssertTrue(OtherFiles.opensInEditor(file("document")))
        XCTAssertTrue(OtherFiles.opensInEditor(file("thing.zzunknownzz")))
    }

    func testOfficeFilesTextSoundAndFilmAreShownAsTheyAre() {
        for name in ["خطاب.docx", "budget.xlsx", "slides.pptx", "old.doc", "notes.txt", "table.csv", "page.html", "voice.m4a", "clip.mp4"] {
            XCTAssertFalse(OtherFiles.opensInEditor(file(name)), name)
        }
    }

    func testTheOpenPanelOffersTheOfficeKinds() {
        let names = Set(OtherFiles.types.map(\.identifier))
        for needed in ["org.openxmlformats.wordprocessingml.document", "org.openxmlformats.spreadsheetml.sheet", "org.openxmlformats.presentationml.presentation", "public.plain-text"] {
            XCTAssertTrue(names.contains(needed), needed)
        }
        XCTAssertFalse(names.contains(UTType.pdf.identifier), "PDFs are the editor's")
    }

    func testThePreviewerReadsACopyAndTheCopyGoesAfterwards() throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "other-files-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let original = folder.appending(path: "ملاحظات.txt")
        try Data("مرحبا".utf8).write(to: original)

        let copy = try OtherFiles.copy(original)
        XCTAssertNotEqual(copy, original)
        XCTAssertEqual(copy.lastPathComponent, "ملاحظات.txt", "the previewer shows the file's own name")
        XCTAssertEqual(try Data(contentsOf: copy), Data("مرحبا".utf8))

        OtherFiles.discard(copy)
        XCTAssertFalse(FileManager.default.fileExists(atPath: copy.path))
        // Only a copy is ever removed: the person's own file stays.
        OtherFiles.discard(original)
        XCTAssertTrue(FileManager.default.fileExists(atPath: original.path))
    }
}
