import Foundation
import WarraqCore

/// The pages as JPG and WebP pictures, drawn by the shared core
/// (`export.image`), and the document as Excel and PowerPoint
/// (`OfficeConverter`): the same files the computer makes.
enum OfficeExport {
    private struct ImageArgs: Encodable { let page: Int; let scale: Float; let format: String; let quality: Int }

    /// Each page as a JPG or a lossless WebP at 150 dpi, written by the core
    /// (the same file the desktop writes).
    static func pictures(core: Core, format: String) async throws -> [Data] {
        var out: [Data] = []
        let count = await core.pageCount
        for index in 0..<count {
            let reply = try await core.call(op: "export.image", args: ImageArgs(page: index, scale: 150 / 72, format: format, quality: 90))
            if let data = reply.blobs.first { out.append(data) }
        }
        return out
    }
}

extension Exporter {
    static func excel(_ model: DocumentModel) async throws -> URL {
        guard let core = await model.readyEngine() else { throw CoreError.closed }
        let data = try await OfficeConverter.file(.excel, of: core, name: model.name)
        let url = try folder().appending(path: "\(model.name).xlsx")
        try data.write(to: url)
        return url
    }

    static func powerPoint(_ model: DocumentModel) async throws -> URL {
        guard let core = await model.readyEngine() else { throw CoreError.closed }
        let data = try await OfficeConverter.file(.powerPoint, of: core, name: model.name)
        let url = try folder().appending(path: "\(model.name).pptx")
        try data.write(to: url)
        return url
    }

    /// `jpeg` or `webp`.
    static func pictures(_ model: DocumentModel, format: String) async throws -> [URL] {
        guard let core = await model.readyEngine() else { throw CoreError.closed }
        let data = try await OfficeExport.pictures(core: core, format: format)
        let folder = try folder()
        let digits = max(2, String(data.count).count)
        return try data.enumerated().map { index, bytes in
            let number = String(format: "%0\(digits)d", index + 1)
            let url = folder.appending(path: "\(model.name) \(number).\(format == "jpeg" ? "jpg" : format)")
            try bytes.write(to: url)
            return url
        }
    }
}
