import CryptoKit
import Foundation
import UniformTypeIdentifiers

/// Where the Library's documents come from: the app's own Documents folder,
/// and a folder the person chose in Files or iCloud Drive, kept through a
/// security-scoped bookmark. Each gives its files a key — `documents/<name>`
/// or `folder/<path inside the folder>` — that the index stores and the
/// folder filter matches as a prefix.
enum LibrarySource: String, CaseIterable, Sendable {
    case documents
    case folder

    var keyPrefix: String { rawValue + "/" }

    /// The folder filter for this whole source.
    var folderFilter: String { rawValue }
}

/// A file one of the sources holds, as listed: no bytes read yet.
struct LibraryFile: Identifiable, Hashable, Sendable {
    let key: String
    let url: URL
    let name: String
    /// Whole milliseconds since the epoch, the same count as the desktop's.
    let modified: Int
    let size: Int
    let kind: LibraryFileKind

    var id: String { key }
    var source: LibrarySource? { LibrarySource.allCases.first { key.hasPrefix($0.keyPrefix) } }
}

/// What a file's name says it is.
enum LibraryFileKind: Sendable {
    case pdf
    case image

    static let imageExtensions: Set<String> = ["png", "jpg", "jpeg", "heic", "heif", "tif", "tiff", "gif", "bmp", "webp"]

    init?(url: URL) {
        let ext = url.pathExtension.lowercased()
        if ext == "pdf" {
            self = .pdf
        } else if Self.imageExtensions.contains(ext) {
            self = .image
        } else {
            return nil
        }
    }
}

/// The folder chosen in Files or iCloud Drive: its bookmark in the app's
/// defaults, resolved and held open while the Library reads it.
struct ChosenFolder: Sendable {
    static let bookmarkKey = "libraryFolderBookmark"

    let url: URL
    /// The folder's name, for the sidebar.
    var name: String { url.lastPathComponent }

    /// Remembers a folder the picker handed over.
    static func choose(_ url: URL) throws {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let bookmark = try url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil)
        UserDefaults.standard.set(bookmark, forKey: bookmarkKey)
    }

    static func forget() {
        UserDefaults.standard.removeObject(forKey: bookmarkKey)
    }

    /// Whether one was chosen. Where it is now is another question, and one
    /// that can wait for iCloud or OneDrive (`current()`).
    static var isChosen: Bool { UserDefaults.standard.data(forKey: bookmarkKey) != nil }

    /// The chosen folder, or nil when none was chosen or it is gone.
    static func current() -> ChosenFolder? { try? find() }

    /// The chosen folder, or nil when none was chosen; the system's reason
    /// when it is not found.
    static func find() throws -> ChosenFolder? {
        guard let bookmark = UserDefaults.standard.data(forKey: bookmarkKey) else { return nil }
        var stale = false
        let url = try URL(resolvingBookmarkData: bookmark, bookmarkDataIsStale: &stale)
        if stale, let fresh = try? url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil) {
            UserDefaults.standard.set(fresh, forKey: bookmarkKey)
        }
        return ChosenFolder(url: url)
    }

    /// Runs `body` with the folder readable.
    func withAccess<T>(_ body: (URL) throws -> T) rethrows -> T {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        return try body(url)
    }

    /// A file's bytes, read away from the main thread, with the chosen folder
    /// readable when there is one. iCloud or OneDrive may have to fetch the
    /// file first, and the screen stood still until it came. Every file picked
    /// in the Files window is read here (2027-01-02, rows P74 to P79): in turn
    /// with the drive, so that one still on its way is waited for.
    static func bytes(of url: URL, in folder: ChosenFolder? = nil) async throws -> Data {
        try await Task.detached(priority: .userInitiated) {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            guard let folder else { return try Self.coordinated(url) }
            return try folder.withAccess { _ in try Self.coordinated(url) }
        }.value
    }

    private static func coordinated(_ url: URL) throws -> Data {
        var bytes = Data()
        var readError: NSError?
        var innerError: (any Error)?
        NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &readError) { readURL in
            do { bytes = try Data(contentsOf: readURL) } catch { innerError = error }
        }
        if let innerError { throw innerError }
        if let readError { throw readError }
        return bytes
    }
}

/// Lists the sources' files, one `stat` each and never a byte of content,
/// within bounds: a folder of any size lists at most `maxFiles`, no deeper
/// than `maxDepth`.
enum LibraryListing {
    static let maxFiles = 4000
    static let maxDepth = 8

    static func files(documentsFolder: URL, chosen: ChosenFolder?) -> [LibraryFile] {
        var files = list(folder: documentsFolder, source: .documents, deep: true).files
        if let chosen {
            files += folderFiles(of: chosen).files
        }
        return files
    }

    /// The chosen folder and its files, or none when the system says it is
    /// `gone`; out of reach is another thing (`folderFiles`). Finding it and
    /// listing it both wait for iCloud or OneDrive when a part of it is not on
    /// the device: never called on the main thread, where iOS ends an app that
    /// stands still.
    static func chosenFolder() -> (folder: ChosenFolder?, files: [LibraryFile], gone: Bool) {
        do {
            guard let folder = try ChosenFolder.find() else { return (nil, [], false) }
            return (folder, folderFiles(of: folder).files, false)
        } catch {
            return (nil, [], isGone(error))
        }
    }

    /// The files of the chosen folder, and the keys of what cannot be read just
    /// now: all of it with OneDrive signed out, a folder in it, or a file iCloud
    /// has taken off this device. That was taken for an empty folder, and the
    /// phone's search forgot all that was read in it (2027-01-02). What the
    /// system says is not there is gone.
    static func folderFiles(of folder: ChosenFolder) -> (files: [LibraryFile], unread: Set<String>) {
        folder.withAccess { url in
            let listed = list(folder: url, source: .folder, deep: true)
            do {
                _ = try FileManager.default.contentsOfDirectory(atPath: url.path)
                return listed
            } catch {
                return (listed.files, isGone(error) ? listed.unread : [LibrarySource.folder.rawValue])
            }
        }
    }

    /// Whether a key is one of `unread`, or is in a folder that is.
    static func isUnread(_ key: String, _ unread: Set<String>) -> Bool {
        guard !unread.isEmpty else { return false }
        var place = Substring(key)
        while !unread.contains(String(place)) {
            guard let up = place.lastIndex(of: "/") else { return false }
            place = place[..<up]
        }
        return true
    }

    private static func isGone(_ error: any Error) -> Bool {
        let code = (error as? CocoaError)?.code
        return code == .fileReadNoSuchFile || code == .fileNoSuchFile
    }

    private static func list(folder: URL, source: LibrarySource, deep: Bool) -> (files: [LibraryFile], unread: Set<String>) {
        let keys: Set<URLResourceKey> = [.isRegularFileKey, .isDirectoryKey, .fileSizeKey, .contentModificationDateKey, .nameKey, .isHiddenKey,
                                         .ubiquitousItemDownloadingStatusKey]
        let base = folder.standardizedFileURL.path
        func key(of url: URL) -> String {
            let path = url.standardizedFileURL.path
            return source.keyPrefix + (path.hasPrefix(base + "/") ? String(path.dropFirst(base.count + 1)) : url.lastPathComponent)
        }
        var files: [LibraryFile] = []
        var unread: Set<String> = []
        let listing = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: Array(keys),
                                                     options: [.skipsHiddenFiles, .skipsPackageDescendants]) { url, error in
            if !isGone(error) { unread.insert(key(of: url)) }
            return true
        }
        guard let enumerator = listing else { return ([], []) }
        for case let url as URL in enumerator {
            if files.count >= maxFiles { break }
            if enumerator.level > (deep ? maxDepth : 1) {
                enumerator.skipDescendants()
                continue
            }
            guard let values = try? url.resourceValues(forKeys: keys) else {
                unread.insert(key(of: url))
                continue
            }
            if values.isDirectory == true {
                // iOS's own Inbox in Documents is not one of the person's folders.
                if !deep || (source == .documents && enumerator.level == 1 && LibraryFiles.systemFolders.contains(url.lastPathComponent)) {
                    enumerator.skipDescendants()
                }
                continue
            }
            guard values.isRegularFile == true, let kind = LibraryFileKind(url: url) else { continue }
            // An iCloud file not yet on this device is asked for, and read on
            // the run after it arrives, rather than waited for here.
            if let status = values.ubiquitousItemDownloadingStatus, status != .current {
                try? FileManager.default.startDownloadingUbiquitousItem(at: url)
                unread.insert(key(of: url))
                continue
            }
            let modified = values.contentModificationDate.map { Int(($0.timeIntervalSince1970 * 1000).rounded()) } ?? 0
            files.append(LibraryFile(key: key(of: url), url: url,
                                     name: url.deletingPathExtension().lastPathComponent,
                                     modified: modified, size: values.fileSize ?? 0, kind: kind))
        }
        return (files.sorted { $0.key < $1.key }, unread)
    }

    /// The file a key names now, or nil when it is gone.
    static func url(for key: String, documentsFolder: URL, chosen: ChosenFolder?) -> URL? {
        if key.hasPrefix(LibrarySource.documents.keyPrefix) {
            let url = documentsFolder.appending(path: String(key.dropFirst(LibrarySource.documents.keyPrefix.count)))
            guard isInside(url, documentsFolder) else { return nil }
            return FileManager.default.fileExists(atPath: url.path) ? url : nil
        }
        if key.hasPrefix(LibrarySource.folder.keyPrefix), let chosen {
            let url = chosen.url.appending(path: String(key.dropFirst(LibrarySource.folder.keyPrefix.count)))
            guard isInside(url, chosen.url) else { return nil }
            return chosen.withAccess { _ in FileManager.default.fileExists(atPath: url.path) } ? url : nil
        }
        return nil
    }

    /// A key can come from outside the app (a link another app opens), so it
    /// is never allowed to climb out of its folder with "..".
    static func isInside(_ url: URL, _ folder: URL) -> Bool {
        let base = folder.standardizedFileURL.path
        return url.standardizedFileURL.path.hasPrefix(base.hasSuffix("/") ? base : base + "/")
    }

    /// A file name for a key, safe for the thumbnails folder.
    static func thumbnailFile(for key: String) -> String {
        let digest = SHA256.hash(data: Data(key.utf8))
        return "key-" + digest.prefix(12).map { String(format: "%02x", $0) }.joined() + ".png"
    }
}
