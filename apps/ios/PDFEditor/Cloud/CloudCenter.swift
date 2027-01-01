import CryptoKit
import Foundation
import Observation
import UIKit

extension Notification.Name {
    /// A document was written over its file (`DocumentModel.save`); the
    /// object is the file's URL.
    static let zoodDocumentSaved = Notification.Name("app.warraq.ios.documentSaved")
}

/// The cloud files opened on this iPhone: each one's copy here, and the
/// drive file and version it came from, so a save goes back to the drive —
/// over that version only. When someone changed the file in the cloud in
/// the meantime, nothing is overwritten: the iPhone's version is saved
/// beside it as a copy.
///
/// A save that has not reached the drive yet is remembered (`Link.waiting`):
/// it is sent again when the app next comes to the front, and opening the
/// file from the drive again never writes the older version over it.
@MainActor @Observable
final class CloudCenter {
    static let shared = CloudCenter()

    struct Link: Codable, Hashable {
        let provider: CloudProvider
        var saved: CloudSaved
        /// Saved here and not in the drive yet. Optional, so the list an
        /// earlier version of the app kept still reads.
        var waiting: Bool?
    }

    enum Status: Equatable {
        case idle
        case saving(String)
        case saved(String)
        case failed(String)
    }

    /// The copy's place under `root` → where it came from. Not its whole
    /// path: iOS moves the app's folder at every update, and a link kept by
    /// whole path was lost there, so saves stopped going back to the drive.
    private(set) var links: [String: Link] = [:]
    private(set) var status: Status = .idle
    /// The accounts signed in, by provider, with the e-mail shown.
    private(set) var accounts: [CloudProvider: String] = [:]

    /// Where this center's copies are (`CloudCenter.root`; a test has its own).
    private let folder: URL
    private let drive: @MainActor (CloudProvider) -> any CloudDrive
    private var storeURL: URL { folder.appending(path: "links.json") }
    private var accountsURL: URL { folder.appending(path: "accounts.json") }
    @ObservationIgnored private var observers: [any NSObjectProtocol] = []
    /// How often each copy was saved in this run, so a save made while an
    /// earlier one is still on its way is sent after it.
    @ObservationIgnored private var saves: [String: Int] = [:]
    /// The copy's sender while it is at work: one at a time for each copy.
    @ObservationIgnored private var sending: [String: Task<Void, Never>] = [:]

    /// `listens`: hears the app's saves and sends what is still waiting. A
    /// test makes one that does not, on a folder and a drive of its own.
    init(folder: URL = CloudCenter.root, listens: Bool = true,
         drive: @escaping @MainActor (CloudProvider) -> any CloudDrive = { CloudDrives.drive($0) }) {
        self.folder = folder
        self.drive = drive
        if let data = try? Data(contentsOf: storeURL), let saved = try? JSONDecoder().decode([String: Link].self, from: data) {
            links = Self.placed(saved)
        }
        accounts = (try? JSONDecoder().decode([CloudProvider: String].self, from: Data(contentsOf: accountsURL))) ?? [:]
        for provider in CloudProvider.allCases where !CloudAuth.isSignedIn(provider) {
            accounts[provider] = nil
        }
        guard listens else { return }
        observers.append(NotificationCenter.default.addObserver(forName: .zoodDocumentSaved, object: nil, queue: .main) { note in
            guard let url = note.object as? URL else { return }
            MainActor.assumeIsolated { CloudCenter.shared.saved(url) }
        })
        observers.append(NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { CloudCenter.shared.sendWaiting() }
        })
        sendWaiting()
    }

    /// The links by their place under the folder. Before 2026-12-31 they were
    /// kept by whole path ("/var/…/Application Support/Cloud/onedrive/…"),
    /// which names the folder the app had then.
    private static func placed(_ links: [String: Link]) -> [String: Link] {
        var placed: [String: Link] = [:]
        for (key, link) in links {
            guard key.hasPrefix("/") else {
                placed[key] = link
                continue
            }
            guard let home = key.range(of: "/Application Support/Cloud/") else { continue }
            placed[String(key[home.upperBound...])] = link
        }
        return placed
    }

    /// The copy's place under the folder, or nil for a file that is not one.
    private func place(of url: URL) -> String? {
        let base = folder.standardizedFileURL.path
        let path = url.standardizedFileURL.path
        return path.hasPrefix(base + "/") ? String(path.dropFirst(base.count + 1)) : nil
    }

    /// Where the cloud copies live: Application Support, out of iCloud backups.
    static var root: URL {
        let base = (try? FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true))
            ?? FileManager.default.temporaryDirectory
        let url = base.appending(path: "Cloud", directoryHint: .isDirectory)
        if !FileManager.default.fileExists(atPath: url.path) {
            try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            var copy = url
            try? copy.setResourceValues(values)
        }
        return url
    }

    func signedIn(_ provider: CloudProvider, as email: String) {
        accounts[provider] = email
        persistAccounts()
        sendWaiting()
    }

    func signOut(_ provider: CloudProvider) {
        CloudAuth.signOut(provider)
        accounts[provider] = nil
        persistAccounts()
    }

    private func persistAccounts() {
        if let data = try? JSONEncoder().encode(accounts) {
            try? data.write(to: accountsURL, options: .atomic)
        }
    }

    /// "Delete everything": the copies, where they came from, and the
    /// sign-ins. The files in the drives are not touched.
    func forgetEverything() {
        for provider in CloudProvider.allCases { CloudAuth.signOut(provider) }
        accounts = [:]
        links = [:]
        saves = [:]
        status = .idle
        let kept = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        for item in kept { try? FileManager.default.removeItem(at: item) }
    }

    /// The name of the folder a drive's file is copied into: a hash of the
    /// whole key. A file's own number comes last in its key, after some 66
    /// letters naming the drive, so a key cut short gave every file of a work
    /// OneDrive the same folder, and two of one name the same copy.
    static func folderName(for key: String) -> String {
        SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    /// Fetches a drive's PDF into its copy here and answers the copy.
    func fetch(_ entry: CloudEntry, from provider: CloudProvider) async throws -> URL {
        // Changes saved here that the drive has not got yet go there first:
        // the copy they are in is about to be written over.
        let unsent = links.filter { $0.value.provider == provider && $0.value.saved.key == entry.key && $0.value.waiting == true }
        for place in unsent.keys {
            await send(place).value
            if links[place]?.waiting == true { throw CloudError.unsent }
        }
        let (saved, bytes) = try await drive(provider).open(entry.key)
        let home = folder.appending(path: provider.rawValue, directoryHint: .isDirectory)
            .appending(path: Self.folderName(for: entry.key), directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
        let name = saved.name.lowercased().hasSuffix(".pdf") ? saved.name : saved.name + ".pdf"
        let file = home.appending(path: name.replacingOccurrences(of: "/", with: "-"))
        try bytes.write(to: file, options: .atomic)
        if let place = place(of: file) {
            links[place] = Link(provider: provider, saved: saved)
            persist()
        }
        return file
    }

    func link(for url: URL?) -> Link? {
        url.flatMap { place(of: $0) }.flatMap { links[$0] }
    }

    /// A copy here was saved: it goes back to its drive.
    @discardableResult
    func saved(_ url: URL) -> Task<Void, Never>? {
        guard let place = place(of: url), links[place] != nil else { return nil }
        saves[place, default: 0] += 1
        links[place]?.waiting = true
        persist()
        return send(place)
    }

    /// Sends what an earlier save could not (no connection, the app closed
    /// on the way). Quiet when it still cannot: the person was told then.
    func sendWaiting() {
        for (place, link) in links where link.waiting == true {
            send(place, quietly: true)
        }
    }

    /// Sends a copy to its drive, one upload at a time. Two at once were
    /// both checked against the version before them, so the second found the
    /// first one's change and was put beside it as someone else's conflict.
    @discardableResult
    private func send(_ place: String, quietly: Bool = false) -> Task<Void, Never> {
        if let running = sending[place] { return running }
        let task = Task {
            let time = BackgroundTime(named: "Save to the cloud")
            let atStart = saves[place, default: 0]
            while links[place]?.waiting == true {
                let now = saves[place, default: 0]
                let sent = await upload(place, quietly: quietly && now == atStart)
                // Not sent, and nothing newer saved meanwhile: later.
                if !sent, saves[place, default: 0] == now { break }
            }
            sending[place] = nil
            time.end()
        }
        sending[place] = task
        return task
    }

    /// One upload of a copy as it is now. Answers whether the drive has it.
    private func upload(_ place: String, quietly: Bool) async -> Bool {
        guard let link = links[place] else { return false }
        let title = link.provider.title
        let count = saves[place, default: 0]
        func failed(_ words: String) -> Bool {
            if quietly { clearSaving() } else { status = .failed(words) }
            return false
        }
        let file = folder.appending(path: place)
        guard FileManager.default.fileExists(atPath: file.path) else {
            // The copy was deleted here: nothing to send.
            links[place] = nil
            persist()
            return false
        }
        let bytes: Data
        do {
            bytes = try Data(contentsOf: file)
        } catch {
            // There, and not to be read now (a locked phone): sent later.
            return failed(error.localizedDescription)
        }
        let cloud = drive(link.provider)
        status = .saving(title)
        do {
            let saved = try await cloud.saveRevision(link.saved.key, bytes: bytes, expected: link.saved.version)
            took(saved, at: place, count: count)
            status = .saved(String(localized: "Saved to \(title)"))
            return true
        } catch CloudError.conflict {
            // Never over someone else's change: this device's version goes beside it.
            let base = link.saved.name.replacingOccurrences(of: ".pdf", with: "", options: [.caseInsensitive, .backwards])
            let copyName = String(localized: "\(base) (from \(UIDevice.current.model)).pdf")
            guard let saved = try? await cloud.saveNew(folder: link.saved.parentKey, name: copyName, bytes: bytes) else {
                return failed(String(localized: "Someone changed this file in \(title), and your version could not be put beside it yet. It is kept on this device."))
            }
            took(saved, at: place, count: count)
            status = .failed(CloudError.conflict.localizedDescription)
            return true
        } catch CloudError.notFound {
            // Deleted in the drive: there is nothing to go back to, and it is
            // not tried again. Said even when the sending was quiet: until
            // now the person only knew there was no connection.
            links[place]?.waiting = nil
            persist()
            status = .failed(CloudError.notFound.localizedDescription)
            return false
        } catch CloudError.offline {
            return failed(String(localized: "No connection. Your changes are kept on this device and go to \(title) when you next open ZOOD PDF online."))
        } catch {
            return failed(error.localizedDescription)
        }
    }

    /// The drive has the copy as it was at save number `count`; one made
    /// since then is still waiting. A copy forgotten on the way stays so.
    private func took(_ saved: CloudSaved, at place: String, count: Int) {
        guard let link = links[place] else { return }
        links[place] = Link(provider: link.provider, saved: saved,
                            waiting: saves[place, default: 0] == count ? nil : true)
        persist()
    }

    private func clearSaving() {
        if case .saving = status { status = .idle }
    }

    /// Saves a file of the iPhone's as a new file in a drive's folder.
    func saveCopy(_ url: URL, to provider: CloudProvider, folder: String?) async throws {
        let bytes = try Data(contentsOf: url)
        status = .saving(provider.title)
        do {
            _ = try await drive(provider).saveNew(folder: folder, name: url.lastPathComponent, bytes: bytes)
            status = .saved(String(localized: "Saved to \(provider.title)"))
        } catch {
            status = .failed(error.localizedDescription)
            throw error
        }
    }

    func clearStatus() {
        if case .saving = status { return }
        status = .idle
    }

    private func persist() {
        if let data = try? JSONEncoder().encode(links) {
            try? data.write(to: storeURL, options: .atomic)
        }
    }
}

/// Time to finish what was begun when the person leaves the app: a save on
/// its way to a drive is not cut off by closing ZOOD right after it.
@MainActor
final class BackgroundTime {
    private var id = UIBackgroundTaskIdentifier.invalid

    init(named name: String) {
        id = UIApplication.shared.beginBackgroundTask(withName: name) { [weak self] in
            MainActor.assumeIsolated { self?.end() }
        }
    }

    func end() {
        guard id != .invalid else { return }
        UIApplication.shared.endBackgroundTask(id)
        id = .invalid
    }
}
