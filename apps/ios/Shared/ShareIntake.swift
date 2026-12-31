import Foundation
import UniformTypeIdentifiers

/// What the share extension does with what it is given: every PDF is copied
/// into the Inbox and every picture becomes a page of one new PDF there. It
/// answers what it took and what it could not take, so the sheet says both.
/// How a picture is read and how the PDF is made come from the extension:
/// this file is also part of the widgets, which carry no core.
@MainActor
public enum ShareIntake {
    /// One picture file's pages, and those it has that were not taken.
    public struct Pages: Sendable {
        public var pages: [Data]
        public var unreadable: Int
        public var over: Int

        public init(pages: [Data], unreadable: Int, over: Int) {
            self.pages = pages
            self.unreadable = unreadable
            self.over = over
        }
    }

    public struct Taken: Equatable, Sendable {
        /// Files now in the Inbox.
        public var saved = 0
        /// Things shared that are neither a PDF nor a picture, or that could
        /// not be read.
        public var unreadable = 0
        /// Pages there was no room for in one go.
        public var over = 0
        /// The system's own words for what went wrong, when it had some.
        public var problem: String?
    }

    /// How much one share turns into pages: an extension has little memory.
    public static let maxPages = 100
    public static let maxBytes = 20_000_000

    /// - Parameters:
    ///   - read: a picture's pages within the room left (pages, bytes); nil
    ///     when it cannot be read.
    ///   - makePDF: one PDF of those pages and how many it left out; nil when
    ///     none could be used.
    public static func take(
        _ providers: [NSItemProvider], into inbox: URL, picturesName: String,
        read: @Sendable (Data, Int, Int) async -> Pages?,
        makePDF: @Sendable ([Data]) async -> (bytes: Data, leftOut: Int)?
    ) async -> Taken {
        var taken = Taken()
        var pages: [Data] = []
        var room = maxBytes
        for provider in providers {
            if provider.hasItemConformingToTypeIdentifier(UTType.pdf.identifier) {
                switch await copy(provider, into: inbox) {
                case .success:
                    taken.saved += 1
                case let .failure(error):
                    taken.unreadable += 1
                    taken.problem = error.localizedDescription
                }
            } else if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                // Read as it comes: only the bounded pages are held, never
                // all the originals at once.
                guard let data = await load(provider, type: UTType.image.identifier),
                      let picture = await read(data, maxPages - pages.count, room) else {
                    taken.unreadable += 1
                    continue
                }
                pages += picture.pages
                room -= picture.pages.reduce(0) { $0 + $1.count }
                taken.unreadable += picture.unreadable
                taken.over += picture.over
            } else if isFile(provider) {
                taken.unreadable += 1
            }
        }
        guard !pages.isEmpty else { return taken }
        guard let made = await makePDF(pages) else {
            taken.unreadable += pages.count
            return taken
        }
        taken.unreadable += made.leftOut
        do {
            try made.bytes.write(to: ShareInbox.freeName("\(picturesName).pdf", in: inbox), options: .atomic)
            taken.saved += 1
        } catch {
            taken.unreadable += pages.count - made.leftOut
            taken.problem = error.localizedDescription
        }
        return taken
    }

    /// Whether this is a file of the person's, and not the link or the
    /// caption an app sends along with one: those are not missed.
    private static func isFile(_ provider: NSItemProvider) -> Bool {
        if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) { return true }
        if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) { return false }
        if provider.hasItemConformingToTypeIdentifier(UTType.text.identifier) { return provider.suggestedName != nil }
        return provider.hasItemConformingToTypeIdentifier(UTType.data.identifier)
            || provider.hasItemConformingToTypeIdentifier(UTType.package.identifier)
    }

    /// Copies the provider's file into the Inbox. The file the provider
    /// hands over lives only inside its handler, so the copy happens there.
    private static func copy(_ provider: NSItemProvider, into inbox: URL) async -> Result<URL, any Error> {
        await withCheckedContinuation { continuation in
            _ = provider.loadFileRepresentation(forTypeIdentifier: UTType.pdf.identifier) { url, error in
                guard let url else {
                    continuation.resume(returning: .failure(error ?? CocoaError(.fileNoSuchFile)))
                    return
                }
                let name = url.lastPathComponent.isEmpty ? "Document.pdf" : url.lastPathComponent
                do {
                    continuation.resume(returning: .success(try ShareInbox.put(url, named: name, in: inbox)))
                } catch {
                    continuation.resume(returning: .failure(error))
                }
            }
        }
    }

    /// A picture's bytes, from a file or from data, whichever the sharer gives.
    private static func load(_ provider: NSItemProvider, type: String) async -> Data? {
        let fromFile: Data? = await withCheckedContinuation { continuation in
            _ = provider.loadFileRepresentation(forTypeIdentifier: type) { url, _ in
                continuation.resume(returning: url.flatMap { try? Data(contentsOf: $0) })
            }
        }
        if let fromFile { return fromFile }
        return await withCheckedContinuation { continuation in
            provider.loadDataRepresentation(forTypeIdentifier: type) { data, _ in
                continuation.resume(returning: data)
            }
        }
    }
}
