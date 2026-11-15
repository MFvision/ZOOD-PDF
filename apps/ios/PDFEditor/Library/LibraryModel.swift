import Foundation
import Observation
import PDFKit
import SwiftUI
import UIKit
import WidgetKit

/// A PDF in the app's own Documents folder (visible in Files under the
/// app's name), as the grid lists it.
struct LocalDocument: Identifiable, Hashable, Sendable {
    let url: URL
    let name: String
    let size: Int
    let modified: Date

    var id: URL { url }
    /// Its key in the Library's index.
    var key: String { LibrarySource.documents.keyPrefix + url.lastPathComponent }
}

/// A document as the home screen's rows and the Starred section list it,
/// whichever source it came from: its name, where it is, when, and how to
/// find its thumbnail.
struct LibraryItem: Identifiable, Hashable {
    let id: String
    let name: String
    let url: URL?
    let key: String?
    let recentID: UUID?
    let date: Date
    let detail: String?
}

/// What the Library's shell shows and does: the recents list (shared with
/// the widgets), the app's own Documents folder, the folder chosen in
/// Files, the Inbox the share extension fills, the index over all of them,
/// and the document open on screen.
@MainActor @Observable
final class LibraryModel {
    private(set) var recents: [RecentDocument] = []
    private(set) var documents: [LocalDocument] = []
    /// The files of the chosen folder, as listed on the last refresh.
    private(set) var folderFiles: [LibraryFile] = []
    private(set) var chosenFolder: ChosenFolder?
    /// The paths starred on this device.
    private(set) var starred: Set<String> = []
    /// The document on screen, in the detail column or pushed on the stack.
    ///
    /// The one it replaces is let go of here, whichever way it was left
    /// (the back button, the edge swipe, another file arriving): closed when
    /// it has nothing unsaved, and otherwise kept in `leftUnsaved` until the
    /// person has said what becomes of its changes. They used to go without
    /// a word (launch review, 2026-11-15).
    var opened: DocumentModel? {
        didSet {
            guard let left = oldValue, left !== opened else { return }
            if left.isEdited, !discarding {
                leftUnsaved.append(left)
            } else {
                left.close()
            }
        }
    }
    /// Documents left with changes not saved, oldest first: the Library asks
    /// about the first (`resolveUnsaved(save:)`).
    private(set) var leftUnsaved: [DocumentModel] = []
    /// True while a document is closed on purpose with whatever it holds
    /// ("Delete everything").
    @ObservationIgnored private var discarding = false
    /// The thumbnail the open document was opened from, which it zooms out
    /// of and back into; nil when it came from somewhere with no thumbnail.
    var zoomSource: String?
    /// Something that went wrong opening a file, shown once: one of the
    /// app's own messages (a key of the String Catalog), or the system's.
    var error: LocalizedStringKey?
    /// The Library's index and the runs over it, once the index is open.
    private(set) var indexer: LibraryIndexer?
    /// A search asked for from outside (a widget, a Shortcut): the search
    /// field takes it.
    var requestedSearch: String?
    /// A scan asked for from outside (a widget, the control, a Shortcut),
    /// and from the home screen's Scan and Create cards.
    var scanRequested = false
    /// Where the scanner is to begin. "Scan" means the camera, and opens it;
    /// "Create a PDF" means pictures into a PDF, and opens the photo picker —
    /// the camera would be the wrong thing to put in front of that card.
    var scanStart = ScanStart.camera

    let store: RecentsStore
    let searches: SearchesStore
    let stars: StarredStore
    let documentsFolder: URL
    let indexURL: URL

    init(store: RecentsStore = RecentsStore(),
         searches: SearchesStore = SearchesStore(),
         stars: StarredStore = StarredStore(),
         documentsFolder: URL = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0],
         indexURL: URL = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
             .appending(path: "Library/library.wlx")) {
        self.store = store
        self.searches = searches
        self.stars = stars
        self.documentsFolder = documentsFolder
        self.indexURL = indexURL
    }

    // MARK: - Listing

    func refresh() {
        recents = store.load()
        documents = listDocuments()
        starred = stars.load()
        chosenFolder = ChosenFolder.current()
        folderFiles = chosenFolder.map { chosen in
            LibraryListing.files(documentsFolder: documentsFolder, chosen: chosen).filter { $0.source == .folder }
        } ?? []
    }

    private func listDocuments() -> [LocalDocument] {
        let keys: [URLResourceKey] = [.fileSizeKey, .contentModificationDateKey, .isRegularFileKey]
        guard let urls = try? FileManager.default.contentsOfDirectory(at: documentsFolder, includingPropertiesForKeys: keys, options: [.skipsHiddenFiles]) else {
            return []
        }
        return urls
            .filter { $0.pathExtension.lowercased() == "pdf" }
            .compactMap { url -> LocalDocument? in
                guard let values = try? url.resourceValues(forKeys: Set(keys)), values.isRegularFile == true else { return nil }
                return LocalDocument(url: url,
                                     name: url.deletingPathExtension().lastPathComponent,
                                     size: values.fileSize ?? 0,
                                     modified: values.contentModificationDate ?? .distantPast)
            }
            .sorted { $0.modified > $1.modified }
    }

    // MARK: - Items and stars

    func item(_ local: LocalDocument) -> LibraryItem {
        LibraryItem(id: "local:" + local.url.path, name: local.name, url: local.url, key: local.key, recentID: nil,
                    date: local.modified, detail: nil)
    }

    func item(_ file: LibraryFile) -> LibraryItem {
        LibraryItem(id: "folder:" + file.key, name: file.name, url: file.url, key: file.key, recentID: nil,
                    date: Date(timeIntervalSince1970: TimeInterval(file.modified) / 1000), detail: nil)
    }

    func item(_ recent: RecentDocument) -> LibraryItem {
        LibraryItem(id: "recent:" + recent.id.uuidString, name: recent.name, url: recent.resolveURL(), key: nil,
                    recentID: recent.id, date: recent.lastOpened, detail: nil)
    }

    /// Everything starred, from every source, once each.
    var starredItems: [LibraryItem] {
        var seen: Set<String> = []
        var items: [LibraryItem] = []
        let all = documents.map(item) + folderFiles.map(item) + recents.map(item)
        for entry in all {
            guard let url = entry.url else { continue }
            let path = StarredStore.key(for: url)
            guard starred.contains(path), !seen.contains(path) else { continue }
            seen.insert(path)
            items.append(entry)
        }
        return items.sorted { $0.date > $1.date }
    }

    func isStarred(_ url: URL?) -> Bool {
        guard let url else { return false }
        return starred.contains(StarredStore.key(for: url))
    }

    func toggleStar(_ url: URL?) {
        guard let url else { return }
        try? stars.toggle(url)
        starred = stars.load()
    }

    /// The thumbnail for an item: the index's, or the recents'.
    func thumbnail(for item: LibraryItem) -> UIImage? {
        if let key = item.key, let image = thumbnail(forKey: key, url: item.url) {
            return image
        }
        if let id = item.recentID, let recent = recents.first(where: { $0.id == id }),
           let file = recent.thumbnailURL, let image = UIImage(contentsOfFile: file.path) {
            return image
        }
        if let url = item.url {
            return thumbnail(forKey: "", url: url)
        }
        return nil
    }

    func open(_ item: LibraryItem) {
        zoomSource = item.id
        if let key = item.key {
            open(key: key)
        } else if let id = item.recentID, let recent = recents.first(where: { $0.id == id }) {
            open(recent)
        } else if let url = item.url {
            open(url: url)
        }
    }

    /// Joins files chosen in Files — PDFs and pictures — into one PDF among
    /// My documents, and opens it.
    func combine(urls: [URL]) {
        guard !urls.isEmpty else { return }
        Task {
            var files: [(name: String, bytes: Data)] = []
            for url in urls {
                let scoped = url.startAccessingSecurityScopedResource()
                defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                if let bytes = try? Data(contentsOf: url) {
                    files.append((url.lastPathComponent, bytes))
                }
            }
            do {
                let bytes = try await PDFMaker.pdf(fromFiles: files)
                let name = urls.count == 1 ? urls[0].deletingPathExtension().lastPathComponent : String(localized: "Combined")
                _ = try adopt(bytes: bytes, name: name)
            } catch {
                self.error = LocalizedStringKey(error.localizedDescription)
            }
        }
    }

    /// Moves what the share extension left in the Inbox into Documents,
    /// under a name that is not taken, and reads the new files into the index.
    func takeInbox() {
        let inbox = AppGroup.inboxURL
        guard let files = try? FileManager.default.contentsOfDirectory(at: inbox, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles]) else {
            return
        }
        var moved = false
        for file in files where file.pathExtension.lowercased() == "pdf" {
            let destination = freeName(for: file.lastPathComponent, in: documentsFolder)
            if (try? FileManager.default.moveItem(at: file, to: destination)) != nil {
                moved = true
            }
        }
        if moved {
            documents = listDocuments()
            indexNow()
        }
    }

    /// "Name.pdf", then "Name 2.pdf", "Name 3.pdf"…
    func freeName(for fileName: String, in folder: URL) -> URL {
        let base = (fileName as NSString).deletingPathExtension
        let ext = (fileName as NSString).pathExtension
        var candidate = folder.appending(path: fileName)
        var n = 2
        while FileManager.default.fileExists(atPath: candidate.path) {
            candidate = folder.appending(path: "\(base) \(n).\(ext)")
            n += 1
        }
        return candidate
    }

    /// Puts a file made by the app (a scan, a PDF made from pictures) into
    /// Documents and the index, and opens it.
    func adopt(bytes: Data, name: String, open: Bool = true) throws -> URL {
        let destination = freeName(for: "\(name).pdf", in: documentsFolder)
        try bytes.write(to: destination, options: .atomic)
        documents = listDocuments()
        indexNow()
        if open {
            self.open(url: destination)
        }
        return destination
    }

    // MARK: - Adding to the Library

    /// A short line shown over the Library for a moment ("Added to My
    /// documents"), then cleared by the banner.
    var notice: LocalizedStringKey?

    /// Whether a file is one the Library already keeps: in My documents, in
    /// the chosen folder, or a copy of it already added (same name and size).
    func isInLibrary(_ url: URL?, size: Int? = nil) -> Bool {
        guard let url else { return true }
        let folder = url.deletingLastPathComponent().resolvingSymlinksInPath().standardizedFileURL.path
        if folder == documentsFolder.resolvingSymlinksInPath().standardizedFileURL.path { return true }
        if let chosen = chosenFolder?.url {
            let root = chosen.resolvingSymlinksInPath().standardizedFileURL.path
            if url.resolvingSymlinksInPath().standardizedFileURL.path.hasPrefix(root + "/") { return true }
        }
        let name = url.deletingPathExtension().lastPathComponent
        return documents.contains { $0.name == name && (size == nil || $0.size == size) }
    }

    /// Keeps a copy of an open document — one opened from Files, a cloud
    /// drive, a link or another app — in My documents, with whatever edits
    /// it has, and reads it into the index. The document stays open as it
    /// is, so a cloud file still saves back to its drive.
    @discardableResult
    func addToLibrary(_ model: DocumentModel) -> URL? {
        do {
            let url = try adopt(bytes: model.bytes, name: model.name, open: false)
            notice = "Added to My documents"
            return url
        } catch {
            self.error = LocalizedStringKey(error.localizedDescription)
            return nil
        }
    }

    /// Keeps a copy of a file that is not open (a recent from Files, a
    /// cloud drive's PDF) in My documents.
    @discardableResult
    func addToLibrary(url: URL) -> URL? {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        do {
            var bytes = Data()
            var readError: NSError?
            var innerError: (any Error)?
            NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &readError) { readURL in
                do { bytes = try Data(contentsOf: readURL) } catch { innerError = error }
            }
            if let failure = readError ?? (innerError as NSError?) { throw failure }
            let added = try adopt(bytes: bytes, name: url.deletingPathExtension().lastPathComponent, open: false)
            notice = "Added to My documents"
            return added
        } catch {
            self.error = LocalizedStringKey(error.localizedDescription)
            return nil
        }
    }

    // MARK: - The index

    /// Opens the index file (or starts a new one) and reads what it holds.
    func prepareIndex() async {
        guard indexer == nil else { return }
        do {
            let index = try await LibraryIndex.open(at: indexURL)
            let indexer = LibraryIndexer(index: index, documentsFolder: documentsFolder)
            self.indexer = indexer
            let files = LibraryListing.files(documentsFolder: documentsFolder, chosen: chosenFolder)
            await indexer.reloadCatalog(files: files)
        } catch {
            self.error = LocalizedStringKey(error.localizedDescription)
        }
    }

    /// Reads new and changed files into the index, now.
    func indexNow() {
        guard let indexer else { return }
        indexer.run(chosen: chosenFolder)
    }

    func stopIndexing() {
        indexer?.stop()
    }

    /// The Library's search, over everything indexed.
    func search(_ query: String, filters: SearchFilters = .none) async -> SearchResult {
        guard let indexer else { return .empty }
        return (try? await indexer.index.search(query, filters: filters)) ?? .empty
    }

    /// Keeps a search the person ran, for the widget.
    func rememberSearch(_ query: String, hits: Int) {
        try? searches.remember(RecentSearch(query: query, hits: hits))
        WidgetCenter.shared.reloadTimelines(ofKind: "app.warraq.ios.widgets.search")
    }

    /// The thumbnail for a file in the Library: the one the index drew, or
    /// the one the recents keep.
    func thumbnail(forKey key: String, url: URL?) -> UIImage? {
        if let file = indexer?.thumbnailURL(for: key), let image = UIImage(contentsOfFile: file.path) {
            return image
        }
        if let url, let recent = recents.first(where: { $0.resolveURL()?.standardizedFileURL == url.standardizedFileURL }),
           let file = recent.thumbnailURL, let image = UIImage(contentsOfFile: file.path) {
            return image
        }
        return nil
    }

    // MARK: - The chosen folder

    func choose(folder url: URL) {
        do {
            try ChosenFolder.choose(url)
            refresh()
            indexNow()
        } catch {
            self.error = LocalizedStringKey(error.localizedDescription)
        }
    }

    /// Lets go of the folder: its documents leave the index and Spotlight;
    /// the files are the person's and stay where they are.
    func forgetFolder() async {
        let keys = folderFiles.map(\.key) + (indexer?.catalog.keys.filter { $0.hasPrefix(LibrarySource.folder.keyPrefix) } ?? [])
        ChosenFolder.forget()
        refresh()
        await indexer?.forget(keys: Array(Set(keys)))
    }

    // MARK: - Opening

    /// Opens a file where it is and remembers it; at `page` (from one)
    /// when a search hit asked for it.
    func open(url: URL, page: Int? = nil) {
        do {
            let model = try DocumentModel(url: url)
            if let page, page > 0 {
                model.currentPage = page - 1
            }
            opened = model
            Task {
                await model.load()
                await remember(model)
            }
        } catch {
            self.error = LocalizedStringKey(error.localizedDescription)
        }
    }

    func open(_ recent: RecentDocument) {
        guard let url = recent.resolveURL() else {
            error = "This file is no longer where it was."
            try? store.forget(id: recent.id)
            refresh()
            return
        }
        open(url: url)
    }

    func open(_ local: LocalDocument) {
        open(url: local.url)
    }

    /// Opens a document the index knows by its key, at a page.
    func open(key: String, page: Int? = nil) {
        guard let url = LibraryListing.url(for: key, documentsFolder: documentsFolder, chosen: chosenFolder) else {
            error = "This file is no longer where it was."
            return
        }
        if url.pathExtension.lowercased() == "pdf" {
            open(url: url, page: page)
        } else {
            openPicture(at: url, key: key)
        }
    }

    /// A picture in the Library opens as a one-page PDF made from it.
    private func openPicture(at url: URL, key: String) {
        Task {
            do {
                let bytes = try chosenFolder?.withAccess { _ in try Data(contentsOf: url) } ?? Data(contentsOf: url)
                let made = try await PDFMaker.pdf(fromPictures: [bytes])
                let model = DocumentModel(bytes: made, name: url.deletingPathExtension().lastPathComponent)
                opened = model
                await model.load()
            } catch {
                self.error = LocalizedStringKey(error.localizedDescription)
            }
        }
    }

    /// A URL the app was asked to open: a file, or one of the app's own
    /// routes from a widget.
    func handle(_ url: URL) {
        if url.isFileURL {
            open(url: url)
            return
        }
        if let route = AppRoute(url: url) {
            handle(route)
        }
    }

    /// One of the places a widget, a control, a Shortcut or a quick action
    /// sends the app.
    func handle(_ route: AppRoute) {
        switch route {
        case .scan:
            scanRequested = true
        case let .open(id):
            if let recent = store.load().first(where: { $0.id == id }) {
                open(recent)
            }
        case let .openKey(key):
            open(key: key)
        case let .search(query):
            requestedSearch = query
        case .lastDocument:
            if let recent = store.load().first {
                open(recent)
            }
        case .askZood:
            // The document on screen, or the one opened last; the document
            // opens the assistant once it has loaded (`DocumentView`).
            if opened == nil, let recent = store.load().first {
                open(recent)
            }
            if let opened {
                opened.asksZood = true
            } else {
                error = "Open a PDF first, then ask ZOOD about it."
            }
        }
    }

    /// Takes the route an intent left before the app came to the front.
    func takePendingRoute() {
        if let route = AppRoute.takePending() {
            handle(route)
        }
    }

    /// Closes the document on screen, with whatever it holds, and forgets
    /// the ones left unsaved: for "Delete everything" and a fresh start.
    func closeDocument() {
        discarding = true
        opened = nil
        discarding = false
        for left in leftUnsaved { left.close() }
        leftUnsaved.removeAll()
        dropUnsavedCopies()
    }

    // MARK: - Unsaved changes

    /// What becomes of the first document left with unsaved changes: saved
    /// where it is (or, with no file of its own, as a new one in My
    /// documents), or let go. A save that fails — the file gone, a drive
    /// that cannot be written — keeps the work as a copy in My documents.
    func resolveUnsaved(save: Bool) {
        guard !leftUnsaved.isEmpty else { return }
        let model = leftUnsaved.removeFirst()
        guard save else {
            model.close()
            return
        }
        Task {
            await saveLeft(model)
        }
    }

    /// Saves a document left unsaved, then lets go of it.
    func saveLeft(_ model: DocumentModel) async {
        do {
            if model.url != nil {
                try await model.save()
            } else {
                _ = try adopt(bytes: model.bytes, name: model.name, open: false)
            }
        } catch {
            if (try? adopt(bytes: model.bytes, name: model.name, open: false)) != nil {
                notice = "Saved as a copy in My documents"
            } else {
                self.error = LocalizedStringKey(error.localizedDescription)
            }
        }
        model.close()
    }

    /// Where unsaved work waits while the app is in the background.
    var unsavedFolder: URL {
        indexURL.deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Unsaved", directoryHint: .isDirectory)
    }

    /// The app goes to the background, where the system may end it: every
    /// document with unsaved changes is written to `unsavedFolder` first.
    /// Nothing of the person's own files changes.
    func keepUnsavedCopies() {
        let models = ([opened].compactMap { $0 } + leftUnsaved).filter(\.isEdited)
        dropUnsavedCopies()
        guard !models.isEmpty else { return }
        let folder = unsavedFolder
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        for (index, model) in models.enumerated() {
            let name = model.name.replacingOccurrences(of: "/", with: "-")
            try? model.bytes.write(to: folder.appending(path: "\(index)-\(name).pdf"), options: .atomic)
        }
        keptThisRun = true
    }

    /// Back in front with the documents still open: the copies are not needed.
    func dropUnsavedCopies() {
        try? FileManager.default.removeItem(at: unsavedFolder)
    }

    /// True once this run has written its own copies: what is in the folder
    /// then belongs to documents still open, not to a run that ended.
    @ObservationIgnored private var keptThisRun = false

    /// The app comes to the front. Copies an earlier run left behind (it was
    /// ended in the background with work unsaved) are brought into My
    /// documents, named "… (recovered)"; this run's own are dropped.
    func takeUnsavedCopies() {
        if keptThisRun {
            dropUnsavedCopies()
            return
        }
        let folder = unsavedFolder
        guard let files = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles]) else {
            return
        }
        var moved = false
        for file in files where file.pathExtension.lowercased() == "pdf" {
            var base = file.deletingPathExtension().lastPathComponent
            if let dash = base.firstIndex(of: "-"), base[..<dash].allSatisfy(\.isNumber) {
                base = String(base[base.index(after: dash)...])
            }
            let destination = freeName(for: "\(base) (recovered).pdf", in: documentsFolder)
            if (try? FileManager.default.moveItem(at: file, to: destination)) != nil {
                moved = true
            }
        }
        dropUnsavedCopies()
        if moved {
            documents = listDocuments()
            indexNow()
            notice = "Unsaved changes were kept as a copy in My documents"
        }
    }

    // MARK: - Remembering

    /// Adds the document to the recents with a thumbnail of its first page,
    /// and tells the widgets and the Home Screen's quick actions. A
    /// protected document is not remembered.
    func remember(_ model: DocumentModel) async {
        guard model.isReady, model.metadata?.encrypted != true, let url = model.url else { return }
        guard let bookmark = try? url.bookmarkData(options: .minimalBookmark) else { return }
        let id = recents.first { $0.resolveURL()?.standardizedFileURL == url.standardizedFileURL }?.id ?? UUID()
        let thumbnailFile = writeThumbnail(of: model, id: id)
        let entry = RecentDocument(id: id, name: model.name, bookmark: bookmark, lastOpened: .now,
                                   pageCount: model.pageCount, thumbnailFile: thumbnailFile)
        try? store.remember(entry)
        recents = store.load()
        WidgetCenter.shared.reloadAllTimelines()
        QuickActions.update(lastDocument: entry)
    }

    private func writeThumbnail(of model: DocumentModel, id: UUID) -> String? {
        guard let page = model.pdf?.page(at: 0) else { return nil }
        let image = page.thumbnail(of: CGSize(width: 320, height: 452), for: .cropBox)
        guard let png = image.pngData() else { return nil }
        let folder = AppGroup.ensure(AppGroup.thumbnailsURL)
        let file = "\(id.uuidString).png"
        guard (try? png.write(to: folder.appending(path: file), options: .atomic)) != nil else { return nil }
        return file
    }

    func forget(_ recent: RecentDocument) {
        try? store.forget(id: recent.id)
        recents = store.load()
        WidgetCenter.shared.reloadAllTimelines()
        QuickActions.update(lastDocument: recents.first)
    }

    /// Deletes a file from the app's Documents folder, and from the index.
    func delete(_ local: LocalDocument) {
        do {
            try FileManager.default.removeItem(at: local.url)
            if let recent = recents.first(where: { $0.resolveURL()?.standardizedFileURL == local.url.standardizedFileURL }) {
                forget(recent)
            }
            documents = listDocuments()
            Task { await indexer?.forget(keys: [local.key]) }
        } catch {
            self.error = LocalizedStringKey(error.localizedDescription)
        }
    }

    /// "Delete everything": the documents, the index, Spotlight's items,
    /// the recents, the thumbnails, the searches, the Inbox, the chosen
    /// folder's bookmark (never the folder) and the settings.
    func deleteEverything() async {
        closeDocument()
        await indexer?.deleteEverything()
        for document in documents {
            try? FileManager.default.removeItem(at: document.url)
        }
        try? store.clear()
        try? searches.clear()
        try? stars.clear()
        try? FileManager.default.removeItem(at: AppGroup.inboxURL)
        try? FileManager.default.removeItem(at: AppGroup.thumbnailsURL)
        try? FileManager.default.removeItem(at: indexURL.deletingLastPathComponent())
        ChosenFolder.forget()
        for key in [SettingsKey.language, SettingsKey.appearance, SettingsKey.scanColorMode, SettingsKey.ocrLanguages, SettingsKey.appLock, "AppleLanguages"] {
            UserDefaults.standard.removeObject(forKey: key)
        }
        // The autofill profile (Keychain) and read aloud's voices and speed.
        try? ProfileStore().delete()
        for key in UserDefaults.standard.dictionaryRepresentation().keys where key.hasPrefix("readAloud.") {
            UserDefaults.standard.removeObject(forKey: key)
        }
        _ = AppRoute.takePending()
        indexer = nil
        refresh()
        WidgetCenter.shared.reloadAllTimelines()
        QuickActions.update(lastDocument: nil)
        await prepareIndex()
    }
}
