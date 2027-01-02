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
            recentsListed += 1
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
        // Read so that what shows it is drawn again once it is known.
        _ = recentsFound
        if let known = recentURLs[recent.id] { return known }
        guard let path = Self.pathElsewhere(recent), recents.contains(where: { $0.id == recent.id }) else {
            let url = recent.resolveURL()
            recentURLs[recent.id] = .some(url)
            return url
        }
        // In iCloud Drive or OneDrive: where it was last, until they answer.
        findRecentsElsewhere()
        return URL(filePath: path)
    }

    /// Asks where the recent documents outside the app are now, all at once
    /// and away from the main thread.
    private func findRecentsElsewhere() {
        let elsewhere = recents.filter { Self.pathElsewhere($0) != nil }
        for recent in elsewhere { recentURLs[recent.id] = .some(recent.lastPath.map { URL(filePath: $0) }) }
        let listed = recentsListed
        Task {
            let found = await Task.detached(priority: .userInitiated) { elsewhere.map { ($0.id, $0.resolveURL()) } }.value
            // The list was read again meanwhile, and is asked about anew.
            guard listed == recentsListed else { return }
            for (id, url) in found { recentURLs[id] = .some(url) }
            recentsByPath = nil
            recentsFound += 1
        }
    }

    /// Goes up each time the list is read, and once it is known where its
    /// documents outside the app are.
    @ObservationIgnored private var recentsListed = 0
    private var recentsFound = 0

    /// Where a recent document was, when that is outside the app's own storage.
    /// An update of the app gives its storage another path: an older one of
    /// them is known by its shape, and no other app's is ever seen here.
    private static func pathElsewhere(_ recent: RecentDocument) -> String? {
        guard let path = recent.lastPath, !path.contains("/Containers/Data/Application/"), !isOwn(URL(filePath: path)) else { return nil }
        return path
    }

    private func recent(at url: URL) -> RecentDocument? {
        if recentsByPath == nil {
            var map: [String: RecentDocument] = [:]
            for recent in recents {
                if let path = self.url(of: recent).map(Self.place), map[path] == nil { map[path] = recent }
            }
            recentsByPath = map
        }
        return recentsByPath?[Self.place(of: url)]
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
    ///
    /// The one it replaces is let go of here, whichever way it was left
    /// (the back button, the edge swipe, another file arriving, Close on an
    /// iPad): closed when it has nothing unsaved, and otherwise kept in
    /// `leftUnsaved` until the person has said what becomes of its changes.
    /// They used to go without a word (launch review, 2026-11-15).
    var opened: DocumentModel? {
        didSet {
            guard oldValue !== opened else { return }
            opened?.onChange = { [weak self] in self?.copies.update() }
            if let left = oldValue { leave(left) }
            copies.update()
        }
    }

    /// What the person was in the middle of (the pen not put down with Done,
    /// words in Edit PDF's field) becomes part of the document first, so it
    /// is asked about with the rest instead of vanishing.
    private func leave(_ left: DocumentModel) {
        guard !discarding else {
            left.close()
            return
        }
        // Held here: its own view is going, and the work is in it.
        let screen = left.screen
        guard left.holdsWork else {
            letGo(left)
            return
        }
        inProgress.append(left)
        Task {
            await left.takeWorkInHand()
            await left.finishSaving()
            // Opened again meanwhile, or closed for good.
            guard inProgress.contains(where: { $0 === left }) else { return }
            if let words = screen.edit?.giveBackDraft() {
                UIPasteboard.general.string = words
                notice = "The page could not take what you typed. It is copied, so you can paste it."
            }
            letGo(left)
            inProgress.removeAll { $0 === left }
            copies.update()
        }
    }

    private func letGo(_ left: DocumentModel) {
        guard opened !== left else { return }
        if left.isEdited {
            if !leftUnsaved.contains(where: { $0 === left }) { leftUnsaved.append(left) }
        } else {
            left.close()
        }
    }

    /// Documents left with changes not saved, oldest first: the Library asks
    /// about the first (`resolveUnsaved(save:)`).
    private(set) var leftUnsaved: [DocumentModel] = []
    /// Documents no longer on screen whose work is on its way: the last of it
    /// going into the document, or the document into its file.
    @ObservationIgnored private var inProgress: [DocumentModel] = []
    /// Copies of everything not saved yet, for when the app is ended.
    @ObservationIgnored private lazy var copies = UnsavedCopies(folder: ownCopies) { [weak self] in
        guard let self else { return [] }
        return self.everyDocument
    }

    /// Each document this Library holds, once.
    private var everyDocument: [DocumentModel] {
        var all: [DocumentModel] = []
        for model in [opened].compactMap({ $0 }) + inProgress + leftUnsaved where !all.contains(where: { $0 === model }) {
            all.append(model)
        }
        return all
    }

    /// Where a file is, written one way: the system hands out the same place
    /// both as "/var/…" and as "/private/var/…".
    nonisolated private static func place(of url: URL) -> String {
        let path = url.standardizedFileURL.path
        return path.hasPrefix("/private/var/") ? String(path.dropFirst("/private".count)) : path
    }

    nonisolated private static func isAt(_ url: URL?, orUnder place: String) -> Bool {
        guard let url else { return false }
        let path = Self.place(of: url)
        return path == place || path.hasPrefix(place + "/")
    }

    /// True while a document is closed on purpose with whatever it holds
    /// (its file was deleted, "Delete everything").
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

    /// Shared files not opened yet, newest first ("Just added").
    private(set) var arrivals: [Arrival] = []
    /// Goes up when several files came in at once and nothing is open: the
    /// shell shows Home, where they are.
    private(set) var homeRequests = 0
    /// Shared files were taken in during this run: the scene is not put back
    /// over them (`LibraryShell.restoreScene`).
    private(set) var tookArrivals = false
    /// The arrival opened by itself, and when; and when the person last asked
    /// for something else (a widget, a Shortcut). A tap on a widget and the
    /// Inbox reach a waking app in either order, and the tap wins.
    @ObservationIgnored private var openedByItself: (arrival: Arrival, at: Date)?
    @ObservationIgnored private var lastAsked = Date.distantPast
    private static let wakingTime: TimeInterval = 3

    let arrivalsStore: ArrivalsStore
    let inboxURL: URL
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
             .appending(path: "Library/library.wlx"),
         arrivalsStore: ArrivalsStore = ArrivalsStore(),
         inboxURL: URL = AppGroup.inboxURL) {
        self.store = store
        self.searches = searches
        self.stars = stars
        self.documentsFolder = documentsFolder
        self.indexURL = indexURL
        self.arrivalsStore = arrivalsStore
        self.inboxURL = inboxURL
        saves = SaveWatch { [weak self] url in self?.documentSaved(at: url) }
    }

    /// Hears of every document saved in the app, for as long as it is held.
    @MainActor
    private final class SaveWatch {
        nonisolated(unsafe) private var token: (any NSObjectProtocol)?

        init(_ saved: @escaping @MainActor (URL) -> Void) {
            token = NotificationCenter.default.addObserver(forName: .zoodDocumentSaved, object: nil, queue: .main) { note in
                guard let url = note.object as? URL else { return }
                MainActor.assumeIsolated { saved(url) }
            }
        }

        deinit {
            if let token { NotificationCenter.default.removeObserver(token) }
        }
    }

    @ObservationIgnored private var saves: SaveWatch?

    /// What the phone keeps of a file besides the file follows it at once:
    /// the picture of its first page (Home, the widgets), and the words the
    /// Library and the phone's own search find it by. They kept what had been
    /// redacted until the app was next opened, and the picture until the
    /// file was (2027-01-01).
    private func documentSaved(at url: URL) {
        let place = Self.place(of: url)
        if let recent = recent(at: url) {
            // A document in a window of its own is not one of this Library's.
            let pdf = everyDocument.first { $0.url.map(Self.place) == place }?.pdf ?? PDFDocument(url: url)
            if let pdf, !pdf.isEncrypted {
                _ = writeThumbnail(of: pdf, id: recent.id)
            } else if let picture = recent.thumbnailURL {
                // Protected now: nothing of it is shown outside it.
                try? FileManager.default.removeItem(at: picture)
            }
            recents = store.load()
            WidgetCenter.shared.reloadAllTimelines()
        }
        if isInLibrary(url) { indexNow() }
    }

    // MARK: - Listing

    func refresh() {
        recents = store.load()
        LibraryFiles.purge(root: documentsFolder)
        forgetListings()
        filesVersion += 1
        documents = listDocuments()
        readArrivals()
        starred = stars.load()
        listFolder()
    }

    /// The listing of the chosen folder under way, and whether another was
    /// asked for meanwhile.
    @ObservationIgnored private var listing: (id: UUID, again: Bool)?
    /// The index was read while the folder was not known yet: its files are
    /// read once it is.
    @ObservationIgnored private var indexWaits = false
    /// The system says the chosen folder is not there any more.
    @ObservationIgnored private var folderIsGone = false

    /// Lists the chosen folder, away from the main thread: one in iCloud Drive
    /// or OneDrive is fetched as it is listed. It was done in `refresh()`, each
    /// time the app came to the front, and with a bad connection the app stood
    /// still as it started, where iOS may end it (2027-01-02). What was listed
    /// before stays on screen until the new list is there.
    private func listFolder() {
        guard ChosenFolder.isChosen else {
            listing = nil
            chosenFolder = nil
            folderFiles = []
            if indexWaits { indexNow() }
            return
        }
        guard listing == nil else {
            listing?.again = true
            return
        }
        let id = UUID()
        listing = (id, false)
        Task {
            let found = await Task.detached(priority: .userInitiated) { LibraryListing.chosenFolder() }.value
            // Another folder was chosen, or none, while this one was listed.
            guard let done = listing, done.id == id else { return }
            listing = nil
            chosenFolder = found.folder
            folderFiles = found.files
            folderIsGone = found.folder == nil && !found.away
            if done.again { listFolder() }
            if indexWaits { indexNow() }
        }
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
            var unreadable: [String] = []
            for url in urls {
                if let bytes = try? await ChosenFolder.bytes(of: url) {
                    files.append((url.lastPathComponent, bytes))
                } else {
                    unreadable.append(url.lastPathComponent)
                }
            }
            do {
                let made = try await PDFMaker.make(fromFiles: files, unreadable: unreadable)
                let name = urls.count == 1 ? urls[0].deletingPathExtension().lastPathComponent : String(localized: "Combined")
                let url = try adopt(bytes: made.bytes, name: name, open: made.note == nil)
                // Read first, then the PDF opens: a document coming up at
                // the same moment would take the message off the screen.
                if let note = made.note { leftOut = LeftOut(note: note, url: url) }
            } catch {
                self.error = PagesModel.describe(error)
            }
        }
    }

    /// Said when a PDF was made without some of what was chosen for it.
    struct LeftOut {
        let note: String
        /// The PDF that was made, opened once this has been read.
        let url: URL
    }

    var leftOut: LeftOut?

    // MARK: - Just added

    /// Moves what the share extension left in the Inbox into Documents,
    /// under a name that is not taken, and reads the new files into the index.
    ///
    /// One new file opens by itself: the person shared it to read it. It
    /// waits under "Just added" instead when `mayOpen` is false (another
    /// screen is in front) or when the open document is being worked on.
    /// Several are listed there, on Home, each new until it is opened.
    func takeInbox(mayOpen: Bool = true, now: Date = .now) {
        var moved: [URL] = []
        for (index, file) in ShareInbox.waiting(in: inboxURL, now: now).enumerated() {
            let destination = freeName(for: file.lastPathComponent, in: documentsFolder)
            guard (try? FileManager.default.moveItem(at: file, to: destination)) != nil else { continue }
            // The day it arrived is the date the Library lists it by: newest
            // first, it is then at the top, the last one shared first.
            ShareInbox.stamp(destination, now.addingTimeInterval(-Double(index) / 100))
            moved.append(destination)
        }
        guard !moved.isEmpty else { return }
        tookArrivals = true
        ArrivalNotice.withdraw()
        let new = moved.map { Arrival(path: LibraryFiles.relativePath(of: $0, in: documentsFolder), date: now) }
        arrivalsStore.save(new + arrivalsStore.load())
        forgetListings()
        filesVersion += 1
        documents = listDocuments()
        readArrivals()
        indexNow()

        let asked = now.timeIntervalSince(lastAsked) < Self.wakingTime
        let busy = opened.map { $0.isEdited || $0.screen.isBusy } ?? false
        if new.count == 1, mayOpen, !asked, !busy {
            zoomSource = nil
            open(url: moved[0], arrived: true)
            openedByItself = (new[0], now)
        } else if opened == nil, mayOpen, !asked {
            homeRequests += 1
        } else {
            notice = "\(new.count) new files are waiting under Just added"
        }
    }

    /// The person asked for something else as the app woke: a shared file
    /// that had just opened by itself goes back to Just added, still new.
    private func askedForSomething(now: Date = .now) {
        lastAsked = now
        if let last = openedByItself, now.timeIntervalSince(last.at) < Self.wakingTime {
            arrivalsStore.save([last.arrival] + arrivalsStore.load().filter { $0.path != last.arrival.path })
            readArrivals()
        }
        openedByItself = nil
    }

    /// The list as kept, without files that are gone.
    private func readArrivals() {
        let kept = arrivalsStore.load()
        let here = Set(documents.map(\.relativePath))
        let live = kept.filter { here.contains($0.path) }
        if live.count != kept.count { arrivalsStore.save(live) }
        arrivals = live
    }

    /// The files under "Just added", the last one shared first.
    var justAdded: [LocalDocument] {
        guard !arrivals.isEmpty else { return [] }
        let new = Set(arrivals.map(\.path))
        return documents.filter { new.contains($0.relativePath) }
    }

    func isNew(_ local: LocalDocument) -> Bool {
        arrivals.contains { $0.path == local.relativePath }
    }

    private func forgetArrival(at url: URL) {
        let path = LibraryFiles.relativePath(of: url, in: documentsFolder)
        guard arrivals.contains(where: { $0.path == path }) else { return }
        arrivals.removeAll { $0.path == path }
        arrivalsStore.save(arrivals)
    }

    /// "Clear": the files stay in My documents, and are no longer new.
    func clearArrivals() {
        arrivals = []
        arrivalsStore.clear()
    }

    /// "Name.pdf", then "Name 2.pdf", "Name 3.pdf"…
    func freeName(for fileName: String, in folder: URL) -> URL {
        let base = (fileName as NSString).deletingPathExtension
        let ext = (fileName as NSString).pathExtension
        var candidate = folder.appending(path: FileNames.fitting(base, ext: ext))
        var n = 2
        while FileManager.default.fileExists(atPath: candidate.path) {
            candidate = folder.appending(path: FileNames.fitting(base, suffix: " \(n)", ext: ext))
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

    /// Whether a file is in My documents, or in one of its folders: not in
    /// the bin, nor in the Inbox where iOS leaves what other apps hand over.
    private func isKept(_ url: URL) -> Bool {
        let root = Self.place(of: documentsFolder)
        let path = Self.place(of: url)
        guard path.hasPrefix(root + "/") else { return false }
        let inside = path.dropFirst(root.count + 1).split(separator: "/")
        guard inside.count > 1, let top = inside.first else { return true }
        return !top.hasPrefix(".") && !LibraryFiles.systemFolders.contains(String(top))
    }

    /// Whether a file is one the Library already keeps: in My documents, in
    /// the chosen folder, or a copy of it already added (same name and size).
    func isInLibrary(_ url: URL?, size: Int? = nil) -> Bool {
        guard let url else { return true }
        if isKept(url) { return true }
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
    /// cloud drive's PDF) in My documents. It may have to be fetched first,
    /// so it is read away from the main thread, and asked for once.
    @discardableResult
    func addToLibrary(url: URL) async -> URL? {
        guard adding.insert(url).inserted else { return nil }
        defer { adding.remove(url) }
        if !Self.isOwn(url) { notice = "Adding…" }
        do {
            let bytes = try await ChosenFolder.bytes(of: url)
            let added = try adopt(bytes: bytes, name: url.deletingPathExtension().lastPathComponent, open: false)
            notice = "Added to My documents"
            return added
        } catch {
            self.error = LocalizedStringKey(error.localizedDescription)
            return nil
        }
    }

    /// The same for a recent document: where it is now is asked first.
    func addToLibrary(_ recent: RecentDocument) async {
        let url = await Task.detached(priority: .userInitiated) { recent.resolveURL() }.value
        guard let url else {
            error = Self.notFound
            return
        }
        await addToLibrary(url: url)
    }

    /// The files on their way into My documents.
    @ObservationIgnored private var adding: Set<URL> = []

    // MARK: - The index

    /// Opens the index file (or starts a new one) and reads what it holds.
    func prepareIndex() async {
        guard indexer == nil else { return }
        do {
            let index = try await LibraryIndex.open(at: indexURL)
            let indexer = LibraryIndexer(index: index, documentsFolder: documentsFolder)
            self.indexer = indexer
            // The chosen folder's as far as they are listed: the run after the
            // listing reads the rest.
            let own = LibraryListing.files(documentsFolder: documentsFolder, chosen: nil)
            await indexer.reloadCatalog(files: own + folderFiles)
        } catch {
            self.error = LocalizedStringKey(error.localizedDescription)
        }
    }

    /// Reads new and changed files into the index, now.
    func indexNow() {
        guard let indexer else { return }
        // Until the folder is found its files are not there to be read, and
        // not gone either: My documents is read now, and the folder when it
        // is listed (`listFolder`).
        let unknown = chosenFolder == nil && ChosenFolder.isChosen
        indexWaits = unknown && listing != nil
        indexer.run(chosen: chosenFolder, folderAway: unknown && !folderIsGone)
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
            // A listing under way is of the folder chosen before.
            listing = nil
            chosenFolder = ChosenFolder(url: url)
            folderFiles = []
            folderIsGone = false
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
        let unlisted = listing != nil || folderFiles.isEmpty
        ChosenFolder.forget()
        refresh()
        await indexer?.forget(keys: Array(Set(keys)))
        // Not all of its documents were known here: a run finds the others.
        if unlisted { indexNow() }
    }

    // MARK: - Opening

    /// Opens a file where it is and remembers it; at `page` (from one)
    /// when a search hit asked for it. A file of the app's own opens at
    /// once. One from elsewhere (iCloud, OneDrive, a USB stick, another
    /// app) may have to be fetched first, so it is read away from the main
    /// thread and the app stays alive while it comes.
    ///
    /// `arrived` says it just came in from another app; `quickly` is what to
    /// do with it once it is open (Sign, Summarize…).
    func open(url: URL, page: Int? = nil, arrived: Bool = false, quickly option: QuickOption? = nil) {
        // A Word, Excel or PowerPoint file, text, sound or film: shown as it is.
        guard OtherFiles.opensInEditor(url) else {
            preview(url)
            return
        }
        looking = nil
        // Already here with work not saved: that one comes to the front. The
        // file as it is on disk would show without the work, and saving it
        // later would then write over what was saved first.
        if let held = held(at: url) {
            bringBack(held, page: page, arrived: arrived, quickly: option)
            return
        }
        guard !Self.isOwn(url) else {
            do {
                let model = try DocumentModel(url: url)
                model.arrived = arrived
                model.quickOption = option
                show(model, page: page)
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
                if let held = held(at: url) {
                    model.close()
                    bringBack(held, page: page, arrived: arrived, quickly: option)
                    return
                }
                arriving = nil
                model.arrived = arrived
                model.quickOption = option
                if askWhenOpened {
                    askWhenOpened = false
                    model.asksZood = true
                }
                show(model, page: page)
            } catch {
                // Given up for something else: nobody waits for it any more.
                guard arriving == url else { return }
                arriving = nil
                askWhenOpened = false
                self.error = LocalizedStringKey(error.localizedDescription)
            }
        }
    }

    /// The document of this file that holds work the file does not have.
    private func held(at url: URL) -> DocumentModel? {
        let place = Self.place(of: url)
        return everyDocument.first { model in
            guard let own = model.url, Self.place(of: own) == place else { return false }
            return model !== opened || model.isEdited || model.holdsWork
        }
    }

    /// A document with work not saved comes to the front as it was left.
    private func bringBack(_ model: DocumentModel, page: Int?, arrived: Bool, quickly option: QuickOption?) {
        leftUnsaved.removeAll { $0 === model }
        inProgress.removeAll { $0 === model }
        arriving = nil
        if let page, page > 0 { model.currentPage = page - 1 }
        if arrived { model.arrived = true }
        if let option { model.quickOption = option }
        if askWhenOpened {
            askWhenOpened = false
            model.asksZood = true
        }
        opened = model
        if let url = model.url { forgetArrival(at: url) }
        Task {
            if !model.isReady { await model.load() }
            await remember(model)
        }
    }

    /// A file that is neither a PDF nor a picture, being shown by the
    /// system's previewer: the copy of it in the app's temporary folder.
    private(set) var previewing: URL?

    /// Shows a file the editor does not open, as it is (`OtherFiles`). It may
    /// have to be fetched first (iCloud, OneDrive), so it is copied away
    /// from the main thread.
    private func preview(_ url: URL) {
        let turn = UUID()
        looking = turn
        arriving = nil
        notice = "Opening…"
        Task {
            do {
                let copy = try await Task.detached(priority: .userInitiated) { try OtherFiles.copy(url) }.value
                // Something else was opened meanwhile: that one stays.
                guard looking == turn else { return OtherFiles.discard(copy) }
                looking = nil
                endPreview()
                previewing = copy
                if askWhenOpened {
                    askWhenOpened = false
                    error = "Open a PDF first, then ask ZOOD about it."
                }
            } catch {
                guard looking == turn else { return }
                looking = nil
                askWhenOpened = false
                self.error = LocalizedStringKey(error.localizedDescription)
            }
        }
    }

    /// The previewer was closed: its copy goes.
    func endPreview() {
        guard let copy = previewing else { return }
        previewing = nil
        OtherFiles.discard(copy)
    }

    /// A file from outside the app that is being fetched to be opened.
    private(set) var arriving: URL?
    /// A file whose place is being asked for, to be opened (`look`), or that
    /// is being copied to be shown (`preview`).
    @ObservationIgnored private var looking: UUID?
    /// Ask ZOOD was asked for while its document was still arriving.
    @ObservationIgnored private var askWhenOpened = false

    private func show(_ model: DocumentModel, page: Int?) {
        if let page, page > 0 {
            model.currentPage = page - 1
        }
        arriving = nil
        opened = model
        if let url = model.url { forgetArrival(at: url) }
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
        guard Self.pathElsewhere(recent) != nil else {
            guard let url = recent.resolveURL() else {
                error = "This file is no longer where it was."
                try? store.forget(id: recent.id)
                refresh()
                return
            }
            open(url: url)
            return
        }
        look { recent.resolveURL() } then: { [weak self] url in
            guard let self else { return }
            guard let url else {
                // OneDrive signed out, or no connection, looks the same as a
                // file that is gone: it stays on the list, where the person
                // can take it off.
                self.error = Self.notFound
                return
            }
            self.open(url: url)
        }
    }

    private static let notFound: LocalizedStringKey =
        "This file could not be found. It may have been moved or deleted, or its drive may not be connected."

    /// Opens the document a scene had open when it went, by the bookmark it
    /// kept; nothing when it is gone.
    func open(bookmark: Data) {
        let last = RecentDocument(name: "", bookmark: bookmark, pageCount: 0)
        guard Self.pathElsewhere(last) != nil else {
            if let url = last.resolveURL() { open(url: url) }
            return
        }
        look { last.resolveURL() } then: { [weak self] url in
            if let url { self?.open(url: url) }
        }
    }

    /// Finds where a file outside the app is now, away from the main thread:
    /// iCloud and OneDrive may take their time to answer. Whatever is opened
    /// meanwhile stays.
    private func look(_ find: @escaping @Sendable () -> URL?, then: @escaping @MainActor (URL?) -> Void) {
        let turn = UUID()
        looking = turn
        arriving = nil
        notice = "Opening…"
        Task {
            let url = await Task.detached(priority: .userInitiated) { find() }.value
            guard looking == turn else { return }
            looking = nil
            if url == nil { askWhenOpened = false }
            then(url)
        }
    }

    func open(_ local: LocalDocument) {
        open(url: local.url)
    }

    /// Opens a file from "Just added": its quick options are over it, and the
    /// one chosen on the list, if any, is done as soon as it is ready.
    func open(new local: LocalDocument, quickly option: QuickOption? = nil) {
        zoomSource = nil
        open(url: local.url, arrived: true, quickly: option)
    }

    /// Opens a document the index knows by its key, at a page.
    func open(key: String, page: Int? = nil) {
        guard key.hasPrefix(LibrarySource.folder.keyPrefix) else {
            open(LibraryListing.url(for: key, documentsFolder: documentsFolder, chosen: nil), key: key, page: page)
            return
        }
        let (documents, chosen) = (documentsFolder, chosenFolder)
        // As the app starts the folder is not known yet (`listFolder`).
        look { LibraryListing.url(for: key, documentsFolder: documents, chosen: chosen ?? ChosenFolder.current()) } then: { [weak self] url in
            self?.open(url, key: key, page: page)
        }
    }

    private func open(_ found: URL?, key: String, page: Int?) {
        guard let url = found else {
            error = "This file is no longer where it was."
            return
        }
        if url.pathExtension.lowercased() == "pdf" {
            open(url: url, page: page)
        } else {
            openPicture(at: url, key: key)
        }
    }

    /// A picture in the Library opens as a PDF made from it: one page, or
    /// every page of a TIFF.
    private func openPicture(at url: URL, key: String) {
        looking = nil
        arriving = url
        Task {
            do {
                let bytes = try await ChosenFolder.bytes(of: url, in: chosenFolder)
                let made = try await PDFMaker.make(fromFiles: [(url.lastPathComponent, bytes)])
                // Something else was opened meanwhile: that one stays.
                guard arriving == url else { return }
                arriving = nil
                let model = DocumentModel(bytes: made.bytes, name: url.deletingPathExtension().lastPathComponent)
                if askWhenOpened {
                    askWhenOpened = false
                    model.asksZood = true
                }
                opened = model
                await model.load()
                if let note = made.note { error = LocalizedStringKey(note) }
            } catch {
                // Given up for something else: nobody waits for it any more.
                guard arriving == url else { return }
                arriving = nil
                askWhenOpened = false
                self.error = PagesModel.describe(error)
            }
        }
    }

    /// A URL the app was asked to open: a file, or one of the app's own
    /// routes from a widget.
    func handle(_ url: URL) {
        if url.isFileURL {
            askedForSomething()
            open(url: url, arrived: true)
            return
        }
        if let route = AppRoute(url: url) {
            handle(route)
        }
    }

    /// One of the places a widget, a control, a Shortcut or a quick action
    /// sends the app.
    func handle(_ route: AppRoute) {
        askedForSomething()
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
            } else if arriving != nil || looking != nil {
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

    /// Closes the document on screen, with whatever it holds, and forgets
    /// the ones left unsaved: its file was deleted, "Delete everything", a
    /// fresh start.
    func closeDocument() {
        looking = nil
        discarding = true
        opened = nil
        discarding = false
        for left in leftUnsaved + inProgress { left.close() }
        leftUnsaved.removeAll()
        inProgress.removeAll()
        copies.update()
    }

    /// Closes these documents, with whatever they hold: their file was
    /// deleted. Any other that waits to be asked about goes on waiting.
    private func discard(_ gone: [DocumentModel]) {
        guard !gone.isEmpty else { return }
        for model in gone where model !== opened { model.close() }
        leftUnsaved.removeAll { model in gone.contains { $0 === model } }
        inProgress.removeAll { model in gone.contains { $0 === model } }
        if let open = opened, gone.contains(where: { $0 === open }) {
            discarding = true
            opened = nil
            discarding = false
        }
        copies.update()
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
            if opened !== model { model.close() }
            copies.update()
            return
        }
        inProgress.append(model)
        Task {
            await saveLeft(model)
            inProgress.removeAll { $0 === model }
            copies.update()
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
            notice = "Saved"
        } catch {
            if (try? adopt(bytes: model.bytes, name: model.name, open: false)) != nil {
                notice = error as? DocumentSaveError == .changedElsewhere
                    ? "The file was changed somewhere else, so yours was saved as a copy in My documents"
                    : "Saved as a copy in My documents"
            } else {
                // Neither its file nor a copy could be written: the question
                // comes back, so the work is not lost to one failed save.
                if opened !== model, !leftUnsaved.contains(where: { $0 === model }) { leftUnsaved.append(model) }
                self.error = LocalizedStringKey(error.localizedDescription)
                return
            }
        }
        if opened !== model { model.close() }
        refresh()
    }

    /// Keeps the work of the open document as a new file beside its own (in
    /// My documents, when its own is somewhere else), and goes on with that.
    func saveAsCopy(_ model: DocumentModel) async throws {
        let beside = model.url.flatMap { isKept($0) ? $0.deletingLastPathComponent() : nil }
        try await model.saveAsCopy(in: beside ?? documentsFolder)
        filesChanged()
        notice = "Saved as a copy in My documents"
        await remember(model)
    }

    /// Where unsaved work waits in case the app is ended.
    var unsavedFolder: URL {
        indexURL.deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Unsaved", directoryHint: .isDirectory)
    }

    /// The same place for the app's own Library, for a document window
    /// (it has no Library of its own).
    nonisolated static var defaultUnsavedFolder: URL {
        URL.applicationSupportDirectory.appending(path: "Unsaved", directoryHint: .isDirectory)
    }

    /// This run of the app. Every folder of copies it keeps is named with
    /// it, so the look for what an earlier run left behind never takes the
    /// copies of documents still open — in this window or another (an iPad
    /// can have several Library windows, and documents in windows of their
    /// own).
    nonisolated static let launchID = UUID().uuidString
    @ObservationIgnored private let copiesID = UUID().uuidString
    /// This Library's own folder of copies.
    private var ownCopies: URL {
        unsavedFolder.appending(path: "\(Self.launchID)-\(copiesID)", directoryHint: .isDirectory)
    }

    /// The app goes to the background, where the system may end it: every
    /// document with unsaved changes is in `unsavedFolder` before that.
    /// Nothing of the person's own files changes. Pen strokes still on the
    /// canvas become part of the document first: someone who draws for a
    /// long while without putting the pen down would lose all of it.
    func keepUnsavedCopies() {
        if let opened, opened.screen.editor?.hasUncommittedInk == true || opened.typing.mayHaveTyped {
            let background = UIApplication.shared.beginBackgroundTask(withName: "Keep pen strokes")
            let editor = opened.screen.editor
            editor?.commitInk()
            Task {
                await editor?.settle()
                await opened.typing.keep()
                copies.writeNow()
                UIApplication.shared.endBackgroundTask(background)
            }
        }
        copies.writeNow()
    }

    /// "0-Name.pdf": the number keeps two documents of one name apart.
    nonisolated static func copyName(_ index: Int, _ name: String) -> String {
        let clean = LibraryFiles.cleanName(name)
        return "\(index)-\(clean.isEmpty ? "Document" : clean).pdf"
    }

    /// The app comes to the front. Copies an earlier run left behind (it was
    /// ended in the background with work unsaved) are brought into My
    /// documents, named "… (recovered)". This Library's own stay until their
    /// documents are saved or let go of: the app can end in front too.
    func takeUnsavedCopies() {
        let back = Self.broughtBack(leftIn: unsavedFolder, into: documentsFolder)
        guard !back.isEmpty else { return }
        documents = listDocuments()
        indexNow()
        keptCopies += back
    }

    /// The copies just brought back, said until the person puts the line away
    /// or opens one. The app starts on the document it had open, which is the
    /// original without the change; the line was up for three seconds, and
    /// after that nothing said where the work was (2026-12-31).
    var keptCopies: [URL] = []

    /// Everything under `root` that is not this run's goes into `documents`
    /// as "… (recovered)". Answers how many documents came back.
    nonisolated static func recoverCopies(leftIn root: URL, into documents: URL) -> Int {
        broughtBack(leftIn: root, into: documents).count
    }

    nonisolated private static func broughtBack(leftIn root: URL, into documents: URL) -> [URL] {
        let entries = (try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles])) ?? []
        var kept: [URL] = []
        for entry in entries where !entry.lastPathComponent.hasPrefix(launchID) {
            kept += broughtBack(from: entry, into: documents)
        }
        removeIfEmpty(root)
        return kept
    }

    /// Moves the PDF at `place`, or every PDF under it, into `documents` as
    /// "… (recovered)", and removes `place`. Answers how many were kept.
    nonisolated static func recover(from place: URL, into documents: URL) -> Int {
        broughtBack(from: place, into: documents).count
    }

    /// Said once the copy of a window that went is in My documents, with the
    /// files (`[URL]`): a Library still on screen tells the person.
    nonisolated static let keptFromAWindow = Notification.Name("ZoodKeptFromAWindow")

    nonisolated static func broughtBack(from place: URL, into documents: URL) -> [URL] {
        var isFolder: ObjCBool = false
        guard FileManager.default.fileExists(atPath: place.path, isDirectory: &isFolder) else { return [] }
        var files: [URL] = []
        if isFolder.boolValue {
            if let walker = FileManager.default.enumerator(at: place, includingPropertiesForKeys: nil) {
                for case let file as URL in walker where file.pathExtension.lowercased() == "pdf" {
                    files.append(file)
                }
            }
        } else if place.pathExtension.lowercased() == "pdf" {
            files = [place]
        }
        // The one word is what is translated, as on the computer: "Lease
        // (مسترجع).pdf". It was in English in the Arabic app.
        let word = String(localized: "recovered")
        var kept: [URL] = []
        for file in files {
            var base = file.deletingPathExtension().lastPathComponent
            // "0-Name": the number only kept two copies of one name apart.
            if let dash = base.firstIndex(of: "-"), dash != base.startIndex, base[..<dash].allSatisfy(\.isNumber) {
                base = String(base[base.index(after: dash)...])
            }
            let target = LibraryFiles.freeURL(for: "\(base) (\(word)).pdf", in: documents, isFolder: false)
            if (try? FileManager.default.moveItem(at: file, to: target)) != nil { kept.append(target) }
        }
        try? FileManager.default.removeItem(at: place)
        return kept
    }

    nonisolated static func removeIfEmpty(_ folder: URL) {
        if let left = try? FileManager.default.contentsOfDirectory(atPath: folder.path), left.isEmpty {
            try? FileManager.default.removeItem(at: folder)
        }
    }

    // MARK: - Remembering

    /// Adds the document to the recents with a thumbnail of its first page,
    /// and tells the widgets and the Home Screen's quick actions. A
    /// protected document is not remembered.
    func remember(_ model: DocumentModel) async {
        guard model.isReady, model.metadata?.encrypted != true, let url = model.url else { return }
        guard let bookmark = try? url.bookmarkData(options: .minimalBookmark) else { return }
        let id = recent(at: url)?.id ?? UUID()
        let thumbnailFile = writeThumbnail(of: model.pdf, id: id)
        let entry = RecentDocument(id: id, name: model.name, bookmark: bookmark, lastOpened: .now,
                                   pageCount: model.pageCount, thumbnailFile: thumbnailFile)
        try? store.put(entry)
        recents = store.load()
        WidgetCenter.shared.reloadAllTimelines()
        QuickActions.update(lastDocument: entry)
        // The same file under another name it had. Each file of the list is
        // asked where it is now, and a drive may take its time to answer.
        let store = self.store
        let same = await Task.detached(priority: .utility) { store.sameFile(as: entry) }.value
        // One opened again since stays: that run takes this one off.
        let older = store.load().filter { same.contains($0.id) && $0.lastOpened <= entry.lastOpened }
        guard !older.isEmpty else { return }
        for one in older { try? store.forget(id: one.id) }
        recents = store.load()
        WidgetCenter.shared.reloadAllTimelines()
    }

    private func writeThumbnail(of pdf: PDFDocument?, id: UUID) -> String? {
        guard let page = pdf?.page(at: 0) else { return nil }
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
        readArrivals()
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
        // A new file renamed or moved is still new.
        let oldRelative = LibraryFiles.relativePath(of: old, in: documentsFolder)
        let newRelative = LibraryFiles.relativePath(of: new, in: documentsFolder)
        arrivalsStore.save(arrivalsStore.load().map { arrival in
            guard arrival.path == oldRelative || arrival.path.hasPrefix(oldRelative + "/") else { return arrival }
            return Arrival(path: newRelative + arrival.path.dropFirst(oldRelative.count), date: arrival.date)
        })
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

    /// The documents of these files, or of files inside these folders.
    private func held(under urls: [URL]) -> [DocumentModel] {
        let places = urls.map(Self.place)
        return everyDocument.filter { model in places.contains { Self.isAt(model.url, orUnder: $0) } }
    }

    /// Before a file on screen is renamed or moved: with changes not saved
    /// yet it stays put (they would be written to the old place); otherwise
    /// the answer is where it is open from, to open it again afterwards.
    private func openedPath(under urls: [URL]) throws -> String? {
        let mine = held(under: urls)
        if mine.contains(where: { $0 !== opened || $0.isEdited || $0.holdsWork }) {
            throw LibraryFileError.openWithChanges
        }
        return mine.first?.url.map(Self.place)
    }

    /// Opens the document again where it went.
    private func reopen(_ openPath: String?, from old: URL, to new: URL) {
        guard let openPath else { return }
        let oldPath = Self.place(of: old)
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

    /// Moves files and folders, each with its star and its tags. When one
    /// cannot go, the others still do, and the reason is said.
    func move(_ urls: [URL], into folder: URL) {
        let openPath: String?
        do {
            openPath = try openedPath(under: urls)
            try LibraryFiles.checkMove(urls, into: folder)
        } catch {
            report(error)
            filesChanged()
            return
        }
        var moved: [(old: URL, new: URL)] = []
        var refusal: (any Error)?
        for url in urls {
            do {
                guard let new = try LibraryFiles.move([url], into: folder).first else { continue }
                carry(from: url, to: new)
                moved.append((url, new))
            } catch {
                refusal = refusal ?? error
            }
        }
        filesChanged()
        for file in moved { reopen(openPath, from: file.old, to: file.new) }
        if let refusal {
            report(refusal)
        } else {
            notice = urls.count == 1 ? LocalizedStringKey("Moved") : LocalizedStringKey("Moved \(urls.count) items")
        }
    }

    /// Puts files or folders in Recently deleted; Undo brings them back.
    func trash(_ urls: [URL]) {
        var gone: [TrashedItem] = []
        for url in urls {
            let mine = held(under: [url])
            do {
                let key = LibrarySource.documents.keyPrefix + LibraryFiles.relativePath(of: url, in: documentsFolder)
                var tags: [String: [String]] = [:]
                for (known, list) in tagsUnder(key) { tags[String(known.dropFirst(key.count).drop { $0 == "/" })] = list }
                gone.append(try LibraryFiles.trash(url, root: documentsFolder, tags: tags))
                discard(mine)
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
    /// folder's bookmark (never the folder), the copies of cloud files and
    /// the cloud sign-ins (never the files in the drives), the signatures,
    /// the certificates, the person's details and the settings. Whatever the
    /// app starts to keep about the person has to go here too.
    func deleteEverything() async {
        closeDocument()
        await indexer?.deleteEverything()
        // Every PDF of My documents (its folders' too), Recently deleted, and
        // the folders left empty. Anything else someone put there stays.
        for document in documents {
            try? FileManager.default.removeItem(at: document.url)
        }
        try? FileManager.default.removeItem(at: LibraryFiles.trashFolder(root: documentsFolder))
        // The Word files and texts the app writes there (Batch, the scanner's
        // notes), which hold the documents' words but are not listed.
        for file in Self.files(in: documentsFolder) where ["docx", "txt"].contains(file.pathExtension.lowercased()) {
            try? FileManager.default.removeItem(at: file)
        }
        // The originals Sort with ZOOD puts aside for its Undo, what iOS
        // copied in from another app (its Inbox is iOS's: only emptied), and
        // unsaved work an earlier run of the app left.
        try? FileManager.default.removeItem(at: documentsFolder.appending(path: SortPlan.asideName))
        for file in Self.files(in: documentsFolder.appending(path: "Inbox")) { try? FileManager.default.removeItem(at: file) }
        try? FileManager.default.removeItem(at: unsavedFolder)
        LibraryFiles.removeEmptyFolders(in: documentsFolder)
        lastDeleted = []
        forgetListings()
        filesVersion += 1
        try? store.clear()
        try? searches.clear()
        try? stars.clear()
        try? FileManager.default.removeItem(at: inboxURL)
        clearArrivals()
        ArrivalNotice.turnOff()
        try? FileManager.default.removeItem(at: AppGroup.thumbnailsURL)
        try? FileManager.default.removeItem(at: indexURL.deletingLastPathComponent())
        ChosenFolder.forget()
        // Every setting there is, not a list of them: the list had missed the
        // theme, the layout and the computer the remote last reached. Only
        // "the welcome was seen" stays.
        let settings = Bundle.main.bundleIdentifier.flatMap { UserDefaults.standard.persistentDomain(forName: $0) } ?? [:]
        for key in settings.keys where key != SettingsKey.onboardingSeen {
            UserDefaults.standard.removeObject(forKey: key)
        }
        // In the Keychain: the autofill profile, the drawn signature and its
        // key, the certificates, and the sign-ins to the cloud drives.
        try? ProfileStore().delete()
        SignatureStore().delete()
        SigningIdentities().deleteEverything()
        CloudCenter.shared.forgetEverything()
        Self.deleteWorkingCopies()
        _ = AppRoute.takePending()
        indexer = nil
        refresh()
        WidgetCenter.shared.reloadAllTimelines()
        QuickActions.update(lastDocument: nil)
        await prepareIndex()
    }

    private static func files(in folder: URL) -> [URL] {
        (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
    }

    /// The copies of documents made in passing, to share, export or show
    /// one: in the temporary folder, which iOS empties only when it likes.
    private static func deleteWorkingCopies() {
        let ours = ["export-", "share-", "pages-", "remote-received", OtherFiles.folderPrefix]
        for item in files(in: FileManager.default.temporaryDirectory) {
            let name = item.lastPathComponent
            // "Make a PDF" names its copy's folder with a bare UUID.
            guard ours.contains(where: name.hasPrefix) || UUID(uuidString: name) != nil else { continue }
            try? FileManager.default.removeItem(at: item)
        }
    }
}
