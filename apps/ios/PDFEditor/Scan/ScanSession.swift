import CoreGraphics
import CoreImage
import Foundation
import Observation
import SwiftUI
import WarraqCore

/// What is being scanned: loose pages, a whiteboard, the two sides of a
/// card (or a passport's page), or an open book.
enum ScanMode: String, CaseIterable, Identifiable, Codable {
    case document
    case whiteboard
    case idCard
    case book

    var id: String { rawValue }

    var title: LocalizedStringKey {
        switch self {
        case .document: "Document"
        case .whiteboard: "Whiteboard"
        case .idCard: "ID Card"
        case .book: "Book"
        }
    }

    var symbol: String {
        switch self {
        case .document: "doc.viewfinder"
        case .whiteboard: "rectangle.inset.filled.and.person.filled"
        case .idCard: "person.text.rectangle"
        case .book: "book"
        }
    }

    /// ID mode composes the sides onto one page.
    var composesOnePage: Bool { self == .idCard }
}

/// Which side or half a page is, where the mode cares.
enum ScanSide: String, Codable, Sendable {
    case front
    case back
    case left
    case right

    var title: LocalizedStringKey {
        switch self {
        case .front: "Front"
        case .back: "Back"
        case .left: "Left page"
        case .right: "Right page"
        }
    }
}

/// What the scanner puts in front of the person as it opens. "Scan" goes
/// straight to the camera; "Create a PDF" is pictures into a PDF and goes to
/// the photo picker, which is what that card promises.
enum ScanStart: Sendable {
    case camera
    case pictures
}

/// Where a picture came from, which settles whether a page still has to be
/// found in it.
enum ScanOrigin: Sendable {
    /// VisionKit's document camera. It has already found the page, cut it out
    /// and squared it: `VNDocumentCameraScan.imageOfPage(at:)` hands back the
    /// page, not the photograph. Looking for a page in it again finds the
    /// picture's own edges — or, worse, whatever the segmentation model makes
    /// of a page that has no surroundings — and correcting by that bends a page
    /// that was already straight. The owner's TestFlight scans came back with
    /// the top-left corner higher than the rest for exactly this reason.
    case documentCamera
    /// A photograph: from Photos, from Files, or handed to the app. The page
    /// has still to be found in it.
    case picture
}

/// One captured page: the photo as taken, its corners, what the pipeline
/// made of it, and what Vision read off it.
struct ScanPage: Identifiable {
    let id: UUID
    var original: CGImage
    var quad: Quad
    /// Where `original` came from: a camera's page is already cut out.
    var origin: ScanOrigin = .picture
    var enhancement: Enhancement
    var side: ScanSide?
    /// The page inside its corners.
    var corrected: CGImage?
    /// The page after the enhancement.
    var enhanced: CGImage?
    /// Degrees counter-clockwise the deskew took out.
    var skew = 0.0
    /// Book mode: the bow taken out, in pixels, when it could be measured.
    var bow: Double?
    var recognition: Recognition?
    /// The slant Vision read the page at: 0 once deskewed; otherwise the
    /// slant measured before reading, which the text layer is turned by.
    var recognitionAngle = 0.0
    /// Bumped with every change; a result for an older version is dropped.
    var version = 0
    var isProcessing = false

    var originalSize: CGSize { CGSize(width: original.width, height: original.height) }
    /// What the screen shows: the best picture there is so far.
    var display: CGImage { enhanced ?? corrected ?? original }
}

/// A scan in progress: the pages captured so far, in order, each with its
/// corners and enhancement, the mode, and what the session can make of
/// them — a PDF with a text layer, and the text alone. Everything works on
/// pictures in memory; nothing is written until `savePDF`.
@MainActor @Observable
final class ScanSession {
    /// At most this many pages in one session.
    nonisolated static let maxPages = 50

    private var storedMode: ScanMode
    var mode: ScanMode {
        get { storedMode }
        set {
            guard newValue != storedMode else { return }
            storedMode = newValue
            for index in pages.indices {
                pages[index].enhancement.flattenCurvature = newValue == .book
                pages[index].enhancement.whiteboard = newValue == .whiteboard
                pages[index].side = nil
            }
            assignSides()
            for page in pages { process(page.id) }
            refreshComposedPage()
        }
    }
    private(set) var pages: [ScanPage] = []
    /// ID mode: a passport's page (ID-3) instead of a card (ID-1).
    var passport = false {
        didSet {
            guard passport != oldValue else { return }
            assignSides()
            refreshComposedPage()
        }
    }
    var selectedID: UUID? {
        didSet {
            // Another card chosen on the strip: the stage shows that one.
            if selectedID != oldValue, idKind != nil { refreshComposedPage() }
        }
    }
    /// While the compare button is held: the stage shows the page cut out
    /// but not enhanced.
    var previewOriginal = false
    /// The enhancement new pages start with.
    var defaultEnhancement: Enhancement
    var ocrEnabled = true
    /// The languages chosen in Settings ("ar", "en"), before the device's answer.
    var chosenLanguages: [String]
    /// Vision's own list on this device.
    let supportedLanguages: [String]
    private(set) var isBusy = false
    private(set) var busyMessage: LocalizedStringKey?
    /// Something that went wrong, shown once: one of the app's own messages
    /// (a key of the String Catalog), or the system's.
    var error: LocalizedStringKey?
    /// The message is about pages that did not come in, not a failed scan.
    private(set) var isErrorAboutPagesLeftOut = false
    /// The PDF just written, and the text just read.
    private(set) var savedURL: URL?
    ///
    /// The text belongs to the pages it was read from, in their order: after a
    /// page is added, moved, removed or cut anew it is no longer theirs, and
    /// the sheet asks to read again. It went on showing the old words, with no
    /// way to read the new page (2027-01-01).
    var recognizedText: String? { reading?.pages == pagesAsTheyAre ? reading?.text : nil }
    /// Pages that could not be read at all, which is not the same as a page
    /// with no words on it. Said, never passed over.
    var unreadPages: Int { reading?.pages == pagesAsTheyAre ? reading?.failed ?? 0 : 0 }

    /// What was read, and the pages it was read from.
    private struct Reading {
        let pages: [String]
        let text: String
        let failed: Int
    }
    private var reading: Reading?

    /// Every page in its order, as it is now: `version` goes up with each change.
    private var pagesAsTheyAre: [String] {
        pages.map { "\($0.id) \($0.version)" } + [idKind.map { "\($0)" } ?? "pages"]
    }

    /// Reads the words of a picture: Vision, or a test's stand-in.
    @ObservationIgnored var reader: @Sendable (CGImage, [String]) throws -> Recognition = { try TextRecognizer.recognize($0, languages: $1) }
    /// ID and passport modes: the page of the PDF the chosen picture is on,
    /// as the stage shows it. Only that one is kept drawn (each is some 35 MB);
    /// the others are drawn as the PDF is made (`outputs`).
    private(set) var composedPage: CGImage?
    /// The latest drawing asked for; an earlier one that ends after it is dropped.
    @ObservationIgnored private var composition = 0
    let documentsFolder: URL
    /// The pictures the scanner was opened with were asked for already. Kept
    /// here and not in the view: SwiftUI can build the scanner's view a second
    /// time around the same session, with the view's own flags new again, and
    /// every picture then came in twice (a book's spread gave four pages, one
    /// ID card two: GitHub's iPad, 2026-12-31).
    @ObservationIgnored private(set) var tookStart = false

    /// True the first time only.
    func takesStart() -> Bool {
        guard !tookStart else { return false }
        tookStart = true
        return true
    }

    /// Pictures are on their way in from outside, so the camera is not opened
    /// over them. Here for the same reason.
    @ObservationIgnored var expectsPictures = false

    init(mode: ScanMode = .document,
         documentsFolder: URL = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0],
         enhancement: Enhancement = Enhancement(),
         languages: [String] = ["ar", "en"],
         supportedLanguages: [String]? = nil) {
        self.storedMode = mode
        self.documentsFolder = documentsFolder
        self.defaultEnhancement = enhancement
        self.chosenLanguages = languages
        self.supportedLanguages = supportedLanguages ?? TextRecognizer.supportedLanguages()
    }

    // MARK: - What the session reads

    /// The languages Vision will be asked to read, as it names them.
    var readingLanguages: [String] {
        TextRecognizer.languages(chosen: chosenLanguages, supported: supportedLanguages)
    }

    var readsArabic: Bool {
        TextRecognizer.supports("ar", in: supportedLanguages)
    }

    /// "Arabic, English" — the languages the device will read, named.
    var readingLanguageNames: String {
        readingLanguages.map(TextRecognizer.name(of:)).joined(separator: ", ")
    }

    // MARK: - Pages

    var selected: ScanPage? {
        pages.first { $0.id == selectedID } ?? pages.last
    }

    var selectedIndex: Int? {
        guard let selected else { return nil }
        return pages.firstIndex { $0.id == selected.id }
    }

    func page(_ id: UUID) -> ScanPage? {
        pages.first { $0.id == id }
    }

    /// Takes pictures into the session: the page found in each (Vision), or
    /// in book mode the spread cut at its gutter into two pages. A picture from
    /// the document camera is already the page, so nothing is looked for in it
    /// and nothing is corrected — the corners start on the whole picture, where
    /// they can still be moved by hand.
    ///
    /// What does not come in is said, never dropped in silence: the pages past
    /// `maxPages` (a book's picture is two), and those the caller had to leave
    /// out before this — `beyond` more than it handed over, `unreadable` that
    /// were no picture.
    func add(images: [CGImage], origin: ScanOrigin = .picture, detect: Bool = true, beyond: Int = 0, unreadable: Int = 0) async {
        let find = detect && origin == .picture
        var left = images.count + beyond
        for image in images {
            let placeholder = UUID()
            let mode = mode
            let detected = await Task.detached(priority: .userInitiated) { () -> (quad: Quad?, halves: (CGImage, CGImage)?) in
                let quad = !find ? nil : mode == .book ? ScanPipeline.detectSpread(in: image) : ScanPipeline.detectPage(in: image)
                guard mode == .book else { return (quad, nil) }
                let spread = ScanPipeline.corrected(image, quad: quad ?? .whole(CGSize(width: image.width, height: image.height)))
                let split = BookSplitter.split(spread)
                return (quad, (split.left, split.right))
            }.value
            // Counted here, after the wait: pages may have come in meanwhile.
            guard pages.count + (detected.halves == nil ? 1 : 2) <= Self.maxPages else { break }
            left -= 1
            if let halves = detected.halves {
                append(ScanPage(id: placeholder, original: halves.0, quad: .whole(CGSize(width: halves.0.width, height: halves.0.height)),
                                origin: origin, enhancement: pageEnhancement(), side: .left))
                append(ScanPage(id: UUID(), original: halves.1, quad: .whole(CGSize(width: halves.1.width, height: halves.1.height)),
                                origin: origin, enhancement: pageEnhancement(), side: .right))
            } else {
                let size = CGSize(width: image.width, height: image.height)
                append(ScanPage(id: placeholder, original: image, quad: detected.quad ?? .whole(size),
                                origin: origin, enhancement: pageEnhancement()))
            }
        }
        sayLeftOut(full: left, unreadable: unreadable)
    }

    /// Says how many of the pictures did not come in, and why.
    private func sayLeftOut(full: Int, unreadable: Int) {
        guard full > 0 || unreadable > 0 else { return }
        isErrorAboutPagesLeftOut = true
        if full > 0, unreadable > 0 {
            error = "A scan holds \(Self.maxPages) pages. Pictures left out: \(full), and \(unreadable) more could not be read. Save this scan, then scan the rest as a new one."
        } else if full > 0 {
            error = "A scan holds \(Self.maxPages) pages. Pictures left out: \(full). Save this scan, then scan the rest as a new one."
        } else {
            error = "Pictures that could not be read, and were left out: \(unreadable)."
        }
    }

    /// The message was read.
    func clearError() {
        error = nil
        isErrorAboutPagesLeftOut = false
    }

    /// The corners Vision finds in a page's own picture, or the whole picture
    /// for a page the camera has already cut out. "Auto" asks this again.
    func findQuad(for id: UUID) async {
        guard let page = pages.first(where: { $0.id == id }) else { return }
        guard page.origin == .picture else {
            setQuad(.whole(page.originalSize), for: id)
            return
        }
        let image = page.original
        let book = mode == .book
        let found = await Task.detached(priority: .userInitiated) {
            book ? ScanPipeline.detectSpread(in: image) : ScanPipeline.detectPage(in: image)
        }.value
        setQuad(found ?? .whole(page.originalSize), for: id)
    }

    /// The kind of ID page the mode composes, if any.
    var idKind: IDPageComposer.Kind? {
        mode == .idCard ? (passport ? .passport : .card) : nil
    }

    private func pageEnhancement() -> Enhancement {
        var enhancement = defaultEnhancement
        enhancement.flattenCurvature = mode == .book
        enhancement.whiteboard = mode == .whiteboard
        return enhancement
    }

    private func append(_ page: ScanPage) {
        withAnimation(Motion.flick) {
            pages.append(page)
            selectedID = page.id
        }
        assignSides()
        process(page.id)
    }

    /// Front and back in ID mode; the passport's page; left and right in a book.
    private func assignSides() {
        switch mode {
        case .idCard where !passport:
            // Card after card: front, back, front, back.
            for index in pages.indices { pages[index].side = index.isMultiple(of: 2) ? .front : .back }
        case .idCard:
            for index in pages.indices { pages[index].side = .front }
        case .book:
            for index in pages.indices where pages[index].side == nil {
                pages[index].side = index.isMultiple(of: 2) ? .left : .right
            }
        case .document, .whiteboard:
            for index in pages.indices { pages[index].side = nil }
        }
    }

    /// Another picture in the place of a page. A camera's page is already cut
    /// out, as in `add(images:origin:detect:)`.
    func retake(_ id: UUID, with image: CGImage, origin: ScanOrigin = .picture) async {
        guard let index = pages.firstIndex(where: { $0.id == id }) else { return }
        let quad = origin == .picture
            ? await Task.detached(priority: .userInitiated) { ScanPipeline.detectPage(in: image) }.value
            : nil
        guard let current = pages.firstIndex(where: { $0.id == id }), current == index || pages.indices.contains(current) else { return }
        pages[current].original = image
        pages[current].origin = origin
        pages[current].quad = quad ?? .whole(CGSize(width: image.width, height: image.height))
        pages[current].corrected = nil
        pages[current].enhanced = nil
        pages[current].recognition = nil
        selectedID = id
        process(id)
    }

    func remove(_ id: UUID) {
        guard let index = pages.firstIndex(where: { $0.id == id }) else { return }
        withAnimation(Motion.travel) {
            pages.remove(at: index)
            if selectedID == id {
                selectedID = pages.isEmpty ? nil : pages[min(index, pages.count - 1)].id
            }
        }
        assignSides()
        refreshComposedPage()
    }

    /// Puts a page before another (or at the end when `before` is nil).
    func move(_ id: UUID, before target: UUID?) {
        guard let from = pages.firstIndex(where: { $0.id == id }) else { return }
        var to = target.flatMap { t in pages.firstIndex { $0.id == t } } ?? pages.count
        if from < to { to -= 1 }
        guard from != to else { return }
        withAnimation(Motion.travel) {
            let page = pages.remove(at: from)
            pages.insert(page, at: to)
        }
        assignSides()
        refreshComposedPage()
    }

    func move(fromOffsets source: IndexSet, toOffset destination: Int) {
        withAnimation(Motion.travel) {
            pages.move(fromOffsets: source, toOffset: destination)
        }
        assignSides()
        refreshComposedPage()
    }

    func setQuad(_ quad: Quad, for id: UUID) {
        guard let index = pages.firstIndex(where: { $0.id == id }) else { return }
        let clamped = quad.clamped(to: pages[index].originalSize)
        guard clamped != pages[index].quad else { return }
        pages[index].quad = clamped
        pages[index].corrected = nil
        pages[index].enhanced = nil
        pages[index].recognition = nil
        process(id)
    }

    func setEnhancement(_ enhancement: Enhancement, for id: UUID) {
        guard let index = pages.firstIndex(where: { $0.id == id }), pages[index].enhancement != enhancement else { return }
        pages[index].enhancement = enhancement
        pages[index].enhanced = nil
        pages[index].recognition = nil
        process(id)
    }

    /// The same enhancement for every page from now on.
    func setEnhancementForAll(_ enhancement: Enhancement) {
        defaultEnhancement = enhancement
        for page in pages { setEnhancement(enhancement, for: page.id) }
    }

    /// Runs the pipeline for a page off the main thread and keeps the
    /// result if the page has not changed since.
    private func process(_ id: UUID) {
        guard let index = pages.firstIndex(where: { $0.id == id }) else { return }
        pages[index].version += 1
        pages[index].isProcessing = true
        let version = pages[index].version
        let original = pages[index].original
        let quad = pages[index].quad
        let enhancement = pages[index].enhancement
        Task.detached(priority: .userInitiated) {
            let corrected = ScanPipeline.corrected(original, quad: quad)
            let enhanced = ScanPipeline.enhance(corrected, with: enhancement)
            await self.took(id: id, version: version, corrected: corrected, enhanced: enhanced)
        }
    }

    private func took(id: UUID, version: Int, corrected: CGImage, enhanced: EnhancedPage) {
        guard let index = pages.firstIndex(where: { $0.id == id }), pages[index].version == version else { return }
        pages[index].corrected = corrected
        pages[index].enhanced = enhanced.image
        pages[index].skew = enhanced.skew
        pages[index].bow = enhanced.bow
        pages[index].isProcessing = false
        refreshComposedPage()
    }

    var isProcessing: Bool {
        pages.contains { $0.isProcessing }
    }

    /// ID and passport modes: the composed page follows the sides, and the
    /// picture chosen on the strip.
    private func refreshComposedPage() {
        composition += 1
        guard idKind != nil, let index = selectedOutput else {
            composedPage = nil
            return
        }
        let output = outputs()[index]
        let turn = composition
        Task.detached(priority: .userInitiated) {
            let composed = output.picture()
            await self.show(composed, turn: turn)
        }
    }

    private func show(_ composed: CGImage?, turn: Int) {
        if turn == composition { composedPage = composed }
    }

    // MARK: - Reading and saving

    /// One page of the PDF: a page as enhanced, or the sides of one card
    /// (one passport) that are drawn on a page together.
    struct Output: Sendable {
        let sides: [CGImage]
        let kind: IDPageComposer.Kind?

        /// The page's picture; a card's is drawn here, so not on the main thread.
        func picture() -> CGImage? {
            guard let kind else { return sides.first }
            return IDPageComposer.compose(sides: sides, kind: kind)
        }
    }

    /// The PDF's pages: in ID and passport modes one for each card, else one
    /// for each page.
    func outputs() -> [Output] {
        let pictures = pages.map(\.display)
        guard let kind = idKind else { return pictures.map { Output(sides: [$0], kind: nil) } }
        return stride(from: 0, to: pictures.count, by: kind.sides).map { start in
            Output(sides: Array(pictures[start..<min(start + kind.sides, pictures.count)]), kind: kind)
        }
    }

    /// How many pages the PDF will have.
    var outputCount: Int {
        guard let sides = idKind?.sides else { return pages.count }
        return (pages.count + sides - 1) / sides
    }

    /// Which of the PDF's pages the chosen picture is on.
    var selectedOutput: Int? {
        selectedIndex.map { $0 / (idKind?.sides ?? 1) }
    }

    /// The pictures of the PDF's pages, all at once: for a few pages only.
    func outputPictures() -> [CGImage] {
        outputs().compactMap { $0.picture() }
    }

    /// What one page of the PDF gave. `recognition` is nil when it could not be read.
    private struct PageRead: Sendable {
        let recognition: Recognition?
        let angle: Double
    }

    /// Reads one page of the PDF with Vision, straightened first when its
    /// lines still slant.
    nonisolated private static func read(_ picture: CGImage, languages: [String],
                                         with reader: @Sendable (CGImage, [String]) throws -> Recognition) -> PageRead {
        var angle = ScanPipeline.skewAngle(of: picture)
        var target = picture
        if abs(angle) >= 0.4, let level = ScanPipeline.render(ScanPipeline.rotated(CIImage(cgImage: picture), counterClockwiseDegrees: -angle)) {
            target = level
        } else {
            angle = 0
        }
        return PageRead(recognition: try? reader(target, languages), angle: angle)
    }

    /// The pipeline has finished on every page.
    private func settled() async throws {
        while isProcessing {
            try await Task.sleep(for: .milliseconds(60))
        }
    }

    /// Reads every page of the PDF, for the text alone.
    func recognize() async {
        try? await settled()
        let languages = readingLanguages
        let reader = reader
        let before = pagesAsTheyAre
        var results: [PageRead] = []
        for output in outputs() {
            let read = await Task.detached(priority: .userInitiated) { () -> PageRead in
                guard let picture = output.picture() else { return PageRead(recognition: nil, angle: 0) }
                return ScanSession.read(picture, languages: languages, with: reader)
            }.value
            results.append(read)
        }
        keep(results, of: before)
    }

    /// Keeps what was read from the pages as they were in `before`; changed
    /// since then, it is nobody's.
    private func keep(_ results: [PageRead], of before: [String]) {
        guard before == pagesAsTheyAre else { return }
        if !mode.composesOnePage {
            for (index, result) in results.enumerated() where index < pages.count {
                pages[index].recognition = result.recognition
                pages[index].recognitionAngle = result.angle
            }
        }
        reading = Reading(pages: before,
                          text: results.compactMap { $0.recognition?.text }.filter { !$0.isEmpty }.joined(separator: "\n\n"),
                          failed: results.filter { $0.recognition == nil }.count)
    }

    /// Writes the pages as a PDF into the Documents folder, with the text
    /// layer when OCR is on, and answers where it went.
    func savePDF(named name: String, locale: Locale = .current) async throws -> URL {
        guard !pages.isEmpty else { throw ScanError.noPages }
        isBusy = true
        busyMessage = ocrEnabled ? "Reading the text…" : "Making the PDF…"
        defer {
            isBusy = false
            busyMessage = nil
        }
        // Let the pipeline finish on every page first.
        try await settled()
        let languages = ocrEnabled ? readingLanguages : nil
        let reader = reader
        let before = pagesAsTheyAre
        var sheets: [ScanExporter.Sheet] = []
        // One page at a time, so only one card's drawing is held at once.
        for output in outputs() {
            let sheet = try await Task.detached(priority: .userInitiated) { () throws -> ScanExporter.Sheet in
                guard let picture = output.picture() else { throw ScanError.noPicture }
                let read = languages.map { ScanSession.read(picture, languages: $0, with: reader) }
                return try ScanExporter.sheet(picture, recognition: read?.recognition, angle: read?.angle ?? 0)
            }.value
            sheets.append(sheet)
        }
        if languages != nil { keep(sheets.map { PageRead(recognition: $0.recognition, angle: $0.angle) }, of: before) }
        busyMessage = "Making the PDF…"
        let title = name.isEmpty ? Self.defaultName(locale: locale) : name
        let made = try await ScanExporter.makePDF(sheets: sheets, title: title)
        try FileManager.default.createDirectory(at: documentsFolder, withIntermediateDirectories: true)
        let url = ScanExporter.freeURL(for: "\(Self.safeFileName(title)).pdf", in: documentsFolder)
        try made.bytes.write(to: url, options: .atomic)
        savedURL = url
        return url
    }

    /// Writes the recognised text as a note beside the PDF.
    func saveText(named name: String) throws -> URL {
        guard let recognizedText, !recognizedText.isEmpty else { throw ScanError.noText }
        try FileManager.default.createDirectory(at: documentsFolder, withIntermediateDirectories: true)
        let url = ScanExporter.freeURL(for: "\(Self.safeFileName(name)).txt", in: documentsFolder)
        try recognizedText.write(to: url, atomically: true, encoding: .utf8)
        return url
    }

    /// "Scan 2026-09-21 14.32" — a file name, so a String rather than a
    /// `Text`: looked up for the interface's locale, which follows the
    /// language chosen in Settings at once.
    nonisolated static func defaultName(now: Date = .now, locale: Locale = .current) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd HH.mm"
        return String(localized: "Scan", locale: locale) + " " + formatter.string(from: now)
    }

    /// A name a file system takes: no slashes or colons, nothing hidden, not empty.
    nonisolated static func safeFileName(_ name: String) -> String {
        var cleaned = name.replacingOccurrences(of: "/", with: "-").replacingOccurrences(of: ":", with: "-")
        cleaned = cleaned.trimmingCharacters(in: .whitespacesAndNewlines)
        while cleaned.hasPrefix(".") { cleaned.removeFirst() }
        if cleaned.isEmpty { cleaned = defaultName() }
        return String(cleaned.prefix(120))
    }
}

enum ScanError: Error {
    case noPages
    case noText
    case noFont
    case noPicture

    /// What the interface shows: a key of the String Catalog.
    var message: LocalizedStringKey {
        switch self {
        case .noPages: "There are no pages to save yet."
        case .noText: "No text was read."
        case .noFont: "The text layer's font is missing from the app."
        case .noPicture: "The page could not be saved as a picture."
        }
    }
}

/// The PDF, through the core: `create.images` for the pages, then
/// `ocr.add_text_layer` for the words Vision read — the same invisible,
/// shaped, searchable layer every other host of the core writes.
enum ScanExporter {
    /// A4, the paper every scan lands on, in points.
    static let paper = CGSize(width: 595.276, height: 841.89)

    /// How a picture sits on its page, as the core places it: the paper
    /// turned to the picture's way, the picture fitted and centred.
    struct Placement: Equatable, Sendable {
        let paper: CGSize
        let scale: CGFloat
        let offset: CGPoint

        /// A pixel box on the picture as points on the page, `[x0, top, x1, bottom]`.
        func points(_ box: CGRect) -> [Float] {
            [Float(offset.x + box.minX * scale), Float(offset.y + box.minY * scale),
             Float(offset.x + box.maxX * scale), Float(offset.y + box.maxY * scale)]
        }
    }

    static func placement(of pixels: CGSize, on paper: CGSize = paper) -> Placement {
        let short = min(paper.width, paper.height), long = max(paper.width, paper.height)
        let landscape = pixels.width > pixels.height
        let page = landscape ? CGSize(width: long, height: short) : CGSize(width: short, height: long)
        let scale = min(page.width / pixels.width, page.height / pixels.height)
        let drawn = CGSize(width: pixels.width * scale, height: pixels.height * scale)
        return Placement(paper: page, scale: scale,
                         offset: CGPoint(x: (page.width - drawn.width) / 2, y: (page.height - drawn.height) / 2))
    }

    /// Now as a PDF date, `D:YYYYMMDDHHmmSSZ`, in UTC: the core has no clock.
    static func pdfDate(_ date: Date = .now) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: "UTC")
        formatter.dateFormat = "'D:'yyyyMMddHHmmss'Z'"
        return formatter.string(from: date)
    }

    /// The face the layer is written in: Amiri (OFL), bundled with the app.
    static func fontData() throws -> Data {
        guard let url = Bundle.main.url(forResource: "Amiri-Regular", withExtension: "ttf") else {
            throw ScanError.noFont
        }
        return try Data(contentsOf: url)
    }

    struct Made: Sendable {
        let bytes: Data
        let pages: Int
        let words: Int
    }

    private struct PaperArgs: Encodable {
        let width: Float
        let height: Float
    }

    private struct CreateArgs: Encodable {
        let paper: PaperArgs
        let orientation: String
        let margin: Float
        let title: String
        let created: String
    }

    private struct LayerWord: Encodable {
        let text: String
        let bbox: [Float]
    }

    private struct LayerPage: Encodable {
        let index: Int
        let words: [LayerWord]
        let angle: Float
    }

    private struct LayerArgs: Encodable {
        let pages: [LayerPage]
        let modified: String
    }

    /// One page of the PDF, packed: its picture, what was read on it, and the
    /// angle that was read at.
    struct Sheet: Sendable {
        let jpeg: Data
        let pixels: CGSize
        let recognition: Recognition?
        let angle: Double
    }

    static func sheet(_ picture: CGImage, recognition: Recognition?, angle: Double) throws -> Sheet {
        guard let jpeg = ScanPipeline.jpegData(picture) else { throw ScanError.noPicture }
        return Sheet(jpeg: jpeg, pixels: CGSize(width: picture.width, height: picture.height), recognition: recognition, angle: angle)
    }

    /// A PDF of the pictures, one to a page, with a text layer of the
    /// recognitions (one per picture, `nil` or empty for a page with no
    /// text) written at each page's angle.
    static func makePDF(pictures: [CGImage], recognitions: [Recognition?], angles: [Double], title: String, now: Date = .now) async throws -> Made {
        let sheets = try pictures.enumerated().map { index, picture in
            try sheet(picture, recognition: index < recognitions.count ? recognitions[index] : nil,
                      angle: index < angles.count ? angles[index] : 0)
        }
        return try await makePDF(sheets: sheets, title: title, now: now)
    }

    static func makePDF(sheets: [Sheet], title: String, now: Date = .now) async throws -> Made {
        guard !sheets.isEmpty else { throw ScanError.noPages }
        let createArgs = CreateArgs(paper: PaperArgs(width: Float(paper.width), height: Float(paper.height)),
                                    orientation: "auto", margin: 0, title: title, created: pdfDate(now))
        let created = try await Core.callStatic(op: "create.images", args: createArgs, blobs: sheets.map(\.jpeg))
        guard var bytes = created.blobs.first, !bytes.isEmpty else { throw CoreError.badReply("create.images answered no file") }
        let pageCount = created.object["pages"] as? Int ?? sheets.count

        var layerPages: [LayerPage] = []
        for (index, sheet) in sheets.enumerated() {
            guard let recognition = sheet.recognition, !recognition.words.isEmpty else { continue }
            let placement = placement(of: sheet.pixels)
            let words = recognition.words.map { LayerWord(text: $0.text, bbox: placement.points($0.box)) }
            layerPages.append(LayerPage(index: index, words: words, angle: Float(sheet.angle)))
        }
        var words = 0
        if !layerPages.isEmpty {
            let font = try fontData()
            let layered = try await Core.callStatic(op: "ocr.add_text_layer",
                                                    args: LayerArgs(pages: layerPages, modified: pdfDate(now)),
                                                    blobs: [bytes, font])
            words = layered.object["words"] as? Int ?? 0
            if let layeredBytes = layered.blobs.first, !layeredBytes.isEmpty, (layered.object["pages"] as? Int ?? 0) > 0 {
                bytes = layeredBytes
            }
        }
        return Made(bytes: bytes, pages: pageCount, words: words)
    }

    /// "Name.pdf", then "Name 2.pdf", "Name 3.pdf"…
    static func freeURL(for fileName: String, in folder: URL) -> URL {
        let base = (fileName as NSString).deletingPathExtension
        let ext = (fileName as NSString).pathExtension
        var candidate = folder.appending(path: fileName)
        var n = 2
        while FileManager.default.fileExists(atPath: candidate.path) {
            candidate = folder.appending(path: "\(base) \(n).\(ext)")
            n += 1
        }
        return candidate
    }
}
