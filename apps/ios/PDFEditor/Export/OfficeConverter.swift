import Foundation
import ImageIO
import JavaScriptCore
import UniformTypeIdentifiers
import WarraqCore

/// PDF to Word, Excel and PowerPoint: the computer's own converter
/// (`packages/ui/src/export`), run here by the system's JavaScript engine
/// from one file in the app, `Resources/converter.js`. It reads the pages
/// through the same core, on this device; nothing is sent.
///
/// Until 2026-12-31 the app had a converter of its own in Swift. What was
/// fixed on the computer stayed wrong here: slides all in black Arial, a
/// paragraph in one look whatever its words had, and no tables in Word.
///
/// The file is made by `pnpm --filter @warraq/ui build:phone-converter`, and
/// a test there fails when it is older than its source.
enum OfficeConverter {
    enum Kind: Sendable {
        /// Each page as it looks, its text in boxes to edit.
        case word
        /// Flowing paragraphs and tables.
        case wordText
        case excel
        case powerPoint

        var fileExtension: String {
            switch self {
            case .word, .wordText: "docx"
            case .excel: "xlsx"
            case .powerPoint: "pptx"
            }
        }
    }

    /// The document has no words to put in the file: a scan, most likely.
    struct NoText: LocalizedError {
        var errorDescription: String? { String(localized: "This file has no text to export.") }
    }

    /// The file, from the document `core` has open. `name` is the document's.
    static func file(_ kind: Kind, of core: Core, name: String, locale: Locale = .current) async throws -> Data {
        try await Conversion().run(kind, of: core, name: name, locale: locale)
    }

    /// A PDF made of a Word, Excel, PowerPoint, web or text file, and what of
    /// the file is not in it.
    struct Made: Sendable {
        let bytes: Data
        /// Pictures and charts that could not be drawn, or are on the internet.
        var pictures = 0
        /// Characters none of the faces has.
        var letters = 0
        /// The file was too large to take whole.
        var truncated = false
        /// Words that look right and cannot be searched or copied.
        var unread = 0
        /// An Excel file of before 2007 with its cells alone, no colours.
        var plain = false
        /// The system's viewer drew a workbook: it draws one sheet.
        var firstSheetOnly = false
    }

    /// The other way: a PDF of the file `bytes`, by the computer's readers.
    /// `name` tells a text file from Markdown and a web page.
    static func pdf(of bytes: Data, name: String) async throws -> Made {
        try await Conversion().create(from: bytes, name: name)
    }

    /// RGBA (over white, so opaque) as a PNG that knows its resolution.
    static func png(width: Int, height: Int, rgba: Data, dpi: Double) -> Data? {
        guard width > 0, height > 0, rgba.count >= width * height * 4,
              let provider = CGDataProvider(data: rgba as CFData),
              let image = CGImage(width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4,
                                  space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue),
                                  provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)
        else { return nil }
        let out = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(out, UTType.png.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, [kCGImagePropertyDPIWidth: dpi, kCGImagePropertyDPIHeight: dpi] as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { return nil }
        return out as Data
    }
}

/// One conversion, with an engine of its own. The converter asks for what
/// it needs a step at a time (`next`), and is given it (`answer`): the core
/// answers when it can, and the engine is used from one place at a time.
private actor Conversion {
    private let context: JSContext
    private let converter: JSValue

    init() throws {
        guard let url = Bundle.main.url(forResource: "converter", withExtension: "js"),
              let source = try? String(contentsOf: url, encoding: .utf8),
              let context = JSContext()
        else { throw CoreError.badReply("the converter is not in the app") }
        // The page pictures are written by the system: in this engine, which
        // runs without a compiler, packing one took most of a page's time.
        let hostPng: @convention(block) (Int, Int, JSValue, Double) -> JSValue? = { width, height, rgba, dpi in
            guard let context = JSContext.current(), let pixels = JSBytes.data(of: rgba),
                  let png = OfficeConverter.png(width: width, height: height, rgba: pixels, dpi: dpi)
            else { return nil }
            return JSBytes.buffer(png, in: context)
        }
        context.setObject(unsafeBitCast(hostPng, to: AnyObject.self), forKeyedSubscript: "hostPng" as NSString)
        context.evaluateScript(source)
        guard context.exception == nil, let converter = context.objectForKeyedSubscript("ZoodConverter"), converter.isObject else {
            throw CoreError.badReply("the converter did not start: \(context.exception?.toString() ?? "nothing there")")
        }
        self.context = context
        self.converter = converter
    }

    private struct Request: Encodable {
        let format: String
        let textOnly: Bool
        let name: String
        let pageSizes: [[Float]]
        let pageLabels: [String]
    }

    private struct Drawn: Encodable { let width: Int; let height: Int }

    func run(_ kind: OfficeConverter.Kind, of core: Core, name: String, locale: Locale) async throws -> Data {
        let count = await core.pageCount
        var sizes: [[Float]] = []
        for index in 0..<count {
            let size = try await core.pageSize(index)
            sizes.append([size.width, size.height])
        }
        let labels = (0..<count).map { String(localized: "Page \($0 + 1)", locale: locale) }
        try invoke("start", [try json(Request(format: kind.fileExtension, textOnly: kind == .wordText, name: name, pageSizes: sizes, pageLabels: labels))])
        let done = try await carry(core)
        guard let bytes = done.forProperty("bytes"), !bytes.isNull else { throw OfficeConverter.NoText() }
        guard let file = JSBytes.data(of: bytes) else { throw CoreError.badReply("the converter answered no file") }
        return file
    }

    func create(from bytes: Data, name: String) async throws -> OfficeConverter.Made {
        guard let source = JSBytes.buffer(bytes, in: context) else { throw CoreError.badReply("the file could not be given to the converter") }
        try invoke("startCreate", [name, source])
        let done = try await carry(nil)
        guard let bytes = done.forProperty("bytes"), let file = JSBytes.data(of: bytes), !file.isEmpty else {
            throw CoreError.badReply("the converter answered no file")
        }
        let left = done.forProperty("left")
        return OfficeConverter.Made(bytes: file,
                                    pictures: Int(left?.forProperty("pictures")?.toInt32() ?? 0),
                                    letters: Int(left?.forProperty("letters")?.toInt32() ?? 0),
                                    truncated: left?.forProperty("truncated")?.toBool() ?? false)
    }

    /// Gives the converter what it asks for until it is done; answers its last
    /// step. `core` has the document of an export; a file made a PDF has none.
    private func carry(_ core: Core?) async throws -> JSValue {
        // What the core refused, to be thrown as it was and not as the converter tells it.
        var refusal: (any Error)?
        while true {
            try Task.checkCancellation()
            guard let step = try invoke("next"), step.isObject else {
                throw CoreError.badReply("the converter stopped half way")
            }
            let what = text(step, "kind")
            if what == "done" {
                return step
            }
            if what == "failed" {
                throw refusal ?? CoreError.badReply(text(step, "message"))
            }
            let id = number(step, "id")
            do {
                let reply: Reply
                if let given = try await withoutDocument(what, step) {
                    reply = given
                } else if let core {
                    reply = try await fromDocument(what, step, core)
                } else {
                    throw CoreError.badReply("the converter asked for “\(what)”")
                }
                let blobs = reply.blobs.compactMap { JSBytes.buffer($0, in: context) }
                try invoke("answer", [id, reply.json, blobs])
            } catch {
                refusal = error
                try invoke("refuse", [id, "\(error)"])
            }
            // A page's pictures are eight megabytes each: gone when it is done, not when the engine thinks of it.
            if what == "render" { JSGarbageCollect(context.jsGlobalContextRef) }
        }
    }

    private func fromDocument(_ what: String, _ step: JSValue, _ core: Core) async throws -> Reply {
        switch what {
        case "call":
            return try await core.call(op: text(step, "op"), args: text(step, "args"))
        case "paragraphs":
            let found = try await core.paragraphs(page: number(step, "page"))
            return Reply(json: try json(found))
        case "text":
            let words = try await core.extractText(page: number(step, "page"))
            return Reply(json: try json(words))
        case "render":
            let scale = Float(step.forProperty("scale")?.toDouble() ?? 1)
            let page = try await core.renderPage(number(step, "page"), scale: scale)
            return Reply(json: try json(Drawn(width: page.width, height: page.height)), blobs: [page.rgba])
        default:
            throw CoreError.badReply("the converter asked for “\(what)”")
        }
    }

    /// What needs no open document; nil when `what` is not one of these.
    private func withoutDocument(_ what: String, _ step: JSValue) async throws -> Reply? {
        switch what {
        case "static":
            return try await Core.callStatic(op: text(step, "op"), args: text(step, "args"), blobs: try blobs(step))
        case "fonts":
            let faces = OfficeFonts.bundled()
            return Reply(json: try json(faces.map(\.name)), blobs: faces.map(\.bytes))
        case "font":
            let face = OfficeFonts.installed(family: text(step, "family"), text: text(step, "text"))
            return Reply(json: "{}", blobs: face.map { [$0] } ?? [])
        case "picture":
            let drawn = try blobs(step).first.flatMap(PDFMaker.prepare)
            return Reply(json: "{}", blobs: drawn.map { [$0] } ?? [])
        default:
            return nil
        }
    }

    private func blobs(_ step: JSValue) throws -> [Data] {
        guard let list = step.forProperty("blobs"), list.isArray else { return [] }
        return try (0..<number(list, "length")).map { index in
            guard let data = list.atIndex(index).flatMap(JSBytes.data) else { throw CoreError.badReply("the converter gave no bytes") }
            return data
        }
    }

    @discardableResult
    private func invoke(_ name: String, _ arguments: [Any] = []) throws -> JSValue? {
        let value = converter.invokeMethod(name, withArguments: arguments)
        if let exception = context.exception {
            context.exception = nil
            throw CoreError.badReply("the converter failed: \(exception.toString() ?? "")")
        }
        return value
    }

    private func text(_ step: JSValue, _ name: String) -> String {
        step.forProperty(name)?.toString() ?? ""
    }

    private func number(_ step: JSValue, _ name: String) -> Int {
        Int(step.forProperty(name)?.toInt32() ?? 0)
    }

    private func json(_ value: some Encodable) throws -> String {
        String(decoding: try JSONEncoder().encode(value), as: UTF8.self)
    }
}

/// Bytes in and out of the JavaScript engine.
private enum JSBytes {
    /// An `ArrayBuffer` with a copy of `data`.
    static func buffer(_ data: Data, in context: JSContext) -> JSValue? {
        let bytes = UnsafeMutableRawPointer.allocate(byteCount: max(1, data.count), alignment: 16)
        data.copyBytes(to: UnsafeMutableRawBufferPointer(start: bytes, count: data.count))
        // The engine frees them, also when it could not make the buffer.
        guard let object = JSObjectMakeArrayBufferWithBytesNoCopy(context.jsGlobalContextRef, bytes, data.count, { bytes, _ in bytes?.deallocate() }, nil, nil) else { return nil }
        return JSValue(jsValueRef: object, in: context)
    }

    /// A copy of a `Uint8Array`'s bytes, or an `ArrayBuffer`'s.
    static func data(of value: JSValue) -> Data? {
        guard let context = value.context?.jsGlobalContextRef, let ref = value.jsValueRef, value.isObject,
              let object = JSValueToObject(context, ref, nil)
        else { return nil }
        switch JSValueGetTypedArrayType(context, ref, nil) {
        case kJSTypedArrayTypeUint8Array:
            let count = JSObjectGetTypedArrayByteLength(context, object, nil)
            guard count > 0 else { return Data() }
            // The pointer is to the start of the buffer the array looks into.
            guard let bytes = JSObjectGetTypedArrayBytesPtr(context, object, nil) else { return nil }
            return Data(bytes: bytes + JSObjectGetTypedArrayByteOffset(context, object, nil), count: count)
        case kJSTypedArrayTypeArrayBuffer:
            let count = JSObjectGetArrayBufferByteLength(context, object, nil)
            guard count > 0 else { return Data() }
            guard let bytes = JSObjectGetArrayBufferBytesPtr(context, object, nil) else { return nil }
            return Data(bytes: bytes, count: count)
        default:
            return nil
        }
    }
}
