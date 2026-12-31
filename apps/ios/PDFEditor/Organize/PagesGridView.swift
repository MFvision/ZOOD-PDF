import PDFKit
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// The pages as a grid: tap to select, drag a page (it lifts) and drop it
/// where it goes; rotate, delete, insert, extract, split, merge and crop
/// from the bar — each an incremental update through the core, undoable.
struct PagesGridView: View {
    @Bindable var pages: PagesModel
    let cache: PageThumbnailCache
    @Environment(\.dismiss) private var dismiss
    @Environment(\.undoManager) private var undoManager
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.locale) private var locale
    @State private var dropTarget: Int?
    @State private var showingImporter = false
    @State private var importPassword = ""
    @State private var showingMerge = false
    @State private var photos: [PhotosPickerItem] = []
    @State private var showingPhotos = false
    @State private var showingCrop = false
    @State private var showingSplit = false
    @State private var splitEvery = 1
    @State private var confirmDelete = false
    /// A page whose place an imported file takes (Replace Page), or where
    /// an imported file goes (Insert from File); nil for the bar's insert.
    @State private var importTarget: (page: Int, replace: Bool)?

    private var model: DocumentModel { pages.model }
    private let columns = [GridItem(.adaptive(minimum: 110, maximum: 150), spacing: Space.x5, alignment: .top)]

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVGrid(columns: columns, spacing: Space.x6) {
                    ForEach(0..<max(pages.pageCount, 0), id: \.self) { page in
                        cell(page)
                    }
                }
                .padding(Space.x5)
                .animation(Motion.travel(reduceMotion: reduceMotion), value: pages.pageCount)
            }
            .background(Surface.grouped)
            .safeAreaInset(edge: .top) { insertedNotice }
            .navigationTitle("Pages")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    ToolbarStatus(title: Text("Pages"), subtitle: status)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                        .accessibilityIdentifier("pages.done")
                }
                ToolbarItemGroup(placement: .bottomBar) {
                    bottomBar
                }
            }
            .overlay {
                if pages.working {
                    ProgressView()
                        .padding(Space.x6)
                        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
                }
            }
            .fileImporter(isPresented: $showingImporter, allowedContentTypes: [.pdf], allowsMultipleSelection: showingMerge) { result in
                handleImport(result)
            }
            .photosPicker(isPresented: $showingPhotos, selection: $photos, maxSelectionCount: 50, matching: .images)
            .onChange(of: photos) { _, items in
                guard !items.isEmpty else { return }
                let place = insertionPoint
                Task {
                    var pictures: [Data] = []
                    var unreadable = 0
                    for item in items {
                        if let data = try? await item.loadTransferable(type: Data.self) {
                            pictures.append(data)
                        } else {
                            unreadable += 1
                        }
                    }
                    photos = []
                    pages.insert(pictures: pictures, unreadable: unreadable, at: place)
                }
            }
            .sheet(isPresented: $showingCrop) {
                CropSheet(pages: pages, cache: cache, page: pages.selected.first ?? model.currentPage)
            }
            .alert("Split into files", isPresented: $showingSplit) {
                TextField("Pages per file", value: $splitEvery, format: .number)
                    .keyboardType(.numberPad)
                Button("Split") { pages.split(every: splitEvery) }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Every file takes this many pages, in order.")
            }
            // Only an answer takes the question away: `question` is the model's.
            .alert("That file needs its password", isPresented: Binding(get: { pages.question != nil }, set: { _ in }), presenting: pages.question) { _ in
                SecureField("Password", text: $importPassword)
                Button("Insert") {
                    pages.answer(importPassword)
                    importPassword = ""
                }
                Button("Leave it out", role: .cancel) {
                    pages.answer(nil)
                    importPassword = ""
                }
            } message: { question in
                question.wrong
                    ? Text(verbatim: question.name + "\n") + Text("That password is not right. Try again.")
                    : Text(verbatim: question.name)
            }
            .confirmationDialog("Delete the selected pages?", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("Delete \(pages.selection.count) pages", role: .destructive) {
                    pages.delete(pages.selected)
                }
            }
            .alert("Could not change the pages", isPresented: Binding(get: { pages.error != nil }, set: { if !$0 { pages.error = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(pages.error ?? "")
            }
            .alert("Not everything was added", isPresented: Binding(get: { pages.note != nil }, set: { if !$0 { pages.note = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(pages.note ?? "")
            }
            .sheet(isPresented: Binding(get: { !pages.produced.isEmpty }, set: { if !$0 { pages.produced = [] } })) {
                ProducedFilesSheet(files: pages.produced, bareFrom: pages.producedOpenBare ? model.name : nil)
            }
        }
        .onAppear {
            pages.undoManager = undoManager
            pages.locale = locale
            pages.noticeOtherChanges()
        }
        .onChange(of: model.revision) { pages.noticeOtherChanges() }
        .onDisappear { pages.answer(nil) }
        .sensoryFeedback(.success, trigger: model.revision)
        .accessibilityIdentifier("pages.grid")
    }

    /// Over the pages and not in an alert: an alert may be up already, naming
    /// a file that could not be read. It stays until it is closed.
    @ViewBuilder
    private var insertedNotice: some View {
        if !pages.insertedFrom.isEmpty {
            HStack(alignment: .top, spacing: Space.x3) {
                Image(systemName: "lock.open")
                    .accessibilityHidden(true)
                Text(Protect.opensBare(insertedFrom: pages.insertedFrom, into: model.name, locale: locale))
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("pages.opensWithout")
                Button("Close", systemImage: "xmark") { pages.insertedFrom = [] }
                    .labelStyle(.iconOnly)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
                    .accessibilityIdentifier("pages.opensWithout.close")
            }
            .font(TextStyle.caption)
            .foregroundStyle(Surface.label)
            .padding(Space.x4)
            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
            .padding(.horizontal, Space.x5)
        }
    }

    private var status: Text? {
        pages.selection.isEmpty
            ? Text("\(pages.pageCount) pages")
            : Text("\(pages.selection.count) of \(pages.pageCount) selected")
    }

    /// Where a new page goes: after the last selected page, else after
    /// the current one.
    private var insertionPoint: Int {
        (pages.selected.last ?? model.currentPage) + 1
    }

    // MARK: - Cells

    private func cell(_ page: Int) -> some View {
        let selected = pages.selection.contains(page)
        return Button {
            withAnimation(Motion.quick) {
                if selected { pages.selection.remove(page) } else { pages.selection.insert(page) }
            }
        } label: {
            PageThumbnail(model: model, cache: cache, page: page, width: 110, selected: selected, current: page == model.currentPage)
                .overlay(alignment: .topTrailing) {
                    if selected {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.title3)
                            .foregroundStyle(.white, Color.accentColor)
                            .padding(Space.x2)
                            .transition(.scale.combined(with: .opacity))
                    }
                }
                .overlay(alignment: .leading) {
                    if dropTarget == page {
                        RoundedRectangle(cornerRadius: 2)
                            .fill(Color.accentColor)
                            .frame(width: 4)
                            .offset(x: -Space.x4)
                    }
                }
        }
        .buttonStyle(.pressable)
        .draggable(PageDragItem(page: page)) {
            PageThumbnail(model: model, cache: cache, page: page, width: 90)
        }
        .dropDestination(for: PageDragItem.self) { moved, _ in
            dropTarget = nil
            let indices = moved.map(\.page)
            let group = pages.selection.contains(indices.first ?? -1) ? pages.selected : indices
            // Dragged forward, the page lands after the one it is dropped on;
            // dragged back, before it.
            let forward = (group.min() ?? page) < page
            pages.move(group, before: forward ? page + 1 : page)
            return true
        } isTargeted: { over in
            dropTarget = over ? page : (dropTarget == page ? nil : dropTarget)
        }
        // The page's menu (the design target's): a long press held shows
        // it; a press that moves lifts the page for a drag instead.
        .contextMenu {
            Button("Add Page", systemImage: "doc.badge.plus") { pages.insertBlank(after: page) }
            Button("Delete Page", systemImage: "trash", role: .destructive) { pages.delete([page]) }
            Button("Extract Pages", systemImage: "square.and.arrow.up") { pages.extract(pages.selection.contains(page) ? pages.selected : [page]) }
            Button("Rotate Left", systemImage: "rotate.left") { pages.rotate([page], quarterTurns: -1) }
            Button("Rotate Right", systemImage: "rotate.right") { pages.rotate([page], quarterTurns: 1) }
            Button("Replace Page", systemImage: "arrow.triangle.2.circlepath.doc.on.clipboard") {
                importTarget = (page, true)
                showingMerge = false
                showingImporter = true
            }
            Button("Crop", systemImage: "crop") {
                pages.selection = [page]
                showingCrop = true
            }
            Button("Split PDF", systemImage: "square.split.2x1") { showingSplit = true }
            Button("Insert from File", systemImage: "doc.on.doc") {
                importTarget = (page, false)
                showingMerge = false
                showingImporter = true
            }
        }
        .accessibilityLabel(Text("Page \(page + 1)"))
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("pages.cell.\(page)")
    }

    // MARK: - The bar

    @ViewBuilder
    private var bottomBar: some View {
        let chosen = pages.selection.isEmpty ? [model.currentPage] : pages.selected
        Button("Rotate", systemImage: "rotate.right") { pages.rotate(chosen, quarterTurns: 1) }
            .accessibilityIdentifier("pages.rotate")
        Spacer()
        Menu {
            Button("Blank page", systemImage: "doc") { pages.insertBlank(after: insertionPoint - 1) }
                .accessibilityIdentifier("pages.insertBlank")
            Button("Pages from a PDF…", systemImage: "doc.on.doc") {
                importTarget = nil
                showingMerge = false
                #if DEBUG
                // A UI test names the file: the system's own picker is not its to use.
                if let path = UserDefaults.standard.string(forKey: "warraqInsert"), !path.isEmpty {
                    handleImport(.success([URL(filePath: path)]))
                    return
                }
                #endif
                showingImporter = true
            }
            .accessibilityIdentifier("pages.insertFile")
            Button("Pictures…", systemImage: "photo") {
                showingPhotos = true
            }
            .accessibilityIdentifier("pages.insertPictures")
            Button("Merge documents…", systemImage: "rectangle.stack.badge.plus") {
                importTarget = nil
                showingMerge = true
                showingImporter = true
            }
            .accessibilityIdentifier("pages.merge")
        } label: {
            Label("Insert", systemImage: "plus")
        }
        .accessibilityIdentifier("pages.insert")
        Spacer()
        Menu {
            Button("Rotate left", systemImage: "rotate.left") { pages.rotate(chosen, quarterTurns: -1) }
                .accessibilityIdentifier("pages.rotateLeft")
            Button("Extract selected pages", systemImage: "square.and.arrow.up") { pages.extract(chosen) }
                .accessibilityIdentifier("pages.extract")
            Button("Split into files…", systemImage: "square.split.2x1") { showingSplit = true }
                .accessibilityIdentifier("pages.split")
            Button("Crop…", systemImage: "crop") { showingCrop = true }
                .accessibilityIdentifier("pages.crop")
        } label: {
            Label("More", systemImage: "ellipsis.circle")
        }
        .accessibilityIdentifier("pages.more")
        Spacer()
        Button("Delete", systemImage: "trash", role: .destructive) {
            if pages.selection.count > 1 { confirmDelete = true } else { pages.delete(chosen) }
        }
        .disabled(pages.pageCount <= 1)
        .accessibilityIdentifier("pages.delete")
    }

    private func handleImport(_ result: Result<[URL], any Error>) {
        defer { importTarget = nil }
        guard case let .success(urls) = result else { return }
        let files = urls.map { url in
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            return PagesModel.Incoming(name: url.lastPathComponent, bytes: try? Data(contentsOf: url))
        }
        if let target = importTarget {
            pages.bring(files, to: target.replace ? .inPlaceOf(target.page) : .at(target.page + 1))
        } else {
            pages.bring(files, to: showingMerge ? .end : .at(insertionPoint))
        }
    }
}

/// A page being dragged to a new place in the grid.
struct PageDragItem: Codable, Transferable {
    let page: Int

    static var transferRepresentation: some TransferRepresentation {
        CodableRepresentation(contentType: .warraqPage)
    }
}

extension UTType {
    /// A page dragged inside the app (declared in the Info.plist).
    static let warraqPage = UTType(exportedAs: "app.warraq.page")
    /// A document dragged out of the Library to open in a window of its own.
    static let warraqDocumentReference = UTType(exportedAs: "app.warraq.document-reference")
}

/// Files an operation produced — extracted or split pages — to share or
/// keep in the Library.
struct ProducedFilesSheet: View {
    let files: [URL]
    /// The document they were taken from, when it asks for a password.
    var bareFrom: String?
    @Environment(\.dismiss) private var dismiss
    @State private var saved = false
    /// Files that could not be kept.
    @State private var failed = 0

    var body: some View {
        AppSheet(title: "Files ready") {
            List {
                Section {
                    ForEach(files, id: \.self) { url in
                        ShareLink(item: url) {
                            Label(url.deletingPathExtension().lastPathComponent, systemImage: "doc.richtext")
                        }
                    }
                } footer: {
                    VStack(alignment: .leading, spacing: Space.x2) {
                        if let bareFrom {
                            Text(Protect.opensBare(takenFrom: bareFrom))
                                .accessibilityIdentifier("produced.opensWithout")
                        }
                        Text("Share a file, or keep them all in My documents.")
                    }
                }
                Section {
                    Button(saved ? "Kept in My documents" : "Keep in My documents", systemImage: saved ? "checkmark" : "folder.badge.plus") {
                        let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
                        let library = LibraryModel()
                        failed = 0
                        for url in files {
                            let destination = library.freeName(for: url.lastPathComponent, in: documents)
                            do { try FileManager.default.copyItem(at: url, to: destination) } catch { failed += 1 }
                        }
                        saved = failed == 0
                    }
                    .disabled(saved)
                    .accessibilityIdentifier("produced.keep")
                } footer: {
                    if failed > 0 { Text("Not kept: \(failed). The device may be full.") }
                }
            }
            .accessibilityIdentifier("produced.list")
        }
    }
}
