import Foundation
import Observation
import PDFKit
import SwiftUI
import UniformTypeIdentifiers
import WarraqCore

/// What an operation did to the places of the pages. The pages chosen in the
/// grid follow it, and so does anything asked for while it was still under
/// way: page 3 chosen and a page added before it once left the choice on
/// another page, and Delete took that one.
enum PageChange: Equatable {
    case inserted(at: Int, count: Int)
    case removed(Set<Int>)
    /// `order[k]` is the page that was at `order[k]` and is now at `k`.
    case reordered([Int])

    /// Where page `page` is now; nil once it is gone.
    func page(_ page: Int) -> Int? {
        switch self {
        case let .inserted(at, count): page >= at ? page + count : page
        case let .removed(gone): gone.contains(page) ? nil : page - gone.count { $0 < page }
        case let .reordered(order): order.firstIndex(of: page)
        }
    }

    /// Where a place between pages is now (0 before the first page). Pages
    /// put into that same place stay before what goes in next, so files come
    /// in the order they were chosen.
    func place(_ place: Int) -> Int {
        switch self {
        case let .inserted(at, count): return place >= at ? place + count : place
        case let .removed(gone): return place - gone.count { $0 < place }
        case let .reordered(order):
            guard place > 0, place < order.count else { return place }
            return (order.firstIndex(of: place - 1) ?? place - 1) + 1
        }
    }
}

/// The pages of a document as things to organize: each operation is one
/// of the core's `pages.*` ops on the open document — an incremental update
/// the original bytes wait under until Save — with a step of undo.
///
/// Operations run one after another, in the order they were asked for. The
/// pages each one names are those the person saw when they asked.
@MainActor @Observable
final class PagesModel {
    let model: DocumentModel
    var selection: Set<Int> = []
    /// The operations asked for and not finished.
    private var waiting = 0
    var working: Bool { waiting > 0 }
    /// What went wrong, shown once: one of the app's own messages (a key
    /// of the String Catalog) or the core's.
    var error: LocalizedStringKey?
    /// Said when the change was made without some of what was chosen for it.
    var note: LocalizedStringKey?
    /// A file that came out (extracted or split pages), ready to share.
    var produced: [URL] = []
    /// The produced files open without the password this document asks for.
    private(set) var producedOpenBare = false
    /// The files that ask for a password whose pages were put into this
    /// document, which asks for none: named on the screen until it is closed.
    var insertedFrom: [String] = []
    weak var undoManager: UndoManager?
    /// The interface's language, for the words in a produced file's name.
    var locale: Locale = .current

    /// Every change to the places of the pages so far.
    @ObservationIgnored private var changes: [PageChange] = []
    /// The last operation asked for: the next one waits for it.
    @ObservationIgnored private var last: Task<Void, Never>?
    /// The document's revision after the last operation of this model's own.
    @ObservationIgnored private var seenRevision: Int

    init(model: DocumentModel) {
        self.model = model
        seenRevision = model.revision
    }

    var pageCount: Int { model.pageCount }
    var selected: [Int] { selection.sorted() }

    // MARK: - Running an operation

    /// The moment something was asked for: what has changed since then is
    /// added to the pages it named.
    private struct Asked { let changes: Int }

    private func page(_ page: Int, since asked: Asked) -> Int? {
        var now: Int? = page
        for change in changes[asked.changes...] { now = now.flatMap(change.page) }
        return now
    }

    private func pages(_ pages: [Int], since asked: Asked) -> [Int] {
        pages.compactMap { page($0, since: asked) }
    }

    private func place(_ place: Int, since asked: Asked) -> Int {
        changes[asked.changes...].reduce(place) { $1.place($0) }
    }

    private func perform(asked: Asked? = nil, _ job: @escaping @MainActor (Asked) async throws -> Void) {
        let asked = asked ?? Asked(changes: changes.count)
        let before = last
        waiting += 1
        last = Task {
            await before?.value
            do {
                try await job(asked)
            } catch {
                self.error = Self.describe(error)
            }
            seenRevision = model.revision
            waiting -= 1
        }
    }

    private func follow(_ change: PageChange) {
        changes.append(change)
        selection = Set(selection.compactMap(change.page))
    }

    /// Undo, redo or another tool changed the document: which pages moved is
    /// not known here, so none stays chosen rather than the wrong ones.
    func noticeOtherChanges() {
        guard !working, model.revision != seenRevision else { return }
        seenRevision = model.revision
        selection = []
        // The pages it speaks of may just have been taken back.
        insertedFrom = []
    }

    private struct InsertFile: Encodable { let at: Int; let password: String? }
    private struct Pages: Encodable { let pages: [Int] }

    /// `name` is the chosen file's, to be said if it asks for a password and
    /// this document does not.
    private func insertFile(_ bytes: Data, password: String?, name: String? = nil, at: Int) async throws {
        let before = pageCount
        try await model.apply("pages.insert_file", args: InsertFile(at: at, password: password), blobs: [bytes], undoManager: undoManager)
        follow(.inserted(at: at, count: pageCount - before))
        if let name, Protect.asks(password), !Protect.asks(model.password), !insertedFrom.contains(name) { insertedFrom.append(name) }
    }

    private func remove(_ pages: [Int]) async throws {
        try await model.apply("pages.delete", args: Pages(pages: pages), undoManager: undoManager)
        follow(.removed(Set(pages)))
    }

    // MARK: - Reordering

    /// The `pages.reorder` order when the pages `moving` (in their current
    /// places) drop before `target` (a current index, or `count` for the
    /// end): `order[k]` is the current index of the page that becomes page k.
    static func order(moving: [Int], before target: Int, count: Int) -> [Int] {
        let moving = moving.filter { $0 >= 0 && $0 < count }.sorted()
        guard !moving.isEmpty else { return Array(0..<count) }
        let movingSet = Set(moving)
        let staying = (0..<count).filter { !movingSet.contains($0) }
        // Where the target lands among the pages that stay.
        let place = staying.filter { $0 < target }.count
        var order = staying
        order.insert(contentsOf: moving, at: place)
        return order
    }

    func move(_ pages: [Int], before target: Int) {
        struct Args: Encodable { let order: [Int] }
        perform { [self] asked in
            let order = Self.order(moving: self.pages(pages, since: asked), before: place(target, since: asked), count: pageCount)
            guard order != Array(0..<pageCount) else { return }
            try await model.apply("pages.reorder", args: Args(order: order), undoManager: undoManager)
            follow(.reordered(order))
            selection = []
        }
    }

    // MARK: - Turning, deleting, inserting

    func rotate(_ pages: [Int], quarterTurns: Int) {
        struct Args: Encodable { let pages: [Int]; let quarterTurns: Int }
        guard !pages.isEmpty else { return }
        perform { [self] asked in
            let pages = self.pages(pages, since: asked)
            guard !pages.isEmpty else { return }
            try await model.apply("pages.rotate", args: Args(pages: pages, quarterTurns: quarterTurns), undoManager: undoManager)
        }
    }

    func delete(_ pages: [Int]) {
        guard !pages.isEmpty, working || pages.count < pageCount else {
            error = "A document keeps at least one page."
            return
        }
        perform { [self] asked in
            let pages = self.pages(pages, since: asked)
            guard !pages.isEmpty else { return }
            guard pages.count < pageCount else {
                error = "A document keeps at least one page."
                return
            }
            try await remove(pages)
        }
    }

    /// A blank page after `after` (or first, for -1), the size of its neighbour.
    func insertBlank(after: Int) {
        struct Args: Encodable { let at: Int; let like: Int }
        perform { [self] asked in
            let at = place(after + 1, since: asked)
            let before = pageCount
            try await model.apply("pages.insert_blank", args: Args(at: at, like: max(at - 1, 0)), undoManager: undoManager)
            follow(.inserted(at: at, count: pageCount - before))
        }
    }

    /// Another PDF's pages at `at`.
    func insert(pdf bytes: Data, password: String? = nil, at: Int) {
        perform { [self] asked in
            try await insertFile(bytes, password: password, at: place(at, since: asked))
        }
    }

    /// Another PDF's pages in the place of page `page`: they go in after
    /// it, and it is deleted — two steps through the core, two of undo.
    func replace(page: Int, with bytes: Data, password: String? = nil) {
        perform { [self] asked in try await put(bytes, password: password, inPlaceOf: page, asked: asked) }
    }

    private func put(_ bytes: Data, password: String?, name: String? = nil, inPlaceOf page: Int, asked: Asked) async throws {
        try await insertFile(bytes, password: password, name: name, at: place(page + 1, since: asked))
        if let old = self.page(page, since: asked) { try await remove([old]) }
    }

    /// Pictures as pages at `at`: the core makes a PDF of them first
    /// (`create.images`, each upright by its EXIF orientation), then inserts
    /// it. A JPEG or a PNG goes in as it is; the kinds the core does not read
    /// (the iPhone's own HEIC) are turned into a JPEG here. `unreadable` is
    /// how many of those chosen could not even be fetched.
    func insert(pictures: [Data], unreadable: Int = 0, at: Int) {
        guard !pictures.isEmpty || unreadable > 0 else { return }
        perform { [self] asked in
            var pages: [Data] = []
            var missing = unreadable
            var room = PicturePages.Room.app
            for picture in pictures {
                guard let read = await PicturePages.reading(picture, maxPixels: 4000, room: room, keepingOriginals: true) else {
                    missing += 1
                    continue
                }
                pages += read.pages
                missing += read.missing
                room.pages -= read.pages.count
                room.bytes -= read.pages.reduce(0) { $0 + $1.count }
            }
            guard !pages.isEmpty, let made = try? await PicturePages.pdf(of: pages) else {
                error = "These pictures could not be read, so no page was added."
                return
            }
            missing += made.leftOut
            try await insertFile(made.bytes, password: nil, at: place(at, since: asked))
            if missing > 0 { note = "\(missing) pictures could not be added." }
        }
    }

    // MARK: - Files chosen to go in

    /// A PDF chosen in Files; `bytes` nil when it could not be read.
    struct Incoming {
        let name: String
        let bytes: Data?
    }

    /// Where the chosen files go.
    enum Spot: Equatable {
        case at(Int)
        case end
        case inPlaceOf(Int)
    }

    /// A chosen file that asks for its password before it can go in.
    struct Question: Equatable {
        let name: String
        /// The password just typed did not open it.
        let wrong: Bool
    }

    private(set) var question: Question?
    @ObservationIgnored private var answering: CheckedContinuation<String?, Never>?

    /// The password typed for the file asked about; nil leaves that file out.
    func answer(_ password: String?) {
        question = nil
        answering?.resume(returning: password)
        answering = nil
    }

    private func ask(_ name: String, wrong: Bool) async -> String? {
        answer(nil)
        return await withCheckedContinuation { continuation in
            answering = continuation
            question = Question(name: name, wrong: wrong)
        }
    }

    /// The chosen files' pages, in the order they were chosen. Protected ones
    /// are asked about first, one after another, and each file that cannot be
    /// read is named: of several protected files only the last was asked for,
    /// and one that could not be read was left out without a word.
    func bring(_ files: [Incoming], to spot: Spot) {
        bring(to: spot) { files }
    }

    /// The same for files picked in Files, which may have to be fetched first.
    func bring(picked urls: [URL], to spot: Spot) {
        bring(to: spot) {
            var files: [Incoming] = []
            for url in urls {
                files.append(Incoming(name: url.lastPathComponent, bytes: try? await ChosenFolder.bytes(of: url)))
            }
            return files
        }
    }

    private func bring(to spot: Spot, _ read: @escaping @MainActor () async -> [Incoming]) {
        let end = pageCount
        let asked = Asked(changes: changes.count)
        waiting += 1
        Task {
            var ready: [(name: String, bytes: Data, password: String?)] = []
            var unread: [String] = []
            var askedBefore = false
            for file in await read() {
                guard let bytes = file.bytes else {
                    unread.append(file.name)
                    continue
                }
                var tried: String?
                asking: while true {
                    switch await BatchEngine.opening(bytes, password: tried) {
                    case let .success(password):
                        ready.append((file.name, bytes, password))
                        break asking
                    case .failure(.needsPassword), .failure(.wrongPassword):
                        // The screen takes the last question away before it can show another.
                        if askedBefore { try? await Task.sleep(for: .milliseconds(500)) }
                        askedBefore = true
                        guard let typed = await ask(file.name, wrong: tried != nil) else { break asking }
                        tried = typed
                        if typed.isEmpty { tried = " " }
                    case .failure:
                        unread.append(file.name)
                        break asking
                    }
                }
            }
            let files = ready
            if !files.isEmpty {
                perform(asked: asked) { [self] asked in
                    switch spot {
                    case let .at(place):
                        for file in files { try await insertFile(file.bytes, password: file.password, name: file.name, at: self.place(place, since: asked)) }
                    case .end:
                        for file in files { try await insertFile(file.bytes, password: file.password, name: file.name, at: self.place(end, since: asked)) }
                    case let .inPlaceOf(page):
                        for file in files { try await put(file.bytes, password: file.password, name: file.name, inPlaceOf: page, asked: asked) }
                    }
                }
            }
            if !unread.isEmpty { error = "Could not be read, so not added: \(unread.joined(separator: ", "))" }
            waiting -= 1
        }
    }

    // MARK: - Taking pages out

    /// The chosen pages as a new file, in that order, written beside the
    /// document's name.
    func extract(_ pages: [Int]) {
        guard !pages.isEmpty else { return }
        perform { [self] asked in
            let pages = self.pages(pages, since: asked)
            guard !pages.isEmpty else { return }
            let file = try await extractFile(pages, suffix: " – \(Self.words(for: pages, locale: locale))")
            producedOpenBare = Protect.asks(model.password)
            produced = [file]
        }
    }

    /// The pages in a file's name: "pages 1-3,5", or how many when they are
    /// too many to list.
    static func words(for pages: [Int], locale: Locale) -> String {
        if let list = FileNames.pageList(pages) { return "\(String(localized: "pages", locale: locale)) \(list)" }
        return String(localized: "\(pages.count) pages", locale: locale)
    }

    /// Every `every` pages a file: "name 1.pdf", "name 2.pdf", …
    func split(every: Int) {
        let step = max(every, 1)
        guard working || pageCount > step else {
            error = "There is nothing to split at that size."
            return
        }
        perform { [self] _ in
            guard pageCount > step else {
                error = "There is nothing to split at that size."
                return
            }
            var files: [URL] = []
            for start in stride(from: 0, to: pageCount, by: step) {
                files.append(try await extractFile(Array(start..<min(start + step, pageCount)), suffix: " \(files.count + 1)"))
            }
            producedOpenBare = Protect.asks(model.password)
            produced = files
        }
    }

    private func extractFile(_ pages: [Int], suffix: String) async throws -> URL {
        guard let core = await model.readyEngine() else { throw CoreError.closed }
        let reply = try await core.call(op: "pages.extract", args: Pages(pages: pages))
        guard let bytes = reply.blobs.first else { throw CoreError.badReply("pages.extract answered no file") }
        let folder = FileManager.default.temporaryDirectory.appending(path: "pages-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = folder.appending(path: FileNames.fitting(model.name, suffix: suffix, ext: "pdf"))
        try bytes.write(to: url)
        return url
    }

    // MARK: - Cropping

    struct Margins: Encodable, Equatable {
        var top: Float = 0
        var right: Float = 0
        var bottom: Float = 0
        var left: Float = 0
    }

    func crop(_ pages: [Int], margins: Margins) {
        struct Args: Encodable { let pages: [Int]; let margins: Margins }
        guard !pages.isEmpty else { return }
        perform { [self] asked in
            let pages = self.pages(pages, since: asked)
            guard !pages.isEmpty else { return }
            try await model.apply("pages.crop", args: Args(pages: pages, margins: margins), undoManager: undoManager)
        }
    }

    // MARK: - What went wrong

    /// An error as the interface says it: the app's own words for the
    /// core's common refusals, else the message as it came.
    static func describe(_ error: any Error) -> LocalizedStringKey {
        if let core = error as? CoreError {
            switch core {
            case .password: return "That file needs its password."
            case .parse: return "That is not a PDF this app can read."
            default: return LocalizedStringKey(core.localizedDescription)
            }
        }
        if let refusal = error as? Exporter.Refusal {
            return refusal.message
        }
        return LocalizedStringKey(error.localizedDescription)
    }
}
