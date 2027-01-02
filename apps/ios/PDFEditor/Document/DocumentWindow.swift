import SwiftUI
import UniformTypeIdentifiers

/// A document named for a window of its own: a bookmark to the file (which
/// keeps the access a file chosen in Files granted) and its name for the
/// window's title. Codable, so the scene comes back after a relaunch;
/// Transferable, so a document dragged out of the Library and dropped at
/// the screen's edge opens in a new window on iPad.
struct DocumentReference: Codable, Hashable, Transferable {
    static var transferRepresentation: some TransferRepresentation {
        CodableRepresentation(contentType: .warraqDocumentReference)
    }

    let bookmark: Data
    let name: String

    /// Goes to the disk, so it is made when the person asks for the window,
    /// never while a list draws: each row of Home made one each time it was
    /// drawn, and that held the screen (sampled on the iPad, 2026-12-31).
    /// For a file that is gone the bookmark is empty, and the window says it
    /// cannot be opened.
    init(url: URL) {
        bookmark = (try? url.bookmarkData(options: .minimalBookmark)) ?? Data()
        name = url.deletingPathExtension().lastPathComponent
    }

    /// A recent document: by the bookmark it has, and nobody is asked.
    init(_ recent: RecentDocument) {
        bookmark = recent.bookmark
        name = recent.name
    }

    func resolveURL() -> URL? {
        var stale = false
        return try? URL(resolvingBookmarkData: bookmark, bookmarkDataIsStale: &stale)
    }
}

/// Where a window's changes not saved are kept on disk (`UnsavedCopies`).
/// Nothing asks before an iPad window is closed (it is swiped away), and iOS
/// may put a window away to free memory. Either way the copy goes to My
/// documents as "… (recovered)": when the window goes, or the next time the
/// app starts.
final class WindowRecovery: Sendable {
    let folder: URL
    private let documents: URL

    init(in unsavedFolder: URL = LibraryModel.defaultUnsavedFolder,
         documents: URL = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]) {
        self.folder = unsavedFolder
            .appending(path: "\(LibraryModel.launchID)-window-\(UUID().uuidString)", directoryHint: .isDirectory)
        self.documents = documents
    }

    deinit {
        if FileManager.default.fileExists(atPath: folder.path) {
            let kept = LibraryModel.broughtBack(from: folder, into: documents)
            guard !kept.isEmpty else { return }
            DispatchQueue.main.async {
                NotificationCenter.default.post(name: LibraryModel.keptFromAWindow, object: kept)
            }
        }
    }
}

/// The scene a document opens in when dragged out of the Library or
/// opened "in a new window" on iPad: the file, and nothing else.
struct DocumentWindow: View {
    let reference: DocumentReference?
    @State private var model: DocumentModel?
    @State private var failed = false
    /// What of a picture's pages could not be shown.
    @State private var note: String?
    @State private var recovery = WindowRecovery()
    @State private var copies: UnsavedCopies?
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        NavigationStack {
            if let model {
                DocumentView(model: model)
            } else if failed {
                EmptyState(symbol: "doc.questionmark", title: "Cannot open this file", message: "This file is no longer where it was.")
                    .background(Surface.underPage)
            } else {
                ProgressView("Opening…")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Surface.underPage)
            }
        }
        .task(id: reference) {
            model?.close()
            model = nil
            // Asked away from the main thread: a drive may take its time to answer.
            let asked = reference
            let place = await Task.detached(priority: .userInitiated) { asked?.resolveURL() }.value
            guard let url = place, let (opened, said) = try? await Self.document(at: url) else {
                failed = !Task.isCancelled
                return
            }
            guard !Task.isCancelled else { return opened.close() }
            note = said
            let copies = UnsavedCopies(folder: recovery.folder) { [weak opened] in [opened].compactMap { $0 } }
            opened.onChange = { [weak copies] in copies?.update() }
            self.copies = copies
            model = opened
        }
        .alert("Could not open", isPresented: Binding(get: { note != nil }, set: { if !$0 { note = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(verbatim: note ?? "")
        }
        .onChange(of: scenePhase) { _, phase in
            guard phase == .background, let model else { return }
            // Pen strokes still on the canvas, and words typed on the page,
            // are part of it first.
            if model.screen.editor?.hasUncommittedInk == true || model.typing.mayHaveTyped {
                let editor = model.screen.editor
                let background = UIApplication.shared.beginBackgroundTask(withName: "Keep pen strokes")
                editor?.commitInk()
                Task {
                    await editor?.settle()
                    await model.typing.keep()
                    copies?.writeNow()
                    UIApplication.shared.endBackgroundTask(background)
                }
            }
            copies?.writeNow()
        }
    }

    /// A file as its window shows it, and what was left out of it. A picture
    /// opens as a PDF made from it, as it does in the Library: Home lists the
    /// pictures of a chosen folder with "Open in New Window" in their menu,
    /// and the window said that the file could not be opened (2027-01-02).
    /// Either kind is read away from the main thread: iCloud or OneDrive may
    /// have to fetch it first, and every window would stand still meanwhile.
    static func document(at url: URL) async throws -> (model: DocumentModel, note: String?) {
        guard LibraryFileKind(url: url) == .image else { return (try await DocumentModel.reading(url), nil) }
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let folder = await Task.detached(priority: .userInitiated) { ChosenFolder.current() }.value
        let bytes = try await ChosenFolder.bytes(of: url, in: folder)
        let made = try await PDFMaker.make(fromFiles: [(url.lastPathComponent, bytes)])
        return (DocumentModel(bytes: made.bytes, name: url.deletingPathExtension().lastPathComponent), made.note)
    }
}
