import Foundation

/// A folder inside My documents, as the Library shows it: a card with its
/// name and how many PDFs are in it (inside its own folders too).
struct LibraryFolder: Identifiable, Hashable, Sendable {
    let url: URL
    let name: String
    let count: Int
    let modified: Date

    var id: URL { url }
}

/// Where My documents is open: its top, or one of its folders. The value
/// the navigation stacks push for a folder.
struct LibraryPlace: Hashable, Sendable {
    let url: URL
}

/// How My documents is put in order. Kept on the device.
enum LibrarySort: String, CaseIterable, Identifiable, Sendable {
    case date
    case name
    case size

    var id: String { rawValue }
}

/// My documents as pictures of first pages, or as a list of lines.
enum LibraryLayout: String, CaseIterable, Identifiable, Sendable {
    case grid
    case list

    var id: String { rawValue }
}

/// A file or folder put in Recently deleted: where it was, and when.
struct TrashedItem: Identifiable, Codable, Hashable, Sendable {
    let id: UUID
    /// Its name as it was ("Report.pdf", or a folder's name).
    let name: String
    /// Where it was, inside My documents ("Contracts/Report.pdf").
    let originalPath: String
    let deletedAt: Date
    let isFolder: Bool
    /// The tags its documents had, by their path inside it ("" for a file
    /// itself), so putting it back brings them back.
    var tags: [String: [String]]?

    var displayName: String { isFolder ? name : (name as NSString).deletingPathExtension }
}

/// What can go wrong moving files about, in the app's own words.
enum LibraryFileError: Error, Equatable {
    case emptyName
    case nameTaken
    case intoItself
    case notFound
    /// The document is on screen with changes not saved yet.
    case openWithChanges
}

/// The file work behind My documents: folders, renaming, copies, moving,
/// and Recently deleted, which keeps a deleted file for 30 days so a slip
/// can be undone. Everything stays inside the app's Documents folder; the
/// bin is a hidden folder there (`.Recently Deleted`), which neither the
/// Library's listing nor the Files app shows.
enum LibraryFiles {
    static let trashName = ".Recently Deleted"
    static let manifestName = "items.json"
    /// How long Recently deleted keeps a file.
    static let keepDays = 30
    /// Folders iOS itself makes in Documents, never shown as the person's.
    static let systemFolders: Set<String> = ["Inbox"]
    /// The deepest folder the Library walks into.
    static let maxDepth = 8
    /// The longest name a person can give, in characters.
    static let maxName = 120

    // MARK: - Listing

    /// The folders and PDFs directly inside `folder`, `root` being the top
    /// of My documents.
    static func contents(of folder: URL, root: URL) -> (folders: [LibraryFolder], files: [LocalDocument]) {
        let keys: [URLResourceKey] = [.isDirectoryKey, .isRegularFileKey, .fileSizeKey, .contentModificationDateKey]
        guard let urls = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: keys, options: [.skipsHiddenFiles]) else {
            return ([], [])
        }
        let atTop = folder.standardizedFileURL.path == root.standardizedFileURL.path
        var folders: [LibraryFolder] = []
        var files: [LocalDocument] = []
        for url in urls {
            guard let values = try? url.resourceValues(forKeys: Set(keys)) else { continue }
            if values.isDirectory == true {
                if atTop, systemFolders.contains(url.lastPathComponent) { continue }
                folders.append(LibraryFolder(url: url, name: url.lastPathComponent,
                                             count: allDocuments(in: url, root: root, depth: 1).count,
                                             modified: values.contentModificationDate ?? .distantPast))
            } else if values.isRegularFile == true, url.pathExtension.lowercased() == "pdf" {
                files.append(document(url, root: root, values: values))
            }
        }
        return (folders, files)
    }

    /// Every PDF in `folder` and its folders, `root` being the top of My documents.
    static func allDocuments(in folder: URL, root: URL, depth: Int = 0) -> [LocalDocument] {
        guard depth <= maxDepth else { return [] }
        let keys: [URLResourceKey] = [.isDirectoryKey, .isRegularFileKey, .fileSizeKey, .contentModificationDateKey]
        guard let urls = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: keys, options: [.skipsHiddenFiles]) else {
            return []
        }
        let atTop = depth == 0 && folder.standardizedFileURL.path == root.standardizedFileURL.path
        var found: [LocalDocument] = []
        for url in urls {
            guard let values = try? url.resourceValues(forKeys: Set(keys)) else { continue }
            if values.isDirectory == true {
                if atTop, systemFolders.contains(url.lastPathComponent) { continue }
                found += allDocuments(in: url, root: root, depth: depth + 1)
            } else if values.isRegularFile == true, url.pathExtension.lowercased() == "pdf" {
                found.append(document(url, root: root, values: values))
            }
        }
        return found
    }

    private static func document(_ url: URL, root: URL, values: URLResourceValues) -> LocalDocument {
        LocalDocument(url: url,
                      name: url.deletingPathExtension().lastPathComponent,
                      size: values.fileSize ?? 0,
                      modified: values.contentModificationDate ?? .distantPast,
                      relativePath: relativePath(of: url, in: root))
    }

    /// `url`'s path inside `root` ("Contracts/Report.pdf"), or its name when
    /// it is not inside.
    static func relativePath(of url: URL, in root: URL) -> String {
        let base = root.standardizedFileURL.path
        let path = url.standardizedFileURL.path
        return path.hasPrefix(base + "/") ? String(path.dropFirst(base.count + 1)) : url.lastPathComponent
    }

    static func sorted(_ files: [LocalDocument], by sort: LibrarySort) -> [LocalDocument] {
        switch sort {
        case .date: files.sorted { $0.modified > $1.modified }
        case .name: files.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        case .size: files.sorted { $0.size > $1.size }
        }
    }

    static func sorted(_ folders: [LibraryFolder], by sort: LibrarySort) -> [LibraryFolder] {
        switch sort {
        case .date: folders.sorted { $0.modified > $1.modified }
        case .name, .size: folders.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        }
    }

    // MARK: - Names

    /// A name a person typed, made safe for a file: no slashes or colons, no
    /// leading dot (that would hide it), trimmed, not too long.
    static func cleanName(_ typed: String) -> String {
        var name = typed.replacingOccurrences(of: "/", with: "-").replacingOccurrences(of: ":", with: "-")
        name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        while name.hasPrefix(".") { name.removeFirst() }
        return String(name.prefix(maxName)).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// "Name", then "Name 2", "Name 3"… for a file or a folder in `folder`.
    static func freeURL(for name: String, in folder: URL, isFolder: Bool) -> URL {
        let ext = isFolder ? "" : (name as NSString).pathExtension
        let base = isFolder ? name : (name as NSString).deletingPathExtension
        let make = { (n: Int) -> URL in
            let stem = n == 1 ? base : "\(base) \(n)"
            let full = ext.isEmpty ? stem : "\(stem).\(ext)"
            return folder.appending(path: full, directoryHint: isFolder ? .isDirectory : .notDirectory)
        }
        var n = 1
        var candidate = make(n)
        while FileManager.default.fileExists(atPath: candidate.path) && n < 10_000 {
            n += 1
            candidate = make(n)
        }
        return candidate
    }

    // MARK: - Changes

    /// A new, empty folder in `parent`; a name already there gets a number.
    @discardableResult
    static func createFolder(named typed: String, in parent: URL) throws -> URL {
        let name = cleanName(typed)
        guard !name.isEmpty else { throw LibraryFileError.emptyName }
        let url = freeURL(for: name, in: parent, isFolder: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    /// Renames a file (keeping its kind) or a folder. Refuses a name that is
    /// already taken rather than numbering it: the person chose that name.
    @discardableResult
    static func rename(_ url: URL, to typed: String) throws -> URL {
        let isFolder = url.hasDirectoryPath || (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true
        var name = cleanName(typed)
        if !isFolder {
            let ext = url.pathExtension
            if !ext.isEmpty, name.lowercased().hasSuffix("." + ext.lowercased()) {
                name = String(name.dropLast(ext.count + 1)).trimmingCharacters(in: .whitespaces)
            }
            guard !name.isEmpty else { throw LibraryFileError.emptyName }
            if !ext.isEmpty { name += "." + ext }
        }
        guard !name.isEmpty else { throw LibraryFileError.emptyName }
        let target = url.deletingLastPathComponent().appending(path: name, directoryHint: isFolder ? .isDirectory : .notDirectory)
        if target.standardizedFileURL.path == url.standardizedFileURL.path { return url }
        // Only the letters' case changing: the same file on a case-blind disk.
        let sameFile = target.standardizedFileURL.path.lowercased() == url.standardizedFileURL.path.lowercased()
        if !sameFile, FileManager.default.fileExists(atPath: target.path) { throw LibraryFileError.nameTaken }
        try FileManager.default.moveItem(at: url, to: target)
        return target
    }

    /// A copy beside the file: "Report 2.pdf".
    @discardableResult
    static func duplicate(_ url: URL) throws -> URL {
        let target = freeURL(for: url.lastPathComponent, in: url.deletingLastPathComponent(), isFolder: false)
        try FileManager.default.copyItem(at: url, to: target)
        return target
    }

    /// Refuses before anything is moved when one of these is `folder` itself
    /// or holds it: a folder never goes inside itself.
    static func checkMove(_ urls: [URL], into folder: URL) throws {
        let destination = folder.standardizedFileURL.path
        for url in urls {
            let source = url.standardizedFileURL.path
            if destination == source || destination.hasPrefix(source + "/") { throw LibraryFileError.intoItself }
        }
    }

    /// Moves files and folders into `folder`; a name already there gets a
    /// number. A folder never goes inside itself. Returns where each went.
    @discardableResult
    static func move(_ urls: [URL], into folder: URL) throws -> [URL] {
        try checkMove(urls, into: folder)
        let destination = folder.standardizedFileURL.path
        var moved: [URL] = []
        for url in urls {
            // Already there.
            if url.deletingLastPathComponent().standardizedFileURL.path == destination {
                moved.append(url)
                continue
            }
            let isFolder = (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true
            let target = freeURL(for: url.lastPathComponent, in: folder, isFolder: isFolder)
            try FileManager.default.moveItem(at: url, to: target)
            moved.append(target)
        }
        return moved
    }

    // MARK: - Recently deleted

    static func trashFolder(root: URL) -> URL {
        root.appending(path: trashName, directoryHint: .isDirectory)
    }

    private static func manifestURL(root: URL) -> URL {
        trashFolder(root: root).appending(path: manifestName)
    }

    /// What Recently deleted holds, newest first. The list file says where
    /// each thing was; anything in the bin the list has lost (a damaged or
    /// missing list) is still shown, under its name, so it can be put back
    /// and is cleared after 30 days like the rest: nothing is ever stranded.
    static func trashed(root: URL) -> [TrashedItem] {
        let listed: [TrashedItem] = (try? Data(contentsOf: manifestURL(root: root)))
            .flatMap { try? JSONDecoder.trash.decode([TrashedItem].self, from: $0) } ?? []
        // Only what is really there, and only plain names (never a path).
        var items = listed.filter {
            !$0.name.contains("/") && $0.name != ".." && $0.name != "."
                && FileManager.default.fileExists(atPath: storedURL(of: $0, root: root).path)
        }
        let known = Set(items.map(\.id))
        let keys: [URLResourceKey] = [.isDirectoryKey, .creationDateKey]
        let slots = (try? FileManager.default.contentsOfDirectory(at: trashFolder(root: root), includingPropertiesForKeys: keys)) ?? []
        for slot in slots {
            guard let id = UUID(uuidString: slot.lastPathComponent), !known.contains(id),
                  let inside = try? FileManager.default.contentsOfDirectory(at: slot, includingPropertiesForKeys: [.isDirectoryKey]),
                  let kept = inside.first else { continue }
            let isFolder = (try? kept.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true
            let deleted = (try? slot.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? .now
            items.append(TrashedItem(id: id, name: kept.lastPathComponent, originalPath: kept.lastPathComponent,
                                     deletedAt: deleted, isFolder: isFolder))
        }
        return items.sorted { $0.deletedAt > $1.deletedAt }
    }

    private static func save(_ items: [TrashedItem], root: URL) throws {
        try FileManager.default.createDirectory(at: trashFolder(root: root), withIntermediateDirectories: true)
        try JSONEncoder.trash.encode(items).write(to: manifestURL(root: root), options: .atomic)
    }

    /// Where an item is kept while it is in the bin.
    static func storedURL(of item: TrashedItem, root: URL) -> URL {
        trashFolder(root: root).appending(path: item.id.uuidString, directoryHint: .isDirectory).appending(path: item.name)
    }

    /// Puts a file or folder in Recently deleted.
    @discardableResult
    static func trash(_ url: URL, root: URL, tags: [String: [String]]? = nil, now: Date = .now) throws -> TrashedItem {
        guard FileManager.default.fileExists(atPath: url.path) else { throw LibraryFileError.notFound }
        let isFolder = (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true
        let item = TrashedItem(id: UUID(), name: url.lastPathComponent, originalPath: relativePath(of: url, in: root),
                               deletedAt: now, isFolder: isFolder, tags: tags?.isEmpty == false ? tags : nil)
        let stored = storedURL(of: item, root: root)
        try FileManager.default.createDirectory(at: stored.deletingLastPathComponent(), withIntermediateDirectories: true)
        try FileManager.default.moveItem(at: url, to: stored)
        // The file is already in its place in the bin, so the listing finds
        // it there without its record: its real record takes that one's place.
        var items = trashed(root: root).filter { $0.id != item.id }
        items.append(item)
        do {
            try save(items, root: root)
        } catch {
            // Never lose the file: put it back if the bin can't remember it.
            try? FileManager.default.moveItem(at: stored, to: url)
            throw error
        }
        return item
    }

    /// Brings an item back where it was (its folder made again if it went
    /// too); a name taken meanwhile gets a number. Returns where it is now.
    @discardableResult
    static func restore(_ item: TrashedItem, root: URL) throws -> URL {
        let stored = storedURL(of: item, root: root)
        guard FileManager.default.fileExists(atPath: stored.path) else { throw LibraryFileError.notFound }
        var parent = root.appending(path: item.originalPath).deletingLastPathComponent()
        // Never back into the bin, nor outside My documents.
        if !parent.standardizedFileURL.path.hasPrefix(root.standardizedFileURL.path) || parent.path.contains("/\(trashName)") {
            parent = root
        }
        try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true)
        let target = freeURL(for: item.name, in: parent, isFolder: item.isFolder)
        try FileManager.default.moveItem(at: stored, to: target)
        try? FileManager.default.removeItem(at: stored.deletingLastPathComponent())
        try save(trashed(root: root).filter { $0.id != item.id }, root: root)
        return target
    }

    /// Deletes an item from Recently deleted for good.
    static func deleteForever(_ item: TrashedItem, root: URL) throws {
        let stored = storedURL(of: item, root: root)
        try? FileManager.default.removeItem(at: stored.deletingLastPathComponent())
        try save(trashed(root: root).filter { $0.id != item.id }, root: root)
    }

    /// Removes the folders under `folder` that hold nothing (after their own
    /// empty folders went), never `folder` itself.
    static func removeEmptyFolders(in folder: URL, depth: Int = 0) {
        guard depth <= maxDepth,
              let children = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.isDirectoryKey], options: [.skipsHiddenFiles])
        else { return }
        for child in children where (try? child.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true {
            removeEmptyFolders(in: child, depth: depth + 1)
            if (try? FileManager.default.contentsOfDirectory(atPath: child.path))?.isEmpty == true {
                try? FileManager.default.removeItem(at: child)
            }
        }
    }

    /// Deletes for good what has been in the bin longer than `keepDays`.
    static func purge(root: URL, now: Date = .now) {
        let items = trashed(root: root)
        let limit = now.addingTimeInterval(-Double(keepDays) * 24 * 3600)
        let old = items.filter { $0.deletedAt < limit }
        guard !old.isEmpty else { return }
        for item in old {
            try? FileManager.default.removeItem(at: storedURL(of: item, root: root).deletingLastPathComponent())
        }
        try? save(items.filter { $0.deletedAt >= limit }, root: root)
    }
}

private extension JSONEncoder {
    static var trash: JSONEncoder {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        return encoder
    }
}

private extension JSONDecoder {
    static var trash: JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return decoder
    }
}
