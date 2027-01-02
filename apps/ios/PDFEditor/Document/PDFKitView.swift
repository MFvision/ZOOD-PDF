import PDFKit
import PencilKit
import SwiftUI

/// The PDFView on screen, reachable from SwiftUI views that need its
/// geometry (placing a signature) or its navigation (Go to page).
@MainActor @Observable
final class PDFViewHost {
    weak var view: PDFView?

    func go(toPage index: Int) {
        guard let view, let document = view.document, let page = document.page(at: index) else { return }
        view.go(to: page)
    }

    func go(to selection: PDFSelection) {
        guard let view else { return }
        view.setCurrentSelection(selection, animate: true)
        view.go(to: selection)
    }

    /// The page under a point of the PDFView, and the point in its user space.
    func page(at point: CGPoint) -> (page: PDFPage, index: Int, point: CGPoint)? {
        guard let view, let page = view.page(for: point, nearest: true), let document = view.document else { return nil }
        return (page, document.index(for: page), view.convert(point, to: page))
    }

    /// A box of the PDFView, in a page's user space.
    func userRect(_ rect: CGRect, on page: PDFPage) -> CGRect {
        view?.convert(rect, to: page) ?? rect
    }
}

/// PDFKit's view of the pages: its own pinch, scroll and page physics,
/// continuous or one page at a time (swiped, no curl), pages ordered
/// right-to-left for an Arabic document, night mode, the search's hits
/// highlighted and scrolled to, and the markup tools laid over the pages.
struct PDFKitView: UIViewRepresentable {
    let document: PDFDocument
    let displaysRTL: Bool
    let layout: PageLayout
    let night: Bool
    let editor: AnnotationEditor?
    /// The tool in hand, passed on its own so a change of tool reaches the
    /// overlays (the view is only re-evaluated for what its body reads).
    let tool: AnnotationTool?
    /// The pen's kind, colour and width, so the canvases follow the palette.
    var inkSignature: String = ""
    /// Edit PDF, when the editor is open: the overlays get its layer.
    var edit: EditModel?
    /// What the editor is doing, passed on its own so a change of mode, of
    /// what is picked or of the lists reaches the layers over the pages.
    var editSignature: String = ""
    /// Redact and Prepare form, when one is open, each with what it draws
    /// passed on its own so a change reaches the layers over the pages.
    var redact: RedactModel?
    var redactSignature: String = ""
    var form: FormModel?
    var formSignature: String = ""
    let host: PDFViewHost?
    /// PDFKit draws these highlighted (the search's hits) and scrolls to
    /// `currentHighlight` when it changes.
    var highlights: [PDFSelection] = []
    var currentHighlight: PDFSelection?
    @Binding var currentPage: Int
    /// Read-aloud draws its highlight in this view and turns its pages.
    var reader: ReadAloudController? = nil
    /// Told what is filled in on the pages themselves.
    var typing: PageTyping? = nil
    /// What the core reads under boxes of a page, for Copy.
    var read: PageCopy.Reader?

    func makeUIView(context: Context) -> DocumentPDFView {
        let view = DocumentPDFView()
        view.autoScales = true
        view.displayDirection = .vertical
        view.displaysRTL = displaysRTL
        view.pageShadowsEnabled = true
        view.backgroundColor = .secondarySystemBackground
        // The provider before the document: PDFKit asks for a page's overlay
        // when it makes the page's view, and never again for that view, so
        // pages it made in between had no overlay — no markup and no editor
        // on them, as often as not on iPad.
        view.pageOverlayViewProvider = context.coordinator
        // Links ask before they open, and show where they really go.
        view.delegate = context.coordinator
        view.document = document
        view.onMarkup = { [weak editor] tool, selection in
            editor?.markup(selection, as: tool)
        }
        view.read = read
        view.accessibilityIdentifier = "document.pdfView"
        // One element to UIKit's accessibility too: PDFKit's own text
        // elements (visual order for Arabic) stay out of the tree; the
        // page's value is the core's text, on the SwiftUI element around it.
        view.isAccessibilityElement = true
        applyLayout(to: view)
        reader?.attach(view)
        NotificationCenter.default.addObserver(
            context.coordinator,
            selector: #selector(Coordinator.pageChanged(_:)),
            name: .PDFViewPageChanged,
            object: view
        )
        context.coordinator.watchTyping(in: view)
        #if DEBUG
        TouchLog.watch(view)
        #endif
        host?.view = view
        context.coordinator.layout = layout
        context.coordinator.night = night
        // The view starts on the binding's page (it goes there just below).
        context.coordinator.lastReported = currentPage
        // Opened at a page (a search hit from the Library): go there once
        // the view has laid out its pages.
        if currentPage > 0, let page = document.page(at: min(currentPage, max(document.pageCount - 1, 0))) {
            DispatchQueue.main.async { view.go(to: page) }
        }
        return view
    }

    func updateUIView(_ view: DocumentPDFView, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self
        host?.view = view
        view.locale = context.environment.locale
        reader?.attach(view)
        // Another document, or another way of laying out its pages, takes the
        // views of the old pages away, and with them the keyboard's focus.
        // SwiftUI then looks up, in the middle of its own update, who has the
        // focus: a question that leads back to this update. It went round in
        // it, and an iPad stopped answering for good after a signature was
        // placed (run 53116808964: 26 million rounds written down in its log
        // and the processor at 100%). A tool put away gives the focus up too,
        // and so does Edit PDF's field as it closes. So these are done once
        // the update is over, with all that follows from them, and with what
        // is newest then.
        guard movesNoFocus(in: view, by: coordinator) else {
            guard !coordinator.waits else { return }
            coordinator.waits = true
            DispatchQueue.main.async { [weak view] in
                coordinator.waits = false
                guard let view else { return }
                coordinator.parent.show(in: view, by: coordinator)
            }
            return
        }
        show(in: view, by: coordinator)
    }

    /// Whether `show` leaves the keyboard's focus where it is.
    private func movesNoFocus(in view: DocumentPDFView, by coordinator: Coordinator) -> Bool {
        view.document === document && coordinator.layout == layout && view.isInMarkupMode == marking
            && coordinator.tool == tool && coordinator.editor === editor
            && coordinator.edit === edit && coordinator.editSignature == editSignature
    }

    private var marking: Bool { tool != nil || edit != nil || redact != nil || form != nil }

    /// Brings the PDFView to what this value says.
    private func show(in view: DocumentPDFView, by coordinator: Coordinator) {
        // On iOS 26 PDFKit switches a page's view off for touches and answers
        // every one itself, so nothing laid over the page was ever pressed:
        // no highlight, no drawing, no field of Edit PDF (measured on 26.4.1,
        // 2026-12-31). In its markup mode it lets them through. Only while a
        // tool is in hand: with none, selecting, links and a form's boxes are
        // PDFKit's own.
        if view.isInMarkupMode != marking { view.isInMarkupMode = marking }
        if view.document !== document {
            // The bytes changed (an edit): show the same place in the new
            // document, and keep the direction the document asks for.
            //
            // When the change moved the page on purpose (Organize puts the
            // view on a page it moved), the binding no longer says what the
            // view last reported: go to that page. Otherwise the view stays
            // exactly where it was, by its own scroll position. Not by
            // PDFKit's `currentDestination`: on a tall iPad two pages are on
            // screen and PDFKit calls the one across the middle current, and
            // on iPhone, before the view had scrolled at all, it named page 2
            // 561 pt down while page 1 was on screen, so going there after a
            // reorder or a rotation showed the wrong page.
            let moved = coordinator.lastReported != currentPage
            let samePages = view.document?.pageCount == document.pageCount
            // The scroll view around the pages; there is none while the pages
            // are a page view controller (one page at a time).
            let scroller = view.documentView?.superview as? UIScrollView
            let offset = scroller?.contentOffset
            let scale = view.scaleFactor
            coordinator.overlays.removeAll()
            view.document = document
            view.displaysRTL = displaysRTL
            if !moved, samePages, let scroller, let offset {
                // Fitted pages keep fitting; a zoom chosen by hand is kept.
                if !view.autoScales { view.scaleFactor = scale }
                view.layoutDocumentView()
                let inset = scroller.adjustedContentInset
                let lowest = max(-inset.top, scroller.contentSize.height - scroller.bounds.height + inset.bottom)
                scroller.contentOffset = CGPoint(x: offset.x, y: min(max(offset.y, -inset.top), lowest))
            } else if let page = document.page(at: min(max(currentPage, 0), max(document.pageCount - 1, 0))) {
                view.go(to: page)
            }
            // The binding is where the view was, not a page asked for from
            // outside: PDFKit says which page is current once the new pages
            // settle. (Left as it was, the go-to-page check below took the
            // binding's page 2 for a request on a tall iPad, whose current
            // page after the swap was page 1, and moved the view after every
            // edit.)
            coordinator.lastReported = currentPage
        } else if view.displaysRTL != displaysRTL {
            view.displaysRTL = displaysRTL
        }
        if coordinator.layout != layout {
            coordinator.layout = layout
            let page = view.currentPage
            applyLayout(to: view)
            if let page { view.go(to: page) }
        }
        if coordinator.night != night || coordinator.tool != tool || coordinator.editor !== editor {
            coordinator.night = night
            coordinator.tool = tool
            coordinator.editor = editor
            for overlay in coordinator.overlays.values {
                // The editor can arrive after the first page was shown.
                overlay.editor = editor
                overlay.update(night: night, tool: tool)
            }
        }
        if coordinator.inkSignature != inkSignature {
            coordinator.inkSignature = inkSignature
            for overlay in coordinator.overlays.values {
                overlay.applyInk()
            }
        }
        if coordinator.editSignature != editSignature || coordinator.edit !== edit {
            coordinator.editSignature = editSignature
            coordinator.edit = edit
            for overlay in coordinator.overlays.values {
                overlay.edit = edit
                overlay.update(night: night, tool: tool)
            }
            // One element while the pages are only read — the core's text of
            // the page is its value — and a container while the editor is
            // open, so the field the text is typed in, which lives inside a
            // page's overlay, is reachable by VoiceOver and by a test.
            view.isAccessibilityElement = edit == nil && redact == nil && form == nil
            // The arrow keys are the editor's only while something is picked.
            if let edit, edit.hasSomethingPicked {
                view.onNudge = { dx, dy, far in
                    Task { await edit.nudge(dx: dx, dy: dy, far: far) }
                }
            } else if form == nil {
                view.onNudge = nil
            }
        }
        if coordinator.redactSignature != redactSignature || coordinator.redact !== redact
            || coordinator.formSignature != formSignature || coordinator.form !== form {
            coordinator.redactSignature = redactSignature
            coordinator.redact = redact
            coordinator.formSignature = formSignature
            coordinator.form = form
            for overlay in coordinator.overlays.values {
                overlay.redact = redact
                overlay.form = form
                overlay.update(night: night, tool: tool)
            }
            view.isAccessibilityElement = edit == nil && redact == nil && form == nil
            // The arrow keys move the picked draft of Prepare form.
            if let form, form.picked != nil {
                view.onNudge = { dx, dy, far in
                    Task { @MainActor in form.nudge(dx: dx, dy: dy, far: far) }
                }
            } else if edit == nil {
                view.onNudge = nil
            }
        }
        if view.highlightedSelections?.count != highlights.count || view.highlightedSelections?.first !== highlights.first {
            view.highlightedSelections = highlights.isEmpty ? nil : highlights
        }
        if let currentHighlight, coordinator.shownHighlight !== currentHighlight {
            coordinator.shownHighlight = currentHighlight
            view.setCurrentSelection(currentHighlight, animate: true)
            view.go(to: currentHighlight)
        } else if currentHighlight == nil, coordinator.shownHighlight != nil {
            coordinator.shownHighlight = nil
            view.clearSelection()
        }
        // Go to page, asked from outside (the thumbnails, the outline, a
        // number typed): the binding moved but the view did not.
        if let document = view.document, let page = view.currentPage, document.index(for: page) != currentPage,
           currentPage >= 0, currentPage < document.pageCount, coordinator.lastReported != currentPage,
           let target = document.page(at: currentPage) {
            view.go(to: target)
        }
    }

    private func applyLayout(to view: PDFView) {
        switch layout {
        case .continuous:
            view.usePageViewController(false)
            view.displaysAsBook = false
            view.displayMode = .singlePageContinuous
        case .single:
            view.displaysAsBook = false
            view.displayMode = .singlePage
            // Apple's own page swipe, no curl.
            view.usePageViewController(true, withViewOptions: [UIPageViewController.OptionsKey.interPageSpacing: 12])
        case .book:
            // Facing pages, scrolled; the reading direction (displaysRTL)
            // puts an Arabic book's first page on the right.
            view.usePageViewController(false)
            view.displayMode = .twoUpContinuous
            view.displaysAsBook = true
        }
    }

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    @MainActor
    final class Coordinator: NSObject, @preconcurrency PDFPageOverlayViewProvider, @preconcurrency PDFViewDelegate, UIGestureRecognizerDelegate {
        func pdfViewWillClick(onLink sender: PDFView, with url: URL) {
            LinkGuard.ask(url, from: sender)
        }

        var parent: PDFKitView
        /// Whether another document or layout is about to be shown.
        var waits = false
        var layout: PageLayout = .continuous
        var night = false
        var tool: AnnotationTool?
        weak var editor: AnnotationEditor?
        var shownHighlight: PDFSelection?
        var lastReported = -1
        var overlays: [PDFPage: PageOverlayView] = [:]
        var inkSignature = ""
        weak var edit: EditModel?
        var editSignature = ""
        weak var redact: RedactModel?
        var redactSignature = ""
        weak var form: FormModel?
        var formSignature = ""

        init(parent: PDFKitView) {
            self.parent = parent
        }

        // MARK: Filling in on the page

        private weak var typedView: PDFView?

        /// PDFKit says nothing of a box typed in or a square ticked: the
        /// boxes are UIKit's own fields inside its pages, so those are
        /// listened to, and a tap for the rest.
        func watchTyping(in view: PDFView) {
            typedView = view
            let center = NotificationCenter.default
            for name in [UITextField.textDidBeginEditingNotification, UITextView.textDidBeginEditingNotification] {
                center.addObserver(self, selector: #selector(boxOpened(_:)), name: name, object: nil)
            }
            for name in [UITextField.textDidChangeNotification, UITextView.textDidChangeNotification] {
                center.addObserver(self, selector: #selector(boxTyped(_:)), name: name, object: nil)
            }
            for name in [UITextField.textDidEndEditingNotification, UITextView.textDidEndEditingNotification] {
                center.addObserver(self, selector: #selector(boxLeft(_:)), name: name, object: nil)
            }
            let tap = UITapGestureRecognizer(target: self, action: #selector(pageTapped(_:)))
            tap.cancelsTouchesInView = false
            tap.delegate = self
            view.addGestureRecognizer(tap)
        }

        /// Only PDFKit's boxes: Edit PDF's own field lives in a page's overlay.
        @objc private func boxOpened(_ notification: Notification) {
            guard let field = notification.object as? UIView, let typedView, field.isDescendant(of: typedView) else { return }
            var parent = field.superview
            while let view = parent, view !== typedView {
                if view is PageOverlayView { return }
                parent = view.superview
            }
            self.parent.typing?.began(in: field)
        }

        @objc private func boxTyped(_ notification: Notification) {
            guard let field = notification.object as? UIView else { return }
            parent.typing?.typed(in: field)
        }

        @objc private func boxLeft(_ notification: Notification) {
            guard let field = notification.object as? UIView else { return }
            parent.typing?.ended(in: field)
        }

        @objc private func pageTapped(_ tap: UITapGestureRecognizer) {
            guard parent.edit == nil, parent.redact == nil, parent.form == nil, tool == nil,
                  let typedView, let page = typedView.page(for: tap.location(in: typedView), nearest: false) else { return }
            let point = typedView.convert(tap.location(in: typedView), to: page)
            guard let widget = page.annotations.first(where: { $0.type == "Widget" && $0.bounds.contains(point) }),
                  widget.widgetFieldType != .text else { return }
            parent.typing?.tapped(widget)
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                               shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            true
        }

        @objc func pageChanged(_ notification: Notification) {
            guard let view = notification.object as? PDFView,
                  let page = view.currentPage,
                  let document = view.document else { return }
            let index = document.index(for: page)
            lastReported = index
            if parent.currentPage != index {
                parent.currentPage = index
            }
        }

        func pdfView(_ view: PDFView, overlayViewFor page: PDFPage) -> UIView? {
            if let overlay = overlays[page] {
                overlay.edit = parent.edit ?? edit
                overlay.redact = parent.redact ?? redact
                overlay.form = parent.form ?? form
                overlay.update(night: night, tool: tool)
                return overlay
            }
            guard let document = view.document else { return nil }
            let overlay = PageOverlayView(page: page, pageIndex: document.index(for: page), pdfView: view,
                                          editor: parent.editor ?? editor)
            overlay.edit = parent.edit ?? edit
            overlay.redact = parent.redact ?? redact
            overlay.form = parent.form ?? form
            overlay.update(night: night, tool: tool)
            overlays[page] = overlay
            return overlay
        }

        func pdfView(_ pdfView: PDFView, willEndDisplayingOverlayView overlayView: UIView, for page: PDFPage) {
            // Kept in `overlays`: the drawing stays with the page while it
            // is scrolled away.
        }
    }
}

/// A view held weakly, in a list.
private struct WeakView {
    weak var view: UIView?
}

/// PDFView with the markup actions in the selection's edit menu: select
/// words, then Highlight, Underline or Strike through, as in Books.
final class DocumentPDFView: PDFView {
    var onMarkup: ((AnnotationTool, PDFSelection) -> Void)?
    /// What the core reads under boxes of a page, for Copy.
    var read: PageCopy.Reader?
    /// The last Copy, until the clipboard has the text as it is read.
    private(set) var copying: Task<Void, Never>?
    /// The interface's language (chosen in Settings, not always the system's).
    var locale: Locale = .current
    /// Edit PDF's arrow keys, with a keyboard: a point at a time over the
    /// picked picture or link, ten with Shift. Nil when nothing is picked,
    /// so the keys stay the view's own.
    var onNudge: ((CGFloat, CGFloat, Bool) -> Void)?
    /// Edit PDF's field, while one is open. It lives inside a page's
    /// overlay, and PDFKit's page lists its own text to accessibility
    /// instead of its subviews, so the field is listed here, first — or
    /// VoiceOver (and the keyboard's focus, for a test) would never find it.
    weak var editField: UIView? {
        didSet { UIAccessibility.post(notification: .layoutChanged, argument: editField) }
    }
    /// Redact's and Prepare form's layers over the pages, listed for the
    /// same reason as the field: each is an element of its own, a page a
    /// finger (or VoiceOver's direct touch) marks or lays fields on.
    var toolLayers: [UIView] {
        toolLayerRefs.compactMap(\.view).filter { $0.window != nil }
            .sorted { $0.accessibilityIdentifier ?? "" < $1.accessibilityIdentifier ?? "" }
    }

    // MARK: The same place when the view changes its width

    /// What was in the middle of the view before it got another width.
    private struct Place {
        weak var page: PDFPage?
        let point: CGPoint
        let atTop: Bool
    }

    private var place: Place?
    /// Lets go of the place once the view has settled.
    private var letGo: Task<Void, Never>?
    /// PDFKit's own work on a new size, which may turn to a page by itself.
    private var fitting = false

    private var scroller: UIScrollView? { documentView?.superview as? UIScrollView }

    override var frame: CGRect {
        willSet { remember(before: newValue.width); fitting = true }
        didSet { fitting = false }
    }

    override var bounds: CGRect {
        willSet { remember(before: newValue.width); fitting = true }
        didSet { fitting = false }
    }

    /// PDFKit fits the pages to the new width and leaves the pages where they
    /// were in points, so the page being worked on slid away: in Edit PDF an
    /// iPad turned on its side went from page 3 to page 2, and its list of
    /// paragraphs with it (2026-12-31). A new height alone (the keyboard)
    /// changes no scale, and stays PDFKit's.
    ///
    /// A turn is several new widths, as the lists beside the page come and go,
    /// and PDFKit sets its scale again after some of them. The place of before
    /// the first one is held until a second after the last: taken anew for each,
    /// it slid with the page (upright again in Edit PDF, 2027-01-01).
    private func remember(before width: CGFloat) {
        guard bounds.width > 0, width > 0, abs(bounds.width - width) > 0.5,
              !isUsingPageViewController, let scroller else { return }
        if place == nil {
            let middle = CGPoint(x: bounds.midX, y: bounds.midY)
            guard let page = page(for: middle, nearest: true) else { return }
            place = Place(page: page, point: convert(middle, to: page),
                          atTop: scroller.contentOffset.y <= -scroller.adjustedContentInset.top + 1)
            NotificationCenter.default.addObserver(self, selector: #selector(scaled), name: .PDFViewScaleChanged, object: self)
        }
        DispatchQueue.main.async { [weak self] in
            guard let self, place != nil else { return }
            layoutIfNeeded()
            putBack()
        }
        letGo?.cancel()
        letGo = Task { [weak self] in
            try? await Task.sleep(for: .seconds(1))
            guard !Task.isCancelled, let self else { return }
            putBack()
            forgetPlace()
        }
    }

    private func forgetPlace() {
        guard place != nil else { return }
        place = nil
        letGo?.cancel()
        letGo = nil
        NotificationCenter.default.removeObserver(self, name: .PDFViewScaleChanged, object: self)
    }

    @objc private func scaled() {
        putBack()
    }

    override func layoutSubviews() {
        fitting = true
        super.layoutSubviews()
        fitting = false
        putBack()
    }

    private func putBack() {
        guard let place, let page = place.page, page.document === document, let scroller else { return }
        let top = -scroller.adjustedContentInset.top
        let lowest = max(top, scroller.contentSize.height - scroller.bounds.height + scroller.adjustedContentInset.bottom)
        let away = convert(place.point, from: page).y - bounds.midY
        let y = place.atTop ? top : min(max(scroller.contentOffset.y + away, top), lowest)
        if abs(y - scroller.contentOffset.y) > 0.5 { scroller.contentOffset.y = y }
    }

    // A finger on the page, or a page asked for, is where the person wants to
    // be now.

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        if event?.type == .touches { forgetPlace() }
        return super.hitTest(point, with: event)
    }

    override func go(to page: PDFPage) {
        if !fitting { forgetPlace() }
        super.go(to: page)
    }

    override func go(to destination: PDFDestination) {
        if !fitting { forgetPlace() }
        super.go(to: destination)
    }

    override func go(to selection: PDFSelection) {
        if !fitting { forgetPlace() }
        super.go(to: selection)
    }

    override func go(to rect: CGRect, on page: PDFPage) {
        if !fitting { forgetPlace() }
        super.go(to: rect, on: page)
    }

    private var toolLayerRefs: [WeakView] = []

    func register(toolLayer: UIView) {
        toolLayerRefs.removeAll { $0.view == nil || $0.view === toolLayer }
        toolLayerRefs.append(WeakView(view: toolLayer))
        UIAccessibility.post(notification: .layoutChanged, argument: nil)
    }

    override var accessibilityElements: [Any]? {
        get {
            let tools = toolLayers
            guard editField != nil || !tools.isEmpty else { return super.accessibilityElements }
            return [editField].compactMap { $0 } + tools + (super.accessibilityElements ?? subviews)
        }
        set { super.accessibilityElements = newValue }
    }

    override var keyCommands: [UIKeyCommand]? {
        guard onNudge != nil else { return super.keyCommands }
        let keys = [UIKeyCommand.inputLeftArrow, UIKeyCommand.inputRightArrow,
                    UIKeyCommand.inputUpArrow, UIKeyCommand.inputDownArrow]
        // Which way each key moves is read back in `nudged`, from the
        // command's own input and modifiers.
        let commands = keys.flatMap { key in
            [UIKeyModifierFlags(), .shift].map { modifiers -> UIKeyCommand in
                let command = UIKeyCommand(title: "", action: #selector(nudged(_:)), input: key,
                                           modifierFlags: modifiers)
                command.wantsPriorityOverSystemBehavior = true
                return command
            }
        }
        return commands + (super.keyCommands ?? [])
    }

    @objc private func nudged(_ command: UIKeyCommand) {
        guard let onNudge, let input = command.input else { return }
        let far = command.modifierFlags.contains(.shift)
        switch input {
        case UIKeyCommand.inputLeftArrow: onNudge(-1, 0, far)
        case UIKeyCommand.inputRightArrow: onNudge(1, 0, far)
        case UIKeyCommand.inputUpArrow: onNudge(0, -1, far)
        case UIKeyCommand.inputDownArrow: onNudge(0, 1, far)
        default: break
        }
    }

    /// The selection goes to the clipboard at once as PDFKit has it, and a
    /// moment later as it is read, unless something else was copied since.
    override func copy(_ sender: Any?) {
        guard let read, document?.allowsCopying == true,
              let selection = currentSelection?.copy() as? PDFSelection,
              let theirs = selection.string, !theirs.isEmpty else {
            super.copy(sender)
            return
        }
        let board = UIPasteboard.general
        let arabic = PageCopy.hasArabic(theirs)
        if arabic { board.string = theirs } else { super.copy(sender) }
        // PDFKit may still be about to write what it copies itself.
        let latest = board.changeCount + (arabic ? 0 : 1)
        copying = Task {
            guard let text = await PageCopy.text(of: selection, read: read), board.changeCount <= latest else { return }
            board.string = text
        }
    }

    override func buildMenu(with builder: any UIMenuBuilder) {
        super.buildMenu(with: builder)
        guard let selection = currentSelection, selection.string?.isEmpty == false else { return }
        let actions = [AnnotationTool.highlight, .underline, .strikeout].map { tool in
            UIAction(title: String(localized: String.LocalizationValue(tool.rawValueTitle), locale: locale), image: UIImage(systemName: tool.symbol)) { [weak self] _ in
                guard let self, let selection = self.currentSelection else { return }
                self.onMarkup?(tool, selection)
                self.clearSelection()
            }
        }
        let menu = UIMenu(title: "", identifier: UIMenu.Identifier("app.warraq.markup"), options: .displayInline, children: actions)
        builder.insertSibling(menu, afterMenu: .standardEdit)
    }
}

private extension AnnotationTool {
    /// The title's key, for the UIKit menu (SwiftUI's `LocalizedStringKey`
    /// is not reachable from UIKit).
    var rawValueTitle: String {
        switch self {
        case .highlight: "Highlight"
        case .underline: "Underline"
        case .strikeout: "Strike through"
        case .ink: "Draw"
        case .note: "Note"
        case .rectangle: "Rectangle"
        case .ellipse: "Ellipse"
        case .arrow: "Arrow"
        case .freeText: "Text"
        }
    }
}
