import Foundation
import Observation
import PDFKit
import PencilKit
import SwiftUI
import WarraqCore

/// What the pen palette offers: PencilKit's pen, marker and pencil, and
/// the eraser that takes whole strokes.
enum InkKind: String, CaseIterable, Identifiable {
    case pen, marker, pencil, eraser

    var id: String { rawValue }

    var title: LocalizedStringKey {
        switch self {
        case .pen: "Pen"
        case .marker: "Marker"
        case .pencil: "Pencil"
        case .eraser: "Eraser"
        }
    }

    var symbol: String {
        switch self {
        case .pen: "pencil.tip"
        case .marker: "highlighter"
        case .pencil: "pencil"
        case .eraser: "eraser"
        }
    }
}

/// Where a note or a text box is about to go, waiting for its words.
struct PendingPlacement: Identifiable, Equatable {
    let id = UUID()
    let tool: AnnotationTool
    let pageIndex: Int
    /// In user space.
    let rect: CGRect
}

/// The markup state of one document: the tool in hand, its colour, the
/// Pencil's drawings not yet committed, and the way every mark reaches the
/// file — PDFKit draws the annotation, the core puts it alone on the file as
/// an incremental update (`file.annotate`), undo gets a step, and the haptic
/// fires on the commit.
@MainActor @Observable
final class AnnotationEditor {
    let model: DocumentModel
    var tool: AnnotationTool?
    var color: MarkupColor = .yellow
    var lineWidth: CGFloat = 4
    var inkKind: InkKind = .pen

    /// The PencilKit tool the palette describes.
    var inkTool: PKTool {
        switch inkKind {
        case .pen: PKInkingTool(.pen, color: color.uiColor, width: lineWidth)
        case .marker: PKInkingTool(.marker, color: color.uiColor.withAlphaComponent(0.6), width: lineWidth * 4)
        case .pencil: PKInkingTool(.pencil, color: color.uiColor, width: lineWidth)
        case .eraser: PKEraserTool(.vector)
        }
    }

    /// Changes when the pen's tool changes, so the canvases follow.
    var inkSignature: String { "\(inkKind.rawValue)/\(color.rawValue)/\(lineWidth)" }

    /// The Pencil's double-tap: the eraser, and back to the pen.
    func togglePencilEraser() {
        inkKind = inkKind == .eraser ? .pen : .eraser
    }
    var textSize: CGFloat = 14
    /// The Pencil's strokes per page, until `commitInk()` makes them ink
    /// annotations: the drawing as the canvas shows it, and the same
    /// strokes in user space (the overlay converts them as they land).
    var inkDrawings: [Int: PKDrawing] = [:]
    var inkPaths: [Int: [InkPath]] = [:]
    var pending: PendingPlacement?
    /// Goes up on every commit: the view's haptic trigger.
    private(set) var commits = 0
    private(set) var error: String?
    weak var undoManager: UndoManager?

    init(model: DocumentModel) {
        self.model = model
    }

    var hasUncommittedInk: Bool { inkPaths.values.contains { !$0.isEmpty } }

    // MARK: - Text markup

    /// Highlights, underlines or strikes through a selection, one
    /// annotation per line, and commits.
    func markup(_ selection: PDFSelection, as tool: AnnotationTool) {
        guard tool.isTextMarkup else { return }
        var marks: [Mark] = []
        for line in selection.selectionsByLine() {
            for page in line.pages {
                let bounds = line.bounds(for: page)
                guard bounds.width > 0, bounds.height > 0 else { continue }
                let annotation = PDFAnnotation(bounds: bounds, forType: tool.subtype, withProperties: nil)
                annotation.color = color.uiColor
                if let index = model.pdf?.index(for: page), index != NSNotFound { marks.append(Mark(page: index, annotation: annotation)) }
            }
        }
        add(marks)
    }

    // MARK: - Shapes

    func addShape(_ tool: AnnotationTool, in rect: CGRect, on pageIndex: Int) {
        guard model.pdf?.page(at: pageIndex) != nil, rect.width > 2, rect.height > 2 else { return }
        let annotation = PDFAnnotation(bounds: rect, forType: tool.subtype, withProperties: nil)
        annotation.color = color.uiColor
        let border = PDFBorder()
        border.lineWidth = lineWidth
        annotation.border = border
        add([Mark(page: pageIndex, annotation: annotation)])
    }

    func addArrow(from start: CGPoint, to end: CGPoint, on pageIndex: Int) {
        guard model.pdf?.page(at: pageIndex) != nil, hypot(end.x - start.x, end.y - start.y) > 4 else { return }
        let bounds = CGRect(x: min(start.x, end.x), y: min(start.y, end.y),
                            width: abs(end.x - start.x), height: abs(end.y - start.y))
            .insetBy(dx: -lineWidth * 3, dy: -lineWidth * 3)
        let annotation = PDFAnnotation(bounds: bounds, forType: .line, withProperties: nil)
        annotation.color = color.uiColor
        annotation.startPoint = start
        annotation.endPoint = end
        annotation.endLineStyle = .closedArrow
        annotation.interiorColor = color.uiColor
        let border = PDFBorder()
        border.lineWidth = lineWidth
        annotation.border = border
        add([Mark(page: pageIndex, annotation: annotation)])
    }

    // MARK: - Notes and text

    func addNote(_ text: String, at placement: PendingPlacement) {
        guard model.pdf?.page(at: placement.pageIndex) != nil else { return }
        let side: CGFloat = 22
        let bounds = CGRect(x: placement.rect.midX - side / 2, y: placement.rect.midY - side / 2, width: side, height: side)
        let annotation = PDFAnnotation(bounds: bounds, forType: .text, withProperties: nil)
        annotation.contents = text
        annotation.color = color.uiColor
        annotation.iconType = .comment
        add([Mark(page: placement.pageIndex, annotation: annotation)])
    }

    /// A text box. PDFKit draws it once; then the core redraws its
    /// appearance with shaped Arabic and a ToUnicode that reads back
    /// (`forms.fix_appearances`), so every viewer shows the words and every
    /// reader finds them.
    func addFreeText(_ text: String, at placement: PendingPlacement, size: CGFloat, rightToLeft: Bool) {
        guard model.pdf?.page(at: placement.pageIndex) != nil else { return }
        var rect = placement.rect
        if rect.width < 40 || rect.height < size * 1.5 {
            rect = CGRect(x: rect.minX, y: rect.maxY - size * 1.6, width: max(rect.width, 160), height: max(rect.height, size * 1.6))
        }
        let annotation = PDFAnnotation(bounds: rect, forType: .freeText, withProperties: nil)
        annotation.contents = text
        annotation.font = UIFont.systemFont(ofSize: size)
        annotation.fontColor = color.uiColor
        annotation.color = .clear
        annotation.alignment = rightToLeft ? .right : .left
        add([Mark(page: placement.pageIndex, annotation: annotation)], thenShapeArabic: true)
    }

    // MARK: - Ink

    /// Every stroke the Pencil left becomes an ink annotation of its colour
    /// and width (a PDF ink has one width: the pressure's variation stays
    /// on the canvas), then the pages commit together.
    func commitInk() {
        let pending = inkPaths.filter { !$0.value.isEmpty }
        inkDrawings.removeAll()
        inkPaths.removeAll()
        add(pending.flatMap { index, paths in paths.map { Mark(page: index, annotation: Self.inkAnnotation($0)) } })
    }

    /// Throws the strokes away instead.
    func discardInk() {
        inkDrawings.removeAll()
        inkPaths.removeAll()
    }

    /// A stroke, already in user space, as one ink annotation.
    static func inkAnnotation(_ ink: InkPath) -> PDFAnnotation {
        let width = max(ink.width, 1)
        let bounds = ink.path.bounds.insetBy(dx: -width, dy: -width)
        let annotation = PDFAnnotation(bounds: bounds, forType: .ink, withProperties: nil)
        annotation.color = ink.color
        let border = PDFBorder()
        border.lineWidth = width
        annotation.border = border
        annotation.add(ink.path)
        // A marker is see-through. The colour's alpha is what this app
        // draws; /CA says the same to every other reader, so the marker
        // never covers the words under it there.
        var alpha: CGFloat = 1
        ink.color.getRed(nil, green: nil, blue: nil, alpha: &alpha)
        if alpha < 0.99 {
            annotation.setValue(NSNumber(value: Double(alpha)), forAnnotationKey: PDFAnnotationKey(rawValue: "/CA"))
        }
        return annotation
    }

    // MARK: - Removing

    func remove(_ annotation: PDFAnnotation) {
        guard let page = annotation.page, let index = model.pdf?.index(for: page), index != NSNotFound,
              let subtype = annotation.type else { return }
        let box = annotation.bounds
        page.removeAnnotation(annotation)
        commit(DocumentModel.MarkChange(removed: [
            DocumentModel.RemovedMark(page: index, subtype: subtype, rect: [box.minX, box.minY, box.maxX, box.maxY].map(Double.init)),
        ]))
    }

    /// Every markup annotation in the document, in page order.
    var annotations: [(page: Int, annotation: PDFAnnotation)] {
        guard let pdf = model.pdf else { return [] }
        return (0..<pdf.pageCount).flatMap { index -> [(Int, PDFAnnotation)] in
            (pdf.page(at: index)?.annotations ?? []).filter(\.isMarkup).map { (index, $0) }
        }
    }

    // MARK: - Committing

    /// The commit under way, so a test (or a Done that follows at once)
    /// can wait for it.
    private(set) var pendingCommit: Task<Void, Never>?

    /// A new mark and the page it goes on.
    private struct Mark {
        let page: Int
        let annotation: PDFAnnotation
    }

    /// Shows new marks on their pages and commits them. PDFKit writes them
    /// on blank pages first, so the core takes them and nothing of PDFKit's
    /// own writing of the document (`DocumentModel.annotate`).
    private func add(_ marks: [Mark], thenShapeArabic: Bool = false) {
        guard let pdf = model.pdf, !marks.isEmpty else { return }
        let blank = PDFDocument()
        var change = DocumentModel.MarkChange()
        for index in Set(marks.map(\.page)).sorted() {
            guard let page = pdf.page(at: index) else { continue }
            let sheet = PDFPage()
            sheet.setBounds(page.bounds(for: .mediaBox), for: .mediaBox)
            sheet.setBounds(page.bounds(for: .cropBox), for: .cropBox)
            sheet.rotation = page.rotation
            blank.insert(sheet, at: blank.pageCount)
            for mark in marks where mark.page == index { sheet.addAnnotation(mark.annotation) }
            change.pages.append(index)
        }
        guard !change.pages.isEmpty else { return }
        guard let written = blank.dataRepresentation() else {
            error = CoreError.badReply("no marks").localizedDescription
            return
        }
        change.marks = written
        // On the page itself at once: the file follows in a moment.
        for mark in marks {
            mark.annotation.page?.removeAnnotation(mark.annotation)
            pdf.page(at: mark.page)?.addAnnotation(mark.annotation)
        }
        commit(change, thenShapeArabic: thenShapeArabic)
    }

    /// Commits marks to the model — and, for a text box, has the core
    /// reshape its Arabic in the bundled face on the way, as one step of
    /// undo.
    private func commit(_ change: DocumentModel.MarkChange, thenShapeArabic: Bool = false) {
        let undoManager = self.undoManager
        let previous = pendingCommit
        let font = thenShapeArabic ? AppFonts.arabic : nil
        pendingCommit = Task {
            await previous?.value
            do {
                try await model.annotate(change, undoManager: undoManager, arabicFont: font)
                commits += 1
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    /// Waits for every commit started so far.
    func settle() async {
        while let task = pendingCommit {
            await task.value
            if pendingCommit == task { pendingCommit = nil }
        }
    }

    func clearError() {
        error = nil
    }
}

/// The Arabic face the core writes with — Amiri (SIL OFL), subset and
/// embedded on each write.
enum AppFonts {
    static let arabic: Data? = {
        guard let url = Bundle.main.url(forResource: "Amiri-Regular", withExtension: "ttf") else { return nil }
        return try? Data(contentsOf: url)
    }()

    /// The faces for what the Arabic one lacks: other alphabets (Inter), and
    /// signs (Noto Sans Symbols 2). A ✓ typed in a field was drawn as the
    /// empty box of a missing letter (2026-12-31).
    static let more: [Data] = ["Inter-Variable", "NotoSansSymbols2-Subset"].compactMap { name in
        Bundle.main.url(forResource: name, withExtension: "ttf").flatMap { try? Data(contentsOf: $0) }
    }
}
