import Foundation
import UIKit

/// The safety copies of documents with changes not saved: one PDF for each,
/// in a folder of this run of the app. They are written a moment after a
/// change, while the person works, and again as the app leaves the screen,
/// so a crash, a flat battery or iOS ending the app costs a few seconds of
/// work at most. (Until 1.0 they were written only on leaving the screen.)
/// The person's own file is never touched. A copy goes as soon as its
/// document is saved or let go of; what a run leaves behind comes back as
/// "… (recovered)" the next time the app starts (`LibraryModel.recoverCopies`).
@MainActor
final class UnsavedCopies {
    let folder: URL
    /// The documents that are open here, or waiting to be asked about.
    private let models: @MainActor () -> [DocumentModel]

    private struct Copy {
        let file: URL
        /// What `DocumentModel.changes` was when it was written.
        let change: Int
    }

    private var copies: [UUID: Copy] = [:]
    /// Keeps two documents of one name apart.
    private var numbers: [UUID: Int] = [:]
    private var waiting: Task<Void, Never>?
    /// One file operation after another, so an older copy never lands on a
    /// newer one.
    private let line = DispatchQueue(label: "app.warraq.ios.unsaved-copies", qos: .utility)

    init(folder: URL, models: @escaping @MainActor () -> [DocumentModel]) {
        self.folder = folder
        self.models = models
    }

    /// How long after a change its copy is written: two seconds, and longer
    /// for a big file, which takes its time to write.
    nonisolated static func pause(forBytes size: Int) -> Duration {
        .milliseconds(2000 + size / 50_000)
    }

    /// A document changed, was saved, or was let go of.
    func update() {
        prune()
        guard waiting == nil, models().contains(where: isBehind) else { return }
        let size = models().filter(\.isEdited).map(\.bytes.count).max() ?? 0
        waiting = Task { [weak self] in
            try? await Task.sleep(for: Self.pause(forBytes: size))
            await self?.writeAll()
            self?.waiting = nil
            // Changed again while the copies were being written.
            self?.update()
        }
    }

    /// The app leaves the screen, where iOS may end it: written now. Words in
    /// Edit PDF's field need the core first, which iOS is asked to wait for.
    func writeNow() {
        for model in models() where isBehind(model) && model.screen.edit?.hasDraft != true {
            guard let file = place(for: model) else { continue }
            let bytes = model.bytes
            let write = { @Sendable in Self.put(bytes, at: file) }
            line.sync(execute: write)
        }
        prune()
        guard models().contains(where: isBehind) else { return }
        let background = UIApplication.shared.beginBackgroundTask(withName: "Keep unsaved changes")
        Task {
            await writeAll()
            UIApplication.shared.endBackgroundTask(background)
        }
    }

    private func writeAll() async {
        for model in models() where isBehind(model) {
            let change = model.changes
            let bytes = await model.bytesToKeep()
            // Saved or closed meanwhile, or a later copy is already there.
            guard model.isEdited, models().contains(where: { $0 === model }),
                  let file = place(for: model, change: change) else { continue }
            await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                line.async {
                    Self.put(bytes, at: file)
                    done.resume()
                }
            }
        }
        prune()
    }

    private func isBehind(_ model: DocumentModel) -> Bool {
        model.isEdited && copies[model.id]?.change != model.changes
    }

    /// Where the copy of `model` goes, noted as written; nil when a later one
    /// is there.
    private func place(for model: DocumentModel, change: Int? = nil) -> URL? {
        let change = change ?? model.changes
        let last = copies[model.id]
        if let last, last.change >= change { return nil }
        let number = numbers[model.id] ?? numbers.count
        numbers[model.id] = number
        let file = folder.appending(path: LibraryModel.copyName(number, model.name))
        // It goes by another name now.
        if let last, last.file != file { remove(last.file) }
        copies[model.id] = Copy(file: file, change: change)
        return file
    }

    /// The copies of documents that have nothing unsaved any more, or are
    /// closed, go.
    private func prune() {
        let needed = Set(models().filter(\.isEdited).map(\.id))
        for (id, copy) in copies where !needed.contains(id) {
            copies[id] = nil
            remove(copy.file)
        }
    }

    private func remove(_ file: URL) {
        line.async {
            try? FileManager.default.removeItem(at: file)
            let folder = file.deletingLastPathComponent()
            LibraryModel.removeIfEmpty(folder)
            LibraryModel.removeIfEmpty(folder.deletingLastPathComponent())
        }
    }

    nonisolated private static func put(_ bytes: Data, at file: URL) {
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? bytes.write(to: file, options: [.atomic, .completeFileProtectionUnlessOpen])
    }
}
