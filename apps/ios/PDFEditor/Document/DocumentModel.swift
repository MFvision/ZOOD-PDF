import Foundation
import Observation
import PDFKit
import UIKit
import WarraqCore

/// Why a save was not made.
enum DocumentSaveError: LocalizedError {
    /// The file is not the one that was opened: another app, another person
    /// or another window saved it since.
    case changedElsewhere

    var errorDescription: String? {
        String(localized: "This file was changed somewhere else")
    }
}

/// One open document: the bytes as read from disk, the bytes as edited by
/// the core (an incremental update on top of the original — nothing on disk
/// changes until `save()`), PDFKit's document for drawing them, and the
/// core's view of them for what PDFKit cannot read: Arabic in logical
/// order, the tool operations, search.
///
/// Every tool in the app edits through `apply(_:args:blobs:undoManager:)`:
/// the core makes the change, the model takes the new bytes and reloads
/// PDFKit, and the undo manager gets a step back to the bytes before.
@MainActor @Observable
final class DocumentModel: Identifiable, Hashable {
    enum State: Equatable {
        case loading
        /// Encrypted: ask for the password (`wrong` after a wrong one).
        case needsPassword(wrong: Bool)
        case ready
        case failed(code: String, message: String)
    }

    let id = UUID()
    /// Where the file is, when the model owns the file (opened from the
    /// Library). Nil inside a `DocumentGroup` scene, which saves itself. It
    /// changes only when the work is saved as a copy (`saveAsCopy`).
    private(set) var url: URL?
    private(set) var name: String
    /// The picture this document was made from, when it was opened from a
    /// photo (the scanner offers to enhance and read it).
    var sourceImage: CGImage?
    private(set) var original: Data
    private(set) var edited: Data?
    private(set) var state: State = .loading
    private(set) var pdf: PDFDocument?
    private(set) var metadata: Metadata?
    private(set) var pageCount = 0
    /// The page on screen, zero-based; the view keeps it.
    var currentPage = 0
    /// Ask ZOOD was asked for from outside (the Control Center, a widget,
    /// Siri): the assistant opens once the document is ready.
    var asksZood = false
    /// It just came in from another app (the share sheet, "Open in"): its
    /// screen offers what people do first with a new file (`QuickStrip`).
    var arrived = false
    /// One of those chosen before it was open, done once it is ready.
    var quickOption: QuickOption?
    /// True when most of the first page reads right-to-left: the pages are
    /// then ordered right-to-left too.
    private(set) var isRightToLeft = false
    private var pageTexts: [Int: String] = [:]
    private var core: Core?
    /// The password the document opened with, for static operations that
    /// take the bytes and need it too.
    private(set) var password: String?
    private var holdsSecurityScope = false
    /// The file as it was when it was read, or last written here.
    @ObservationIgnored private var stamp: FileStamp?
    /// Counts the edits, so views that draw the bytes know to look again.
    private(set) var revision = 0
    /// Counts everything a safety copy must follow: the edits, the letters
    /// typed in Edit PDF's field, and the saves.
    @ObservationIgnored private(set) var changes = 0
    /// Told each time `changes` goes up (`UnsavedCopies`).
    @ObservationIgnored var onChange: (@MainActor () -> Void)?

    func noteChange() {
        changes += 1
        onChange?()
    }

    /// The bytes as they stand: edited, or the original.
    var bytes: Data { edited ?? original }
    /// Changes that are not in the file, the words being typed in Edit PDF's
    /// field and in a form's box among them.
    var isEdited: Bool { edited != nil || openScreen?.edit?.hasDraft == true || typing.waiting }
    /// What is filled in on the pages themselves, on its way into the file.
    @ObservationIgnored private(set) lazy var typing = PageTyping(model: self)
    var isReady: Bool { state == .ready }

    /// What the document's screen has open (`DocumentScreen`), shared by
    /// the copies of the screen a fold or an unfold makes. The screen holds
    /// it; this only points at it, so a closed document is let go.
    @ObservationIgnored private weak var openScreen: DocumentScreen?

    var screen: DocumentScreen {
        if let openScreen { return openScreen }
        let made = DocumentScreen()
        openScreen = made
        return made
    }

    /// Reads the file, keeping access to a security-scoped URL (one chosen
    /// in Files) while the model lives.
    init(url: URL) throws {
        let scoped = url.startAccessingSecurityScopedResource()
        do {
            let read = try Self.coordinatedRead(url)
            self.original = read.0
            self.stamp = read.1
        } catch {
            if scoped { url.stopAccessingSecurityScopedResource() }
            throw error
        }
        self.url = url
        self.name = url.deletingPathExtension().lastPathComponent
        self.holdsSecurityScope = scoped
    }

    /// The same, with the reading done away from the main thread: a file
    /// in iCloud, OneDrive or another place the Files app reaches may have to
    /// be fetched first, and the screen must not freeze while it is.
    static func reading(_ url: URL) async throws -> DocumentModel {
        let scoped = url.startAccessingSecurityScopedResource()
        do {
            let (bytes, stamp) = try await Task.detached(priority: .userInitiated) { try Self.coordinatedRead(url) }.value
            return DocumentModel(url: url, bytes: bytes, stamp: stamp, holdsSecurityScope: scoped)
        } catch {
            if scoped { url.stopAccessingSecurityScopedResource() }
            throw error
        }
    }

    private init(url: URL, bytes: Data, stamp: FileStamp?, holdsSecurityScope: Bool) {
        self.url = url
        self.name = url.deletingPathExtension().lastPathComponent
        self.original = bytes
        self.stamp = stamp
        self.holdsSecurityScope = holdsSecurityScope
    }

    /// The file's bytes, read in step with anything else using the file, and
    /// what the file was as they were read.
    nonisolated private static func coordinatedRead(_ url: URL) throws -> (Data, FileStamp?) {
        var readError: NSError?
        var bytes = Data()
        var stamp: FileStamp?
        var innerError: (any Error)?
        NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &readError) { readURL in
            do {
                stamp = FileStamp(of: readURL)
                bytes = try Data(contentsOf: readURL, options: .mappedIfSafe)
            } catch {
                innerError = error
            }
        }
        if let error = readError ?? (innerError as NSError?) { throw error }
        return (bytes, stamp)
    }

    /// From bytes already in hand (a `DocumentGroup` scene, a test).
    init(bytes: Data, name: String) {
        self.url = nil
        self.name = name
        self.original = bytes
    }

    // MARK: - Loading

    /// Opens the bytes in the core and in PDFKit. With an encrypted file
    /// the state becomes `.needsPassword` until the right one is given.
    ///
    /// A call made while a load is already running joins it rather than
    /// opening the file a second time: the Library starts the load as it
    /// opens a document and the document's screen asks again as it appears,
    /// and a second load handed PDFKit a second document a moment after the
    /// first, which the view took for an edit (on iPhone it then showed
    /// page 2 of 3 of a document just opened at page 1).
    func load(password: String? = nil) async {
        if password == nil, let running = loading {
            await running.value
            return
        }
        let task = Task { await performLoad(password: password) }
        loading = task
        await task.value
        if loading == task { loading = nil }
    }

    /// The load in flight, which a second `load()` waits for.
    private var loading: Task<Void, Never>?

    private func performLoad(password: String?) async {
        state = .loading
        do {
            let core = try await Core.open(bytes: bytes, password: password)
            self.core = core
            self.password = password
            metadata = try await core.metadata()
            pageCount = await core.pageCount
            pageTexts.removeAll()
            if pageCount > 0 {
                let lines = try await core.textLines(page: 0)
                let rtl = lines.count { $0.isRightToLeft }
                isRightToLeft = rtl * 2 > lines.count
                pageTexts[0] = lines.map(\.text).joined(separator: "\n")
            }
            loadPDFKit()
            state = .ready
        } catch CoreError.password {
            state = .needsPassword(wrong: password != nil)
        } catch let error as CoreError {
            state = .failed(code: error.code, message: error.localizedDescription)
        } catch {
            state = .failed(code: "E_OTHER", message: error.localizedDescription)
        }
    }

    private func loadPDFKit() {
        let document = PDFDocument(data: bytes)
        if let document, document.isLocked, let password {
            document.unlock(withPassword: password)
        }
        pdf = document
    }

    /// The page's text in logical order, from the core, cached.
    func text(ofPage index: Int) async -> String? {
        if let text = pageTexts[index] { return text }
        guard let core = await readyEngine(), index >= 0, index < pageCount else { return nil }
        guard let text = try? await core.extractText(page: index) else { return nil }
        pageTexts[index] = text
        return text
    }

    /// The text already read for a page, without waiting.
    func cachedText(ofPage index: Int) -> String? {
        pageTexts[index]
    }

    /// The pages holding `query`, the core's Arabic-aware way.
    func search(_ query: String) async throws -> [Int] {
        guard let core = await readyEngine() else { throw CoreError.closed }
        return try await core.search(query)
    }

    /// The core itself, for a tool that reads more than the model caches.
    /// Right after an undo it may still be reopening on the restored
    /// bytes: `readyEngine()` waits for that.
    var engine: Core? { core }

    /// The core once it matches the bytes (an undo reopens it off the
    /// main thread; anything that reads or edits waits for that first).
    func readyEngine() async -> Core? {
        await reopening?.value
        return core
    }

    /// The reopen an undo or redo started, so the next edit waits for it.
    private var reopening: Task<Void, Never>?

    // MARK: - Editing

    /// Runs a tool operation and takes the result: the core's incremental
    /// bytes become the edited document, PDFKit reloads, and the undo
    /// manager learns how to go back.
    @discardableResult
    func apply<A: Encodable>(_ op: String, args: A, blobs: [Data] = [], undoManager: UndoManager? = nil) async throws -> Reply {
        // Encoded here, before anything crosses into the core's actor.
        let json = String(decoding: try JSONEncoder().encode(args), as: UTF8.self)
        return try await apply(op, json: json, blobs: blobs, undoManager: undoManager)
    }

    /// `apply` with the arguments already as JSON (empty for none).
    @discardableResult
    func apply(_ op: String, json: String = "", blobs: [Data] = [], undoManager: UndoManager? = nil) async throws -> Reply {
        await typing.keep()
        guard let core = await readyEngine() else { throw CoreError.closed }
        let reply = try await core.call(op: op, args: json, blobs: blobs)
        let bytes = try await core.save()
        let before = self.bytes
        take(bytes: bytes)
        registerUndo(to: before, with: undoManager)
        pageCount = await core.pageCount
        return reply
    }

    /// Runs an edit the core exposes on its own rather than as a tool
    /// operation — the text edits (`replaceParagraph`, `addText`) — and takes
    /// the result the same way `apply` does: the incremental bytes become the
    /// edited document, PDFKit reloads, and undo gets a step back.
    ///
    /// `body` may make several of the core's calls, and they become one step
    /// of undo (a paragraph replaced and a line added under it).
    @discardableResult
    func applyEdit<R: Sendable>(undoManager: UndoManager? = nil, _ body: @Sendable (Core) async throws -> R) async throws -> R {
        await typing.keep()
        guard let core = await readyEngine() else { throw CoreError.closed }
        let result = try await body(core)
        let bytes = try await core.save()
        let before = self.bytes
        take(bytes: bytes)
        registerUndo(to: before, with: undoManager)
        pageCount = await core.pageCount
        return result
    }

    /// Takes bytes a static operation answered — a mark added, appearances
    /// redrawn, another engine's changes rebased — as the edited document:
    /// the core reopens on them, PDFKit reloads, and undo gets a step back.
    func replace(bytes: Data, undoManager: UndoManager? = nil) async throws {
        try await replace(bytes: bytes, password: password, undoManager: undoManager)
    }

    /// `replace` for bytes whose protection changed: the core opens them
    /// with the new password (nil once the protection is removed), and
    /// undo brings the old one back with the old bytes.
    func replace(bytes: Data, password newPassword: String?, undoManager: UndoManager?) async throws {
        let core = try await Core.open(bytes: bytes, password: newPassword)
        let metadata = try? await core.metadata()
        let pageCount = await core.pageCount
        let before = self.bytes
        let passwordBefore = password
        self.core = core
        password = newPassword
        self.metadata = metadata
        self.pageCount = pageCount
        take(bytes: bytes)
        registerUndo(to: before, passwordBefore: passwordBefore, with: undoManager)
    }

    /// Marks on their way into the file, or off it.
    struct MarkChange: Sendable {
        /// The page the marks of each page of `marks` go on.
        var pages: [Int] = []
        /// A small PDF of blank pages holding the new marks alone.
        var marks = Data()
        var removed: [RemovedMark] = []
    }

    struct RemovedMark: Encodable, Sendable {
        let page: Int
        let subtype: String
        /// `[x0, y0, x1, y1]` in the page's user space.
        let rect: [Double]
    }

    /// Puts marks on the pages, or takes them off, through the core
    /// (`file.annotate`): an incremental update of the bytes as they stand,
    /// and one step of undo. PDFKit's own rewrite of the document never goes
    /// into the file: it writes the pages' fonts again without what their
    /// letters mean, and after one highlight a page's printed Arabic could
    /// not be searched or copied (2026-12-31).
    func annotate(_ change: MarkChange, undoManager: UndoManager? = nil, arabicFont: Data? = nil) async throws {
        struct Args: Encodable { let password: String?; let pages: [Int]; let remove: [RemovedMark] }
        // The pages are read again from the file after this: what was filled
        // in on them goes in first.
        await typing.keep()
        let reply = try await Core.callStatic(op: "file.annotate",
                                              args: Args(password: password, pages: change.pages, remove: change.removed),
                                              blobs: change.pages.isEmpty ? [bytes] : [bytes, change.marks])
        guard var result = reply.blobs.first else { throw CoreError.badReply("no file") }
        if let arabicFont {
            let fixed = try await Core.callStatic(op: "forms.fix_appearances", args: PasswordArgs(password: password), 
                                                  // With the file as it stood, only what was just written is drawn.
                                                  blobs: [result, arabicFont, bytes] + AppFonts.more)
            let redrawn = (fixed.object["comments"] as? Int ?? 0) + (fixed.object["fields"] as? Int ?? 0)
            if redrawn > 0, let bytes = fixed.blobs.first {
                result = bytes
            }
        }
        try await replace(bytes: result, undoManager: undoManager)
    }

    /// Shows the file as it stands again, when what PDFKit holds is not in it.
    func showAgain() {
        loadPDFKit()
        revision += 1
    }

    private func take(bytes: Data) {
        edited = bytes == original ? nil : bytes
        pageTexts.removeAll()
        loadPDFKit()
        revision += 1
        noteChange()
    }

    /// How many steps of undo a document of this size keeps: each holds the
    /// file as it was, so about 300 MB of them at most, between 3 and 20.
    nonisolated static func undoLevels(forBytes size: Int) -> Int {
        max(3, min(20, 300_000_000 / max(size, 1)))
    }

    private func registerUndo(to before: Data, with undoManager: UndoManager?) {
        registerUndo(to: before, passwordBefore: password, with: undoManager)
    }

    /// A step holds the bytes themselves, never "as the file is": the file
    /// changes with every save, and Undo after one then led nowhere, or
    /// forward to what had just been saved.
    private func registerUndo(to before: Data, passwordBefore: String?, with undoManager: UndoManager?) {
        guard let undoManager else { return }
        let after = bytes
        let passwordAfter = password
        // The handler runs on the main actor, as the model does.
        undoManager.registerUndo(withTarget: self) { model in
            model.restore(before, password: passwordBefore, redoTo: after, password: passwordAfter, undoManager: undoManager)
        }
    }

    /// A redaction, or hidden information removed: the file as it became.
    private struct TakenOut {
        let after: Data
        weak var undoManager: UndoManager?
        /// False while it is undone.
        var stands = true
    }

    @ObservationIgnored private var takenOut: [TakenOut] = []

    /// What was just replaced took something out for good: until Save it can
    /// be undone, as the app says before it does it, and after Save no more.
    /// The steps back held the file with the words in it, and Undo brought
    /// them back in a file already saved without them (2027-01-01).
    func tookOutForGood(undoManager: UndoManager?) {
        // The picture a document was made from has the words too.
        sourceImage = nil
        takenOut.append(TakenOut(after: bytes, undoManager: undoManager))
    }

    /// `saved`: those that stood in the file as it was written. One made while
    /// it was being written can still be undone.
    private func forgetWhatWasTakenOut(_ saved: [Int]) {
        let gone = saved.filter { takenOut[$0].stands }
        for at in gone { takenOut[at].undoManager?.removeAllActions(withTarget: self) }
        for at in gone.reversed() { takenOut.remove(at: at) }
    }

    /// Goes back to the bytes before an edit (the core reopened on them),
    /// with the password they open with, and gives the undo manager the way
    /// forward again.
    func restore(_ bytes: Data, password passwordBefore: String?, redoTo after: Data, password passwordAfter: String?, undoManager: UndoManager) {
        password = passwordBefore
        for at in takenOut.indices {
            if takenOut[at].after == after { takenOut[at].stands = false }
            if takenOut[at].after == bytes { takenOut[at].stands = true }
        }
        take(bytes: bytes)
        undoManager.registerUndo(withTarget: self) { model in
            model.restore(after, password: passwordAfter, redoTo: bytes, password: passwordBefore, undoManager: undoManager)
        }
        let previous = reopening
        reopening = Task {
            await previous?.value
            await reopenCore()
        }
    }

    private func reopenCore() async {
        guard let core = try? await Core.open(bytes: bytes, password: password) else { return }
        self.core = core
        metadata = try? await core.metadata()
        pageCount = await core.pageCount
    }

    // MARK: - Saving

    /// The save on its way into the file. A file in iCloud Drive or OneDrive
    /// may have to be fetched and waited for, so it is written away from the
    /// main thread, and the document can be worked on meanwhile.
    @ObservationIgnored private var writing: Task<Void, any Error>?
    /// While it is, the screen says so.
    private(set) var isSaving = false

    /// Whether `takeWorkInHand` has something to take, or a save is on its way.
    var holdsWork: Bool { writing != nil || typing.mayHaveTyped || openScreen?.holdsWork == true }

    /// What the pages hold and the file does not have yet — the words in Edit
    /// PDF's field, the pen's strokes, a change still on its way — goes into
    /// the document.
    func takeWorkInHand() async {
        await openScreen?.takeWorkInHand()
        await typing.keep()
    }

    /// Waits for a save on its way: what comes next begins from what it left.
    func finishSaving() async {
        while let running = writing { _ = await running.result }
    }

    /// The document as it stands, with the words being typed in Edit PDF's
    /// field, for a safety copy. Nothing changes on screen.
    func bytesToKeep() async -> Data {
        await openScreen?.edit?.bytesWithDraft() ?? bytes
    }

    /// Writes the edited bytes over the file, coordinated with anything else
    /// reading it. Only then do the original bytes change.
    ///
    /// A file that is no longer the one that was opened is left as it is, and
    /// `DocumentSaveError.changedElsewhere` says so: the person decides
    /// (`replacing`, or `saveAsCopy`).
    ///
    /// The writing is done away from the main thread: the wait for a file's
    /// turn in iCloud Drive or OneDrive held the whole app still (2027-01-02).
    /// What is changed meanwhile is a change of its own, still to be saved.
    func save(replacing: Bool = false) async throws {
        await takeWorkInHand()
        await finishSaving()
        guard let url, let edited else { return }
        let known = stamp
        let opened = original
        let standing = takenOut.indices.filter { takenOut[$0].stands }
        isSaving = true
        let task = Task {
            let time = BackgroundTime("Save")
            defer {
                writing = nil
                isSaving = false
                time.end()
            }
            let written = try await Task.detached(priority: .userInitiated) {
                try Self.write(edited, to: url, replacing: replacing, since: known, from: opened)
            }.value
            let now = bytes
            original = edited
            self.edited = now == edited ? nil : now
            stamp = written
            forgetWhatWasTakenOut(standing)
            noteChange()
            // A file opened from OneDrive or Google Drive goes back there (CloudCenter).
            NotificationCenter.default.post(name: .zoodDocumentSaved, object: url)
        }
        writing = task
        try await task.value
    }

    /// Puts `bytes` in the file's place once it is this app's turn with it,
    /// and answers what the file then is.
    nonisolated private static func write(_ bytes: Data, to url: URL, replacing: Bool, since known: FileStamp?,
                                          from opened: Data) throws -> FileStamp? {
        // Held here too: the document may be closed before its turn comes.
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        var written: FileStamp?
        var writeError: NSError?
        var innerError: (any Error)?
        NSFileCoordinator().coordinate(writingItemAt: url, options: .forReplacing, error: &writeError) { writeURL in
            do {
                if !replacing, try isChanged(writeURL, since: known, from: opened) {
                    throw DocumentSaveError.changedElsewhere
                }
                try bytes.write(to: writeURL, options: .atomic)
                written = FileStamp(of: writeURL)
            } catch {
                innerError = error
            }
        }
        if let innerError { throw innerError }
        if let writeError { throw writeError }
        return written
    }

    /// Whether the file at `url` holds something else than `original`. The
    /// bytes are compared only when its size, its date or the file itself is
    /// another: iCloud can touch a file and change nothing in it.
    nonisolated private static func isChanged(_ url: URL, since stamp: FileStamp?, from original: Data) throws -> Bool {
        // Not there any more: nothing of anyone's is written over.
        guard let now = FileStamp(of: url), now != stamp else { return false }
        return try Data(contentsOf: url, options: .mappedIfSafe) != original
    }

    /// Keeps the work as a new file in `folder`, "Name 2.pdf" when the name
    /// is taken, and goes on with that one. The file it was opened from stays
    /// as whoever changed it left it.
    @discardableResult
    func saveAsCopy(in folder: URL) async throws -> URL {
        await takeWorkInHand()
        await finishSaving()
        let target = LibraryFiles.freeURL(for: "\(name).pdf", in: folder, isFolder: false)
        let bytes = self.bytes
        try bytes.write(to: target, options: .atomic)
        if holdsSecurityScope, let url {
            url.stopAccessingSecurityScopedResource()
            holdsSecurityScope = false
        }
        url = target
        name = target.deletingPathExtension().lastPathComponent
        original = bytes
        edited = nil
        stamp = FileStamp(of: target)
        forgetWhatWasTakenOut(Array(takenOut.indices))
        noteChange()
        return target
    }

    /// Lets go of the core and of the file.
    func close() {
        openScreen?.reader.stop()
        core = nil
        if holdsSecurityScope, let url {
            url.stopAccessingSecurityScopedResource()
            holdsSecurityScope = false
        }
    }

    // MARK: - Hashable

    nonisolated static func == (lhs: DocumentModel, rhs: DocumentModel) -> Bool {
        lhs.id == rhs.id
    }

    nonisolated func hash(into hasher: inout Hasher) {
        hasher.combine(id)
    }
}

/// What a file was at one moment: enough to see that it was written since.
struct FileStamp: Equatable, Sendable {
    let size: Int
    let modified: Date?
    /// The file itself: most apps save by putting a new one in its place.
    let number: Int?

    /// Nil when there is no file there.
    init?(of url: URL) {
        guard let found = try? FileManager.default.attributesOfItem(atPath: url.path) else { return nil }
        size = (found[.size] as? NSNumber)?.intValue ?? 0
        modified = found[.modificationDate] as? Date
        number = (found[.systemFileNumber] as? NSNumber)?.intValue
    }
}

/// Time iOS gives the app to finish something after it leaves the screen;
/// given back when iOS asks for it, or iOS would end the app.
@MainActor
final class BackgroundTime {
    private var id = UIBackgroundTaskIdentifier.invalid

    init(_ name: String) {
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
