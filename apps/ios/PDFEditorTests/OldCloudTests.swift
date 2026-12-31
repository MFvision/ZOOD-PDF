@testable import PDFEditor
import UIKit
import WarraqCore
import XCTest

import Observation

// One run only: the same tests on the cloud code as it was before this change
// (aeb50610), to see them fail there. Taken out again after the run.
@MainActor @Observable
final class OldCloudCenter {

    struct Link: Codable, Hashable {
        let provider: CloudProvider
        var saved: CloudSaved
        var waiting: Bool? { nil }
    }

    enum Status: Equatable {
        case idle
        case saving(String)
        case saved(String)
        case failed(String)
    }

    /// Path of the copy here → where it came from.
    private(set) var links: [String: Link] = [:]
    private(set) var status: Status = .idle
    /// The accounts signed in, by provider, with the e-mail shown.
    private(set) var accounts: [CloudProvider: String] = [:]

    private var storeURL: URL { folder.appending(path: "links.json") }
    private let folder: URL
    private let drive: @MainActor (CloudProvider) -> any CloudDrive
    init(folder: URL, listens: Bool, drive: @escaping @MainActor (CloudProvider) -> any CloudDrive) {
        self.folder = folder
        self.drive = drive
        if let data = try? Data(contentsOf: storeURL), let saved = try? JSONDecoder().decode([String: Link].self, from: data) {
            links = saved
        }
    }
    func sendWaiting() {}

    func signedIn(_ provider: CloudProvider, as email: String) {
        accounts[provider] = email
        persistAccounts()
    }

    func signOut(_ provider: CloudProvider) {
        CloudAuth.signOut(provider)
        accounts[provider] = nil
        persistAccounts()
    }

    private func persistAccounts() {
        if let data = try? JSONEncoder().encode(accounts) {
            try? data.write(to: folder.appending(path: "accounts.json"), options: .atomic)
        }
    }

    /// Fetches a drive's PDF into its copy here and answers the copy.
    func fetch(_ entry: CloudEntry, from provider: CloudProvider) async throws -> URL {
        let (saved, bytes) = try await drive(provider).open(entry.key)
        let home = folder.appending(path: provider.rawValue, directoryHint: .isDirectory)
            .appending(path: PKCE.base64url(Data(entry.key.utf8)).prefix(60).description, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
        let name = saved.name.lowercased().hasSuffix(".pdf") ? saved.name : saved.name + ".pdf"
        let file = home.appending(path: name.replacingOccurrences(of: "/", with: "-"))
        try bytes.write(to: file, options: .atomic)
        links[file.standardizedFileURL.path] = Link(provider: provider, saved: saved)
        persist()
        return file
    }

    func link(for url: URL?) -> Link? {
        guard let url else { return nil }
        return links[url.standardizedFileURL.path]
    }

    /// A copy here was saved: it goes back to its drive.
    @discardableResult
    func saved(_ url: URL) -> Task<Void, Never>? {
        guard let link = link(for: url) else { return nil }
        return Task { await upload(url, link: link) }
    }

    func upload(_ url: URL, link: Link) async {
        guard let bytes = try? Data(contentsOf: url) else { return }
        let cloud = drive(link.provider)
        status = .saving(link.provider.title)
        do {
            let saved = try await cloud.saveRevision(link.saved.key, bytes: bytes, expected: link.saved.version)
            links[url.standardizedFileURL.path] = Link(provider: link.provider, saved: saved)
            persist()
            status = .saved(String(localized: "Saved to \(link.provider.title)"))
        } catch CloudError.conflict {
            // Never over someone else's change: the iPhone's version goes beside it.
            let base = link.saved.name.replacingOccurrences(of: ".pdf", with: "", options: [.caseInsensitive, .backwards])
            let copyName = String(localized: "\(base) (from iPhone).pdf")
            if let saved = try? await cloud.saveNew(folder: link.saved.parentKey, name: copyName, bytes: bytes) {
                links[url.standardizedFileURL.path] = Link(provider: link.provider, saved: saved)
                persist()
                status = .failed(CloudError.conflict.localizedDescription)
            } else {
                status = .failed(CloudError.conflict.localizedDescription)
            }
        } catch {
            status = .failed(error.localizedDescription)
        }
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

/// A drive in memory: what a file is, at which version, and what was made
/// beside it. A save checks the version it was made from, as OneDrive does.
private actor FakeDrive: CloudDrive {
    struct File {
        var name: String
        var version: Int
        var bytes: Data
    }

    nonisolated let provider = CloudProvider.onedrive
    private(set) var files: [String: File]
    /// Names of the files made beside another ("… (from iPhone).pdf").
    private(set) var made: [String] = []
    private var online = true
    private var takesNewFiles = true

    init(_ files: [String: File]) { self.files = files }

    func go(online: Bool) { self.online = online }
    func refuseNewFiles() { takesNewFiles = false }
    func changedElsewhere(_ key: String, _ text: String) {
        files[key]?.bytes = Data(text.utf8)
        files[key]?.version += 1
    }
    func text(_ key: String) -> String? { files[key].map { String(decoding: $0.bytes, as: UTF8.self) } }

    private func saved(_ key: String) throws -> CloudSaved {
        guard let file = files[key] else { throw CloudError.notFound }
        return CloudSaved(key: key, name: file.name, version: String(file.version), parentKey: "folder")
    }

    func account() -> String { "someone" }
    func list(folder _: String?, next _: String?) -> CloudListing { CloudListing(entries: [], next: nil) }
    func search(_: String, next _: String?) -> CloudListing { CloudListing(entries: [], next: nil) }

    func open(_ key: String) throws -> (saved: CloudSaved, bytes: Data) {
        guard online else { throw CloudError.offline }
        return (try saved(key), files[key]?.bytes ?? Data())
    }

    func saveRevision(_ key: String, bytes: Data, expected: String?) async throws -> CloudSaved {
        // An upload takes a while, and another can come in meanwhile.
        try await Task.sleep(for: .milliseconds(120))
        guard online else { throw CloudError.offline }
        guard let file = files[key] else { throw CloudError.notFound }
        guard expected == String(file.version) else { throw CloudError.conflict }
        files[key] = File(name: file.name, version: file.version + 1, bytes: bytes)
        return try saved(key)
    }

    func saveNew(folder _: String?, name: String, bytes: Data) throws -> CloudSaved {
        guard online, takesNewFiles else { throw CloudError.offline }
        let key = "new-\(made.count)"
        made.append(name)
        files[key] = File(name: name, version: 1, bytes: bytes)
        return try saved(key)
    }
}

/// The copies of cloud files on this device, and "Delete everything"
/// (faults P2 and P23 of the break-test of 2026-12-31).
@MainActor
final class OldCloudTests: XCTestCase {
    private var folder: URL!

    override func setUp() async throws {
        folder = try PartB.folder()
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: folder)
    }

    private func until(_ seconds: TimeInterval = 40, _ done: () -> Bool) async throws -> Bool {
        let deadline = Date(timeIntervalSinceNow: seconds)
        while Date() < deadline {
            if done() { return true }
            try await Task.sleep(for: .milliseconds(50))
        }
        return done()
    }

    // MARK: - Cloud copies

    /// OneDrive for work: a drive's number is some 66 letters, the same for
    /// every file in it; the file's own comes after.
    private static let workDrive = "b!Xk3v9QmT7kW1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT1uV2wX3yZ4aB5cD6eF7gH8iJ"
    private var first: String { OneDriveClient.key(drive: Self.workDrive, item: "01ABCDEFGHIJKLMNOPQRSTUVWX234567AA") }
    private var second: String { OneDriveClient.key(drive: Self.workDrive, item: "01ZYXWVUTSRQPONMLKJIHGFEDC765432BB") }

    private func drive() -> FakeDrive {
        FakeDrive([first: .init(name: "Invoice.pdf", version: 1, bytes: Data("first".utf8)),
                   second: .init(name: "Invoice.pdf", version: 1, bytes: Data("second".utf8))])
    }

    private func center(_ drive: FakeDrive) -> OldCloudCenter {
        OldCloudCenter(folder: folder, listens: false) { _ in drive }
    }

    private func entry(_ key: String) -> CloudEntry { CloudEntry(key: key, name: "Invoice.pdf", kind: .pdf) }

    private func text(_ url: URL) throws -> String { String(decoding: try Data(contentsOf: url), as: UTF8.self) }

    private func edit(_ url: URL, _ text: String) throws { try Data(text.utf8).write(to: url, options: .atomic) }

    func testTwoCloudFilesOfOneNameHaveCopiesOfTheirOwn() async throws {
        let drive = drive(), center = center(drive)
        let one = try await center.fetch(entry(first), from: .onedrive)
        let two = try await center.fetch(entry(second), from: .onedrive)
        XCTAssertNotEqual(one, two)
        XCTAssertEqual(try text(one), "first")
        XCTAssertEqual(try text(two), "second")

        // What is saved in one goes back to that one.
        try edit(one, "first, signed")
        await center.saved(one)?.value
        let left = await drive.text(first), right = await drive.text(second)
        XCTAssertEqual(left, "first, signed")
        XCTAssertEqual(right, "second", "the other file in the drive is not touched")
    }

    func testTwoSavesInARowAreNotTakenForSomeoneElsesChange() async throws {
        let drive = drive(), center = center(drive)
        let copy = try await center.fetch(entry(first), from: .onedrive)
        try edit(copy, "one change")
        let sending = center.saved(copy)
        try await Task.sleep(for: .milliseconds(30))
        try edit(copy, "two changes")
        center.saved(copy)
        await sending?.value
        let there = await drive.text(first), made = await drive.made
        XCTAssertEqual(there, "two changes", "the last save is the one in the drive")
        XCTAssertEqual(made, [], "no copy beside it")
        XCTAssertEqual(center.link(for: copy)?.waiting, nil)
    }

    func testAChangeNotSentYetIsNotWrittenOverByOpeningTheFileAgain() async throws {
        let drive = drive(), center = center(drive)
        let copy = try await center.fetch(entry(first), from: .onedrive)
        await drive.go(online: false)
        try edit(copy, "changed on the plane")
        await center.saved(copy)?.value
        guard case .failed = center.status else { return XCTFail("the person is told: \(center.status)") }
        XCTAssertEqual(center.link(for: copy)?.waiting, true)

        // Opened from the drive's list again, still without a connection.
        do {
            _ = try await center.fetch(entry(first), from: .onedrive)
            XCTFail("the older version is not put over the change")
        } catch {
            XCTAssertEqual(error as? CloudError, .unsent)
        }
        XCTAssertEqual(try text(copy), "changed on the plane")

        // Another run of the app, online: what waited goes by itself.
        await drive.go(online: true)
        let later = self.center(drive)
        later.sendWaiting()
        let sent = try await until(3) { later.link(for: copy)?.waiting == nil }
        XCTAssertTrue(sent)
        let there = await drive.text(first)
        XCTAssertEqual(there, "changed on the plane")
        let again = try await later.fetch(entry(first), from: .onedrive)
        XCTAssertEqual(try text(again), "changed on the plane")
    }

    func testSomeoneElsesChangeIsKeptAndSaidTruly() async throws {
        let drive = drive(), center = center(drive)
        let copy = try await center.fetch(entry(first), from: .onedrive)
        await drive.changedElsewhere(first, "theirs")
        try edit(copy, "mine")

        // The copy cannot be put beside it: that is not said to be done.
        await drive.refuseNewFiles()
        await center.saved(copy)?.value
        XCTAssertNotEqual(center.status, .failed(CloudError.conflict.localizedDescription), "nothing was saved beside it")
        XCTAssertEqual(center.link(for: copy)?.waiting, true)
        let there = await drive.text(first)
        XCTAssertEqual(there, "theirs")

        let other = self.drive(), working = OldCloudCenter(folder: folder.appending(path: "other"), listens: false) { _ in other }
        let mine = try await working.fetch(entry(first), from: .onedrive)
        await other.changedElsewhere(first, "theirs")
        try edit(mine, "mine")
        await working.saved(mine)?.value
        XCTAssertEqual(working.status, .failed(CloudError.conflict.localizedDescription))
        let kept = await other.text(first), beside = await other.text("new-0")
        XCTAssertEqual(kept, "theirs")
        XCTAssertEqual(beside, "mine")
    }

    /// iOS gives the app's folder another path at every update; the list kept
    /// before 2026-12-31 named the copies by the old one.
    func testACopyStillKnowsItsDriveFileAfterTheAppWasUpdated() async throws {
        let place = "onedrive/abc/Invoice.pdf"
        let file = folder.appending(path: place)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try edit(file, "changed after the update")
        let link = OldCloudCenter.Link(provider: .onedrive, saved: CloudSaved(key: first, name: "Invoice.pdf", version: "1", parentKey: nil))
        let old = "/var/mobile/Containers/Data/Application/6F1C2D5A-0000-4000-8000-000000000000/Library/Application Support/Cloud/" + place
        try JSONEncoder().encode([old: link]).write(to: folder.appending(path: "links.json"))

        let drive = drive(), center = center(drive)
        XCTAssertEqual(center.link(for: file)?.saved.key, first)
        await center.saved(file)?.value
        let there = await drive.text(first)
        XCTAssertEqual(there, "changed after the update")
    }

}
