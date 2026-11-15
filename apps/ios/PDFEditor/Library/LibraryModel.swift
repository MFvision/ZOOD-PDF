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
    /// Where it is inside My documents ("Contracts/Report.pdf"); its name
    /// alone at the top.
    var relativePath: String

    init(url: URL, name: String, size: Int, modified: Date, relativePath: String? = nil) {
        self.url = url
        self.name = name
        self.size = size
        self.modified = modified
        self.relativePath = relativePath ?? url.lastPathComponent
    }

    var id: URL { url }
    /// Its key in the Library's index (the same path the index lists it by).
    var key: String { LibrarySource.documents.keyPrefix + relativePath }
    /// The folder it is in, inside My documents; empty at the top.
    var folderPath: String { (relativePath as NSString).deletingLastPathComponent }
}

/// A thumbnail kept in memory, with the date of the file it was read from.
final class CachedThumbnail {
    let image: UIImage
    let modified: Date

    init(image: UIImage, modified: Date) {
        self.image = image
        self.modified = modified
    }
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
    private(set) var recents: [RecentDocument] = [] {
        didSet {
            recentURLs = [:]
            recentsByPath = nil
        }
    }
    /// Where each recent document is now. Finding that out (resolving its
    /// bookmark) is slow, and the screens ask for it for every row each time
    /// they draw, so the answer is kept until the recents change.
    @ObservationIgnored private var recentURLs: [UUID: URL?] = [:]
    @ObservationIgnored private var recentsByPath: [String: RecentDocument]?
    /// Thumbnails already read from disk, so scrolling the Library does not
    /// read and decode each picture again every time a row is drawn.
    @ObservationIgnored private let thumbnails = NSCache<NSString, CachedThumbnail>()

    func url(of recent: RecentDocument) -> URL? {
        if let known = recentURLs[recent.id] { return known }
        let url = recent.resolveURL()
        recentURLs[recent.id] = .some(url)
        return url
    }

    private func recent(at url: URL) -> RecentDocument? {
        if recentsByPath == nil {
            var map: [String: RecentDocument] = [:]
            for recent in recents {
                if let path = self.url(of: recent)?.standardizedFileURL.path, map[path] == nil { map[path] = recent }
            }
            recentsByPath = map
        }
        return recentsByPath?[url.standardizedFileURL.path]
    }

    /// A picture file as an image, read once (again only if the file changed).
    func image(at file: URL) -> UIImage? {
        let modified = (try? file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
        let key = file.path as NSString
        if let hit = thumbnails.object(forKey: key), hit.modified == modified { return hit.image }
        guard let image = UIImage(contentsOfFile: file.path) else { return nil }
        thumbnails.setObject(CachedThumbnail(image: image, modified: modified), forKey: key)
        return image
    }
    private(set) var documents: [LocalDocument] = []
    /// The files of the chosen folder, as listed on the last refresh.
    private(set) var folderFiles: [LibraryFile] = []
    private(set) var chosenFolder: ChosenFolder?
    /// The paths starred on this device.
    private(set) var starred: Set<String> = []
    /// The document on screen, in the detail column or pushed on the stack.
    var opened: DocumentModel? {
        didSet {
            guard let old = oldValue, old !== opened else { return }
            guard !discardingOpened else {
                old.close()
                return
            }
            // Pen strokes still on the canvas (the pen was not put down with
            // Done) become part of the document first, so they are asked
            // about with the rest instead of vanishing.
            if let editor = old.screen.editor, editor.hasUncommittedInk {
                editor.commitInk()
                Task {
                    await editor.settle()
                    letGo(old)
                }
            } else {
                letGo(old)
            }
        }
    }

    /// A document that left the screen (Back, or another opened over it).
    /// With changes not saved it is kept until the person says Save or
    /// Don't save: changes are never dropped silently.
    private func letGo(_ old: DocumentModel) {
        guard opened !== old else { return }
        if old.isEdited, old.url != nil {
            if !unsavedDocuments.contains(where: { $0 === old }) { unsavedDocuments.append(old) }
        } else {
            old.close()
        }
    }

    /// Documents that left the screen with changes not saved: the shell
    /// asks about each (Save, or Don't save).
    private(set) var unsavedDocuments: [DocumentModel] = []
    @ObservationIgnored private var discardingOpened = false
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
        LibraryFiles.purge(root: documentsFolder)
        forgetListings()
        filesVersion += 1
        documents = listDocuments()
        starred = stars.load()
        chosenFolder = ChosenFolder.current()
        folderFiles = chosenFolder.map { chosen in
            LibraryListing.files(documentsFolder: documentsFolder, chosen: chosen).filter { $0.source == .folder }
        } ?? []
    }

    /// Every PDF in My documents, its folders' too, newest first.
    private func listDocuments() -> [LocalDocument] {
        LibraryFiles.sorted(LibraryFiles.allDocuments(in: documentsFolder, root: documentsFolder), by: .date)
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
        LibraryItem(id: "recent:" + recent.id.uuidString, name: recent.name, url: url(of: recent), key: nil,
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
           let file = recent.thumbnailURL, let image = image(at: file) {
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
        if let file = indexer?.thumbnailURL(for: key), let image = image(at: file) {
            return image
        }
        if let url, let recent = recent(at: url), let file = recent.thumbnailURL, let image = image(at: file) {
            return image
        }
        // Not drawn yet. Whoever asked is told as the index reads each file,
        // so a first page appears on Home the moment it exists (Home showed
        // blank pages until it was left and opened again).
        _ = indexer?.progress?.done
        _ = indexer?.summary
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
    /// when a search hit asked for it. A file of the app's own opens at
    /// once. One from elsewhere (iCloud, OneDrive, a USB stick, another
    /// app) may have to be fetched first, so it is read away from the main
    /// thread and the app stays alive while it comes.
    func open(url: URL, page: Int? = nil) {
        guard !Self.isOwn(url) else {
            do {
                show(try DocumentModel(url: url), page: page)
            } catch {
                self.error = LocalizedStringKey(error.localizedDescription)
            }
            return
        }
        arriving = url
        notice = "Opening…"
        Task {
            do {
                let model = try await DocumentModel.reading(url)
                // Something else was opened meanwhile: that one stays.
                guard arriving == url else {
                    model.close()
                    return
                }
                arriving = nil
                if askWhenOpened {
                    askWhenOpened = false
                    model.asksZood = true
                }
                show(model, page: page)
            } catch {
                if arriving == url { arriving = nil }
                askWhenOpened = false
                self.error = LocalizedStringKey(error.localizedDescription)
            }
        }
    }

    /// A file from outside the app that is being fetched to be opened.
    private(set) var arriving: URL?
    /// Ask ZOOD was asked for while its document was still arriving.
    @ObservationIgnored private var askWhenOpened = false

    private func show(_ model: DocumentModel, page: Int?) {
        if let page, page > 0 {
            model.currentPage = page - 1
        }
        arriving = nil
        opened = model
        Task {
            await model.load()
            await remember(model)
        }
    }

    /// Whether a file is inside the app's own storage (its Documents, its
    /// shared container, its temporary files): always on this device.
    static func isOwn(_ url: URL) -> Bool {
        let path = url.standardizedFileURL.resolvingSymlinksInPath().path
        let homes = [URL(filePath: NSHomeDirectory()), AppGroup.containerURL, FileManager.default.temporaryDirectory]
        return homes.contains { path.hasPrefix($0.standardizedFileURL.resolvingSymlinksInPath().path + "/") }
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
            // Always the camera, whatever the scanner was last opened for.
            scanStart = .camera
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
            } else if arriving != nil {
                askWhenOpened = true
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

    /// Closes the document on screen and lets its unsaved changes go (the
    /// file was deleted, or everything is being cleared).
    func closeDocument() {
        discardingOpened = true
        opened = nil
        discardingOpened = false
    }

    // MARK: - Changes not saved

    /// Save, for a document that left the screen with changes.
    func saveUnsaved(_ model: DocumentModel) async {
        unsavedDocuments.removeAll { $0 === model }
        do {
            try await model.save()
            if opened !== model { model.close() }
            refresh()
            notice = "Saved"
        } catch {
            // Back in the list, so the question comes back: the changes are
            // not lost because one save failed.
            unsavedDocuments.append(model)
            self.error = LocalizedStringKey(error.localizedDescription)
        }
    }

    /// Don't save.
    func dropUnsaved(_ model: DocumentModel) {
        unsavedDocuments.removeAll { $0 === model }
        if opened !== model { model.close() }
    }

    nonisolated static var recoveryFolder: URL {
        URL.applicationSupportDirectory.appending(path: "Unsaved", directoryHint: .isDirectory)
    }
    /// Copies left by an earlier run have been looked for in this run.
    private static var recoveredThisLaunch = false
    /// This run of the app. A document window names its folder of copies
    /// with it, so the look for an earlier run's copies leaves this run's
    /// alone.
    nonisolated static let launchID = UUID().uuidString
    @ObservationIgnored private let recoveryID = UUID().uuidString
    private var ownRecovery: URL { Self.recoveryFolder.appending(path: recoveryID, directoryHint: .isDirectory) }

    /// The app is out of sight (between `keepRecoveryCopies` and
    /// `settleRecoveryCopies`).
    @ObservationIgnored private var outOfSight = false

    /// As the app leaves the screen: a copy of every document with changes
    /// not saved, in case iOS closes the app before the person comes back.
    /// Pen strokes still on the canvas become part of the document first:
    /// someone who draws for a long while without putting the pen down
    /// would otherwise lose all of it.
    func keepRecoveryCopies() {
        outOfSight = true
        guard Self.recoveredThisLaunch else { return }
        if let editor = opened?.screen.editor, editor.hasUncommittedInk {
            let background = UIApplication.shared.beginBackgroundTask(withName: "Keep pen strokes")
            editor.commitInk()
            Task {
                await editor.settle()
                if outOfSight { writeRecoveryCopies() }
                UIApplication.shared.endBackgroundTask(background)
            }
        } else {
            writeRecoveryCopies()
        }
    }

    private func writeRecoveryCopies() {
        let folder = ownRecovery
        try? FileManager.default.removeItem(at: folder)
        let edited = ([opened].compactMap { $0 } + unsavedDocuments).filter { $0.isEdited && $0.url != nil }
        guard !edited.isEmpty else { return }
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        for model in edited {
            let name = LibraryFiles.cleanName(model.name)
            let file = LibraryFiles.freeURL(for: (name.isEmpty ? "Document" : name) + ".pdf", in: folder, isFolder: false)
            try? model.bytes.write(to: file, options: [.atomic, .completeFileProtectionUnlessOpen])
        }
    }

    /// As the app comes to the front. Still alive: the changes are in
    /// memory and this run's copies are not needed. The first time in a
    /// run: copies left by a run that iOS closed go to My documents as
    /// "… (recovered)", and the banner says so.
    func settleRecoveryCopies() {
        outOfSight = false
        try? FileManager.default.removeItem(at: ownRecovery)
        guard !Self.recoveredThisLaunch else { return }
        Self.recoveredThisLaunch = true
        var kept = 0
        let left = (try? FileManager.default.contentsOfDirectory(at: Self.recoveryFolder, includingPropertiesForKeys: nil)) ?? []
        for folder in left where !folder.lastPathComponent.hasPrefix(Self.launchID) {
            kept += Self.recover(from: folder, into: documentsFolder)
        }
        if kept > 0 {
            notice = "Changes you had not saved were kept as a copy in My documents."
        }
    }

    /// Moves every PDF under `folder` into `documents` as "… (recovered)",
    /// and removes `folder`. Answers how many were kept.
    nonisolated static func recover(from folder: URL, into documents: URL) -> Int {
        guard let walker = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: nil) else { return 0 }
        var kept = 0
        for case let file as URL in walker where file.pathExtension.lowercased() == "pdf" {
            let name = file.deletingPathExtension().lastPathComponent + " (recovered).pdf"
            let target = LibraryFiles.freeURL(for: name, in: documents, isFolder: false)
            if (try? FileManager.default.moveItem(at: file, to: target)) != nil { kept += 1 }
        }
        try? FileManager.default.removeItem(at: folder)
        return kept
    }

    // MARK: - Remembering

    /// Adds the document to the recents with a thumbnail of its first page,
    /// and tells the widgets and the Home Screen's quick actions. A
    /// protected document is not remembered.
    func remember(_ model: DocumentModel) async {
        guard model.isReady, model.metadata?.encrypted != true, let url = model.url else { return }
        guard let bookmark = try? url.bookmarkData(options: .minimalBookmark) else { return }
        let id = recent(at: url)?.id ?? UUID()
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

    /// Deletes a file from My documents: it goes to Recently deleted for 30
    /// days, and the banner offers Undo.
    func delete(_ local: LocalDocument) {
        trash([local.url])
    }

    // MARK: - My documents: folders, names, Recently deleted

    /// Goes up by one whenever My documents changes (a folder made, a file
    /// renamed or moved), so a screen showing a folder lists it again.
    private(set) var filesVersion = 0
    /// What the last delete put in Recently deleted, while Undo is offered.
    var lastDeleted: [TrashedItem] = []
    /// Something a file change could not do, in the app's own words.
    var fileProblem: LocalizedStringKey?
    /// Files asked to go to the computer ("Send to computer"): the shell
    /// opens the phone remote with them.
    var sendToComputer: [URL] = []

    /// What the screens last read from disk, kept until the files change:
    /// a screen asks again every time it draws, and counting what is in
    /// every folder each time made a big library slow to scroll and select.
    @ObservationIgnored private var listed: [String: (folders: [LibraryFolder], files: [LocalDocument])] = [:]
    @ObservationIgnored private var listedTrash: [TrashedItem]?

    private func forgetListings() {
        listed = [:]
        listedTrash = nil
    }

    /// What Recently deleted holds now.
    var trashedItems: [TrashedItem] {
        _ = filesVersion
        if let listedTrash { return listedTrash }
        let items = LibraryFiles.trashed(root: documentsFolder)
        listedTrash = items
        return items
    }

    /// The folders and PDFs directly in a folder of My documents.
    func contents(of folder: URL) -> (folders: [LibraryFolder], files: [LocalDocument]) {
        _ = filesVersion
        _ = documents
        let key = folder.standardizedFileURL.path
        if let known = listed[key] { return known }
        let found = LibraryFiles.contents(of: folder, root: documentsFolder)
        listed[key] = found
        return found
    }

    /// Every folder of My documents, for "Move to…": its top first.
    func allFolders() -> [LibraryPlace] {
        var places = [LibraryPlace(url: documentsFolder)]
        func walk(_ folder: URL, depth: Int) {
            guard depth < LibraryFiles.maxDepth else { return }
            for child in LibraryFiles.sorted(LibraryFiles.contents(of: folder, root: documentsFolder).folders, by: .name) {
                places.append(LibraryPlace(url: child.url))
                walk(child.url, depth: depth + 1)
            }
        }
        walk(documentsFolder, depth: 0)
        return places
    }

    /// A folder's name as the Library shows it: "My documents" at the top,
    /// and the path inside it below.
    func placeName(_ place: LibraryPlace) -> String? {
        let path = LibraryFiles.relativePath(of: place.url, in: documentsFolder)
        return place.url.standardizedFileURL.path == documentsFolder.standardizedFileURL.path ? nil : path
    }

    private func filesChanged() {
        forgetListings()
        filesVersion += 1
        documents = listDocuments()
        recents = store.load()
        indexNow()
        WidgetCenter.shared.reloadAllTimelines()
    }

    private func report(_ error: Error) {
        switch error as? LibraryFileError {
        case .emptyName: fileProblem = "Type a name first."
        case .nameTaken: fileProblem = "Something here already has that name."
        case .intoItself: fileProblem = "A folder can’t go inside itself."
        case .notFound: fileProblem = "That file is no longer here."
        case .openWithChanges: fileProblem = "Save the open document first, then try again."
        case nil: fileProblem = LocalizedStringKey(error.localizedDescription)
        }
    }

    /// Stars and tags follow a file when it is renamed or moved, and every
    /// file of a folder when the folder is.
    private func carry(from old: URL, to new: URL) {
        let oldPath = old.standardizedFileURL.path
        let newPath = new.standardizedFileURL.path
        guard oldPath != newPath else { return }
        var paths = stars.load()
        let moved = paths.filter { $0 == oldPath || $0.hasPrefix(oldPath + "/") }
        if !moved.isEmpty {
            for path in moved {
                paths.remove(path)
                paths.insert(newPath + path.dropFirst(oldPath.count))
            }
            try? stars.save(paths)
            starred = stars.load()
        }
        let prefix = LibrarySource.documents.keyPrefix
        let oldKey = prefix + LibraryFiles.relativePath(of: old, in: documentsFolder)
        let newKey = prefix + LibraryFiles.relativePath(of: new, in: documentsFolder)
        for (key, tags) in tagsUnder(oldKey) {
            indexer?.carryTags(tags, to: newKey + key.dropFirst(oldKey.count))
        }
    }

    /// The tags of the document with this key, or of every document in the
    /// folder with this key.
    private func tagsUnder(_ key: String) -> [String: [String]] {
        var found: [String: [String]] = [:]
        for (known, document) in indexer?.catalog ?? [:] where !document.tags.isEmpty {
            if known == key || known.hasPrefix(key + "/") { found[known] = document.tags }
        }
        return found
    }

    /// The document on screen, when it is this file or inside this folder.
    private func isOpen(_ url: URL) -> Bool {
        guard let open = opened?.url?.standardizedFileURL.path else { return false }
        let path = url.standardizedFileURL.path
        return open == path || open.hasPrefix(path + "/")
    }

    /// Before a file on screen is renamed or moved: with changes not saved
    /// yet it stays put (they would be written to the old place); otherwise
    /// the answer is where it is open from, to open it again afterwards.
    private func openedPath(under urls: [URL]) throws -> String? {
        guard urls.contains(where: isOpen), let open = opened else { return nil }
        if open.isEdited { throw LibraryFileError.openWithChanges }
        return open.url?.standardizedFileURL.path
    }

    /// Opens the document again where it went.
    private func reopen(_ openPath: String?, from old: URL, to new: URL) {
        guard let openPath else { return }
        let oldPath = old.standardizedFileURL.path
        guard openPath == oldPath || openPath.hasPrefix(oldPath + "/") else { return }
        let page = opened?.currentPage
        open(url: URL(filePath: new.standardizedFileURL.path + openPath.dropFirst(oldPath.count)), page: page.map { $0 + 1 })
    }

    @discardableResult
    func createFolder(named name: String, in parent: URL) -> URL? {
        do {
            let url = try LibraryFiles.createFolder(named: name, in: parent)
            filesChanged()
            return url
        } catch {
            report(error)
            return nil
        }
    }

    @discardableResult
    func rename(_ url: URL, to name: String) -> URL? {
        do {
            let openPath = try openedPath(under: [url])
            let renamed = try LibraryFiles.rename(url, to: name)
            carry(from: url, to: renamed)
            filesChanged()
            reopen(openPath, from: url, to: renamed)
            return renamed
        } catch {
            report(error)
            return nil
        }
    }

    func duplicate(_ url: URL) {
        do {
            try LibraryFiles.duplicate(url)
            filesChanged()
            notice = "Copy made"
        } catch {
            report(error)
        }
    }

    func move(_ urls: [URL], into folder: URL) {
        do {
            let openPath = try openedPath(under: urls)
            let moved = try LibraryFiles.move(urls, into: folder)
            for (old, new) in zip(urls, moved) { carry(from: old, to: new) }
            filesChanged()
            for (old, new) in zip(urls, moved) { reopen(openPath, from: old, to: new) }
            notice = urls.count == 1 ? LocalizedStringKey("Moved") : LocalizedStringKey("Moved \(urls.count) items")
        } catch {
            report(error)
            filesChanged()
        }
    }

    /// Puts files or folders in Recently deleted; Undo brings them back.
    func trash(_ urls: [URL]) {
        var gone: [TrashedItem] = []
        for url in urls {
            if isOpen(url) { closeDocument() }
            do {
                let key = LibrarySource.documents.keyPrefix + LibraryFiles.relativePath(of: url, in: documentsFolder)
                var tags: [String: [String]] = [:]
                for (known, list) in tagsUnder(key) { tags[String(known.dropFirst(key.count).drop { $0 == "/" })] = list }
                gone.append(try LibraryFiles.trash(url, root: documentsFolder, tags: tags))
                if let recent = recent(at: url) {
                    forget(recent)
                }
            } catch {
                report(error)
            }
        }
        filesChanged()
        if !gone.isEmpty {
            lastDeleted = gone
            notice = gone.count == 1 ? LocalizedStringKey("Moved to Recently deleted") : LocalizedStringKey("Moved \(gone.count) items to Recently deleted")
        }
    }

    /// Undo for the last delete.
    func undoDelete() {
        let items = lastDeleted
        lastDeleted = []
        notice = nil
        for item in items {
            do { giveBackTags(of: item, at: try LibraryFiles.restore(item, root: documentsFolder)) } catch { report(error) }
        }
        filesChanged()
    }

    /// The tags a deleted document had, for when the index reads it again.
    private func giveBackTags(of item: TrashedItem, at url: URL) {
        let key = LibrarySource.documents.keyPrefix + LibraryFiles.relativePath(of: url, in: documentsFolder)
        for (inside, tags) in item.tags ?? [:] {
            indexer?.carryTags(tags, to: inside.isEmpty ? key : key + "/" + inside)
        }
    }

    func restore(_ item: TrashedItem) {
        do {
            giveBackTags(of: item, at: try LibraryFiles.restore(item, root: documentsFolder))
            notice = "Put back"
        } catch {
            report(error)
        }
        filesChanged()
    }

    func deleteForever(_ items: [TrashedItem]) {
        for item in items {
            do { try LibraryFiles.deleteForever(item, root: documentsFolder) } catch { report(error) }
        }
        filesChanged()
    }

    /// Clears out what has been in Recently deleted longer than 30 days.
    func purgeOldDeleted() {
        LibraryFiles.purge(root: documentsFolder)
    }

    /// "Delete everything": the documents, the index, Spotlight's items,
    /// the recents, the thumbnails, the searches, the Inbox, the chosen
    /// folder's bookmark (never the folder) and the settings.
    func deleteEverything() async {
        closeDocument()
        await indexer?.deleteEverything()
        // Every PDF of My documents (its folders' too), Recently deleted, and
        // the folders left empty. Anything else someone put there stays.
        for document in documents {
            try? FileManager.default.removeItem(at: document.url)
        }
        try? FileManager.default.removeItem(at: LibraryFiles.trashFolder(root: documentsFolder))
        LibraryFiles.removeEmptyFolders(in: documentsFolder)
        lastDeleted = []
        forgetListings()
        filesVersion += 1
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
