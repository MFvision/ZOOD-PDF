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

    func resolveURL() -> URL? {
        var stale = false
        return try? URL(resolvingBookmarkData: bookmark, bookmarkDataIsStale: &stale)
    }
}

/// A window's changes not saved, kept on disk while the window is out of
/// sight. Nothing asks before an iPad window is closed (it is swiped away),
/// and iOS may put a window away to free memory. Either way the copy goes
/// to My documents as "… (recovered)": when the window goes, or the next
/// time the app starts.
final class WindowRecovery: Sendable {
    private let folder: URL
    private let documents: URL

    init(in unsavedFolder: URL = LibraryModel.defaultUnsavedFolder,
         documents: URL = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]) {
        self.folder = unsavedFolder
            .appending(path: "\(LibraryModel.launchID)-window-\(UUID().uuidString)", directoryHint: .isDirectory)
        self.documents = documents
    }

    func keep(_ bytes: Data, name: String) {
        drop()
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try? bytes.write(to: folder.appending(path: LibraryModel.copyName(0, name)),
                         options: [.atomic, .completeFileProtectionUnlessOpen])
    }

    /// The window is on screen again: its changes are in memory.
    func drop() {
        if FileManager.default.fileExists(atPath: folder.path) {
            try? FileManager.default.removeItem(at: folder)
        }
    }

    deinit {
        if FileManager.default.fileExists(atPath: folder.path) {
            _ = LibraryModel.recover(from: folder, into: documents)
        }
    }
}

/// The scene a document opens in when dragged out of the Library or
/// opened "in a new window" on iPad: the file, and nothing else.
struct DocumentWindow: View {
    let reference: DocumentReference?
    @State private var model: DocumentModel?
    @State private var failed = false
    @State private var recovery = WindowRecovery()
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
            guard let url = reference?.resolveURL(), let opened = try? DocumentModel(url: url) else {
                failed = true
                return
            }
            model = opened
        }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .background:
                guard let model else { break }
                // Pen strokes still on the canvas are part of it first.
                if let editor = model.screen.editor, editor.hasUncommittedInk {
                    let background = UIApplication.shared.beginBackgroundTask(withName: "Keep pen strokes")
                    let keeper = self.recovery
                    editor.commitInk()
                    Task {
                        await editor.settle()
                        if model.isEdited { keeper.keep(model.bytes, name: model.name) }
                        UIApplication.shared.endBackgroundTask(background)
                    }
                } else if model.isEdited {
                    recovery.keep(model.bytes, name: model.name)
                }
            case .active:
                recovery.drop()
            default:
                break
            }
        }
    }
}
