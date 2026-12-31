import Observation
import PDFKit
import PencilKit
import UIKit
import UIKit.UIGestureRecognizerSubclass

/// Whether an Apple Pencil is in use in this run of the app. Until one
/// touches a page, a finger draws (an iPhone, an iPad with no Pencil). From
/// the Pencil's first touch only the Pencil draws, so a resting palm leaves
/// no marks and one finger scrolls the page as it does everywhere else; the
/// pen palette then offers "Draw with finger" to turn that back.
@MainActor @Observable
final class PencilUse {
    static let shared = PencilUse()
    static let changed = Notification.Name("zood.pencilUse.changed")

    private(set) var seen = false
    var fingerDraws = false {
        didSet { NotificationCenter.default.post(name: Self.changed, object: nil) }
    }

    var policy: PKCanvasViewDrawingPolicy { seen && !fingerDraws ? .pencilOnly : .anyInput }

    func pencilTouched() {
        guard !seen else { return }
        seen = true
        NotificationCenter.default.post(name: Self.changed, object: nil)
    }
}

/// Notices an Apple Pencil touching the canvas, and takes nothing: it fails
/// at once, so the stroke is PencilKit's as before.
final class PencilSpotter: UIGestureRecognizer {
    var onPencil: (() -> Void)?

    override init(target: Any?, action: Selector?) {
        super.init(target: target, action: action)
        allowedTouchTypes = [NSNumber(value: UITouch.TouchType.pencil.rawValue)]
        cancelsTouchesInView = false
        delaysTouchesBegan = false
        delaysTouchesEnded = false
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        onPencil?()
        state = .failed
    }
}

/// The view PDFKit lays over each page (`PDFPageOverlayViewProvider`): the
/// Pencil's canvas while the drawing tool is in hand,
/// and the gestures of the other tools — a drag that marks text or draws a
/// box, a tap that drops a note — each tracking the finger 1:1 and
/// committing on release. Without a tool it lets every touch through to
/// PDFKit's own scrolling, pinching and selecting.
@MainActor
final class PageOverlayView: UIView, PKCanvasViewDelegate, UIGestureRecognizerDelegate, UIPencilInteractionDelegate {
    let page: PDFPage
    let pageIndex: Int
    weak var pdfView: PDFView?
    weak var editor: AnnotationEditor?

    /// Edit PDF, when it is open: its own layer over the page, added beside
    /// the markup gestures and removed when the editor closes.
    weak var edit: EditModel?
    /// Redact and Prepare form, when one is open: each its own layer, as
    /// the editor's is.
    weak var redact: RedactModel?
    weak var form: FormModel?

    private var canvas: PKCanvasView?
    nonisolated(unsafe) private var pencilObserver: (any NSObjectProtocol)?
    private var editLayer: EditPageLayer?
    private var redactLayer: RedactPageLayer?
    private var formLayer: FormPageLayer?
    private let preview = CAShapeLayer()
    private lazy var pan = UIPanGestureRecognizer(target: self, action: #selector(panned(_:)))
    private lazy var tap = UITapGestureRecognizer(target: self, action: #selector(tapped(_:)))
    private var dragStart: CGPoint = .zero
    private var tool: AnnotationTool?

    init(page: PDFPage, pageIndex: Int, pdfView: PDFView, editor: AnnotationEditor?) {
        self.page = page
        self.pageIndex = pageIndex
        self.pdfView = pdfView
        self.editor = editor
        super.init(frame: .zero)
        backgroundColor = .clear
        isOpaque = false
        preview.fillColor = nil
        preview.lineWidth = 2
        preview.lineJoin = .round
        preview.lineCap = .round
        layer.addSublayer(preview)
        pan.maximumNumberOfTouches = 1
        pan.delegate = self
        tap.delegate = self
        addGestureRecognizer(pan)
        addGestureRecognizer(tap)
        accessibilityIdentifier = "page.overlay.\(pageIndex)"
        isAccessibilityElement = false
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    deinit {
        if let pencilObserver { NotificationCenter.default.removeObserver(pencilObserver) }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        canvas?.frame = bounds
        editLayer?.frame = bounds
        redactLayer?.frame = bounds
        formLayer?.frame = bounds
        preview.frame = bounds
    }

    // MARK: - What the overlay shows

    func update(night: Bool, tool: AnnotationTool?) {
        self.tool = tool
        let active = tool != nil
        isUserInteractionEnabled = active || edit != nil || redact != nil || form != nil
        pan.isEnabled = active && tool != .ink
        tap.isEnabled = active && tool != .ink
        if tool == .ink {
            showCanvas()
        } else {
            hideCanvas()
        }
        showEditLayer()
        showRedactLayer()
        showFormLayer()
    }

    /// Redact's layer, over the page while Redact is open.
    private func showRedactLayer() {
        guard let redact, let pdfView else {
            redactLayer?.removeFromSuperview()
            redactLayer = nil
            return
        }
        if let redactLayer {
            redactLayer.redact = redact
            redactLayer.frame = bounds
            redactLayer.redraw()
            return
        }
        let layer = RedactPageLayer(page: page, pageIndex: pageIndex, pdfView: pdfView, redact: redact)
        layer.frame = bounds
        addSubview(layer)
        redactLayer = layer
        layer.redraw()
    }

    /// Prepare form's layer, over the page while it is open.
    private func showFormLayer() {
        guard let form, let pdfView else {
            formLayer?.removeFromSuperview()
            formLayer = nil
            return
        }
        if let formLayer {
            formLayer.form = form
            formLayer.frame = bounds
            formLayer.redraw()
            return
        }
        let layer = FormPageLayer(page: page, pageIndex: pageIndex, pdfView: pdfView, form: form)
        layer.frame = bounds
        addSubview(layer)
        formLayer = layer
        layer.redraw()
    }

    /// Edit PDF's layer: over the page while the editor is open, gone the
    /// moment it closes, so nothing it drew is left on a page nobody is
    /// editing.
    private func showEditLayer() {
        guard let edit, let pdfView else {
            editLayer?.removeFromSuperview()
            editLayer = nil
            return
        }
        if let editLayer {
            editLayer.edit = edit
            editLayer.frame = bounds
            editLayer.redraw()
            return
        }
        let layer = EditPageLayer(page: page, pageIndex: pageIndex, pdfView: pdfView, edit: edit)
        layer.frame = bounds
        addSubview(layer)
        editLayer = layer
        layer.redraw()
    }

    private func showCanvas() {
        if canvas == nil {
            let canvas = PKCanvasView(frame: bounds)
            // The page is white in dark mode too, where PencilKit would draw
            // the black pen white on it.
            canvas.overrideUserInterfaceStyle = .light
            canvas.backgroundColor = .clear
            canvas.isOpaque = false
            canvas.drawingPolicy = PencilUse.shared.policy
            canvas.delegate = self
            canvas.isScrollEnabled = false
            canvas.accessibilityIdentifier = "page.canvas.\(pageIndex)"
            canvas.tool = editor?.inkTool ?? PKInkingTool(.pen, color: .black, width: 4)
            // The Pencil's double-tap: eraser and back, as the palette shows.
            canvas.addInteraction(UIPencilInteraction(delegate: self))
            let spotter = PencilSpotter(target: nil, action: nil)
            spotter.onPencil = { PencilUse.shared.pencilTouched() }
            canvas.addGestureRecognizer(spotter)
            pencilObserver = NotificationCenter.default.addObserver(forName: PencilUse.changed, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.canvas?.drawingPolicy = PencilUse.shared.policy }
            }
            addSubview(canvas)
            self.canvas = canvas
        }
        canvas?.drawingPolicy = PencilUse.shared.policy
        // The strokes not yet committed, or a clean canvas.
        canvas?.drawing = editor?.inkDrawings[pageIndex] ?? PKDrawing()
        canvas?.tool = editor?.inkTool ?? PKInkingTool(.pen, color: .black, width: 4)
        canvas?.isHidden = false
    }

    private func hideCanvas() {
        guard let canvas else { return }
        canvas.resignFirstResponder()
        canvas.isHidden = true
    }

    /// The palette changed the pen: the canvas takes it.
    func applyInk() {
        guard let canvas, let editor else { return }
        canvas.tool = editor.inkTool
    }

    func pencilInteractionDidTap(_ interaction: UIPencilInteraction) {
        guard UIPencilInteraction.preferredTapAction != .ignore else { return }
        editor?.togglePencilEraser()
        applyInk()
    }

    /// Keeps the editor's copy of the page's strokes, in user space, so
    /// they survive the page scrolling away and commit later.
    func canvasViewDrawingDidChange(_ canvasView: PKCanvasView) {
        guard let editor, let pdfView else { return }
        editor.inkDrawings[pageIndex] = canvasView.drawing
        // How long one point of the canvas is on the page, so a stroke keeps
        // the thickness it was drawn with at any zoom.
        let origin = pdfView.convert(canvasView.convert(CGPoint.zero, to: pdfView), to: page)
        let along = pdfView.convert(canvasView.convert(CGPoint(x: 100, y: 0), to: pdfView), to: page)
        let measured = hypot(along.x - origin.x, along.y - origin.y) / 100
        let scale = measured.isFinite && measured > 0 ? measured : 1
        editor.inkPaths[pageIndex] = canvasView.drawing.strokes.map { stroke in
            let path = UIBezierPath()
            let count = stroke.path.count
            let step = max(count / 400, 1)
            var points: [CGPoint] = []
            for i in stride(from: 0, to: count, by: step) {
                points.append(pdfView.convert(canvasView.convert(stroke.path[i].location, to: pdfView), to: page))
            }
            if count > 1, (count - 1) % step != 0, let last = stroke.path.last {
                points.append(pdfView.convert(canvasView.convert(last.location, to: pdfView), to: page))
            }
            if let first = points.first {
                path.move(to: first)
                for point in points.dropFirst() {
                    path.addLine(to: point)
                }
                if points.count == 1 {
                    path.addLine(to: CGPoint(x: first.x + 0.5, y: first.y))
                }
            }
            return InkPath(path: path, color: stroke.ink.color,
                           width: Self.width(of: stroke, step: step) * scale)
        }
    }

    /// A stroke's thickness in canvas points. A PDF ink has one width, so
    /// it is the stroke's average: the first point alone is where the
    /// Pencil had only just touched down, and far thinner than the line. A
    /// marker's tip is a chisel, so its longer side is its thickness.
    static func width(of stroke: PKStroke, step: Int) -> CGFloat {
        let marker = stroke.ink.inkType == .marker
        var total: CGFloat = 0
        var counted: CGFloat = 0
        for i in stride(from: 0, to: stroke.path.count, by: max(step, 1)) {
            let size = stroke.path[i].size
            total += marker ? max(size.width, size.height) : size.width
            counted += 1
        }
        guard counted > 0 else { return marker ? 12 : 3 }
        return min(max(total / counted, 0.5), 60)
    }

    // MARK: - Gestures

    private func userPoint(_ point: CGPoint) -> CGPoint {
        guard let pdfView else { return point }
        return pdfView.convert(convert(point, to: pdfView), to: page)
    }

    @objc private func panned(_ gesture: UIPanGestureRecognizer) {
        guard let tool, let editor else { return }
        let point = gesture.location(in: self)
        switch gesture.state {
        case .began:
            dragStart = point
            preview.strokeColor = editor.color.uiColor.cgColor
        case .changed:
            if tool.isTextMarkup {
                showSelection(from: dragStart, to: point)
            } else if tool.takesBox {
                showBox(from: dragStart, to: point, tool: tool)
            }
        case .ended:
            preview.path = nil
            if tool.isTextMarkup {
                let selection = textSelection(from: dragStart, to: point)
                pdfView?.clearSelection()
                if let selection {
                    editor.markup(selection, as: tool)
                }
            } else if tool == .arrow {
                editor.addArrow(from: userPoint(dragStart), to: userPoint(point), on: pageIndex)
            } else if tool.takesBox {
                let a = userPoint(dragStart)
                let b = userPoint(point)
                let rect = CGRect(x: min(a.x, b.x), y: min(a.y, b.y), width: abs(a.x - b.x), height: abs(a.y - b.y))
                if tool == .freeText {
                    editor.pending = PendingPlacement(tool: .freeText, pageIndex: pageIndex, rect: rect)
                } else {
                    editor.addShape(tool, in: rect, on: pageIndex)
                }
            }
        case .cancelled, .failed:
            preview.path = nil
            pdfView?.clearSelection()
        default:
            break
        }
    }

    @objc private func tapped(_ gesture: UITapGestureRecognizer) {
        guard let tool, let editor else { return }
        let point = userPoint(gesture.location(in: self))
        switch tool {
        case .note:
            editor.pending = PendingPlacement(tool: .note, pageIndex: pageIndex, rect: CGRect(origin: point, size: .zero))
        case .freeText:
            let rect = CGRect(x: point.x, y: point.y - editor.textSize * 1.6, width: 160, height: editor.textSize * 1.6)
            editor.pending = PendingPlacement(tool: .freeText, pageIndex: pageIndex, rect: rect)
        case .highlight, .underline, .strikeout:
            // A tap marks the word under it.
            if let word = page.selectionForWord(at: point), word.string?.isEmpty == false {
                editor.markup(word, as: tool)
            }
        default:
            break
        }
    }

    private func showSelection(from start: CGPoint, to end: CGPoint) {
        guard let selection = textSelection(from: start, to: end) else { return }
        pdfView?.setCurrentSelection(selection, animate: false)
    }

    /// The words a drag covers: from the first point to the last as a
    /// reading selection when both land on text, else whatever sits in the
    /// band the finger crossed (a swipe begun on blank paper, or across
    /// the gap between two lines).
    private func textSelection(from start: CGPoint, to end: CGPoint) -> PDFSelection? {
        let a = userPoint(start)
        let b = userPoint(end)
        if let selection = page.selection(from: a, to: b), selection.string?.isEmpty == false {
            return selection
        }
        let band = CGRect(x: min(a.x, b.x), y: min(a.y, b.y), width: abs(a.x - b.x), height: abs(a.y - b.y))
            .insetBy(dx: 0, dy: -8)
        if let selection = page.selection(for: band), selection.string?.isEmpty == false {
            return selection
        }
        return nil
    }

    private func showBox(from start: CGPoint, to end: CGPoint, tool: AnnotationTool) {
        let rect = CGRect(x: min(start.x, end.x), y: min(start.y, end.y), width: abs(end.x - start.x), height: abs(end.y - start.y))
        let path: UIBezierPath
        switch tool {
        case .ellipse:
            path = UIBezierPath(ovalIn: rect)
        case .arrow:
            path = UIBezierPath()
            path.move(to: start)
            path.addLine(to: end)
            let angle = atan2(end.y - start.y, end.x - start.x)
            let head: CGFloat = 12
            for turn in [CGFloat.pi * 0.8, -CGFloat.pi * 0.8] {
                path.move(to: end)
                path.addLine(to: CGPoint(x: end.x + head * cos(angle + turn), y: end.y + head * sin(angle + turn)))
            }
        default:
            path = UIBezierPath(rect: rect)
        }
        preview.path = path.cgPath
    }

    // A one-finger drag is the tool's; two fingers still scroll and pinch.
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        false
    }
}

/// A Pencil stroke in user space, waiting to be an ink annotation.
struct InkPath {
    let path: UIBezierPath
    let color: UIColor
    let width: CGFloat
}
