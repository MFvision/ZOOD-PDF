import Foundation
import UniformTypeIdentifiers

/// Files that are neither PDFs nor pictures: Word, Excel, PowerPoint, text,
/// tables, web pages, sound and film. The owner's ask of 2026-12-21: on the
/// phone ZOOD should open more than PDFs. They are shown as they are by the
/// system's own previewer (Quick Look), inside the app, from a copy in the
/// app's temporary folder; the file itself is never changed. PDFs and
/// pictures go to the editor as before.
enum OtherFiles {
    /// What the open panel offers besides PDFs, and what the app says it
    /// opens (`CFBundleDocumentTypes` in project.yml names the same kinds).
    static let types: [UTType] = {
        let named = [
            "org.openxmlformats.wordprocessingml.document",
            "org.openxmlformats.spreadsheetml.sheet",
            "org.openxmlformats.presentationml.presentation",
            "com.microsoft.word.doc",
            "com.microsoft.excel.xls",
            "com.microsoft.powerpoint.ppt",
        ].compactMap { UTType($0) }
        return named + [.plainText, .rtf, .commaSeparatedText, .html, .audio, .movie]
    }()

    /// Whether a file goes to the editor (a PDF, a picture, or a file whose
    /// name does not say what it is: the editor reads it and says so if it
    /// cannot) rather than to the previewer.
    nonisolated static func opensInEditor(_ url: URL) -> Bool {
        let ending = url.pathExtension.lowercased()
        if ending.isEmpty || ending == "pdf" { return true }
        guard let type = UTType(filenameExtension: ending), type.isDeclared else { return true }
        return type.conforms(to: .pdf) || type.conforms(to: .image)
    }

    /// The prefix of the folders the copies are kept in, each in its own.
    private static let folderPrefix = "preview-"

    /// A copy of `url` in the app's temporary folder, under its own name, for
    /// the previewer to read. Read in step with anything else using the file
    /// (iCloud, OneDrive), and inside its security scope when it has one.
    nonisolated static func copy(_ url: URL) throws -> URL {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let folder = FileManager.default.temporaryDirectory
            .appending(path: folderPrefix + UUID().uuidString, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let destination = folder.appending(path: url.lastPathComponent)
        var readError: NSError?
        var innerError: (any Error)?
        NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &readError) { readURL in
            do {
                try FileManager.default.copyItem(at: readURL, to: destination)
            } catch {
                innerError = error
            }
        }
        if let error = readError ?? (innerError as NSError?) {
            try? FileManager.default.removeItem(at: folder)
            throw error
        }
        return destination
    }

    /// Removes a copy made by `copy`, with its folder; anything else is left alone.
    nonisolated static func discard(_ copy: URL) {
        let folder = copy.deletingLastPathComponent()
        guard folder.lastPathComponent.hasPrefix(folderPrefix) else { return }
        try? FileManager.default.removeItem(at: folder)
    }
}
