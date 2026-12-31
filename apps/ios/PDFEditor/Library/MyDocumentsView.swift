import SwiftUI
import UIKit

/// My documents, or one of its folders: folder cards first, then the PDFs as
/// first pages (or as a list), in the order the person chose. Every file has
/// its whole menu — Share, Rename, Duplicate, Move, Send to computer, Delete —
/// and Select acts on several at once. A delete goes to Recently deleted for
/// 30 days, with Undo for a moment on the banner.
struct MyDocumentsView: View {
    let library: LibraryModel
    let place: LibraryPlace

    @AppStorage("library.sort") private var sort: LibrarySort = .date
    @AppStorage("library.layout") private var layout: LibraryLayout = .grid
    @Environment(\.openWindow) private var openWindow
    @Environment(\.supportsMultipleWindows) private var supportsMultipleWindows

    @State private var selecting = false
    @State private var selection: Set<URL> = []
    @State private var naming = false
    @State private var newName = ""
    @State private var renaming: URL?
    @State private var moving: [URL] = []
    @State private var pendingDelete: [URL] = []
    @State private var tagging: IndexedDocument?

    private var isTop: Bool { place.url.standardizedFileURL.path == library.documentsFolder.standardizedFileURL.path }

    private var columns: [GridItem] {
        [GridItem(.adaptive(minimum: 140, maximum: 200), spacing: Space.x5, alignment: .top)]
    }

    var body: some View {
        let contents = library.contents(of: place.url)
        let folders = LibraryFiles.sorted(contents.folders, by: sort)
        let files = LibraryFiles.sorted(contents.files, by: sort)
        let trashed = isTop ? library.trashedItems : []
        ScrollView {
            if isTop { IndexStatusView(library: library) }
            VStack(alignment: .leading, spacing: Space.x6) {
                if !folders.isEmpty {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 150, maximum: 220), spacing: Space.x4)], spacing: Space.x4) {
                        ForEach(folders) { folder in
                            folderCard(folder)
                        }
                    }
                }
                if layout == .grid {
                    LazyVGrid(columns: columns, alignment: .leading, spacing: Space.x6) {
                        ForEach(files) { file in
                            gridCell(file)
                        }
                    }
                } else {
                    LazyVStack(spacing: 0) {
                        ForEach(files) { file in
                            listRow(file)
                            Divider().padding(.leading, 64)
                        }
                    }
                    .themedCard()
                }
                if !trashed.isEmpty && !selecting {
                    NavigationLink(value: LibraryBin()) {
                        HStack {
                            Label("Recently deleted", systemImage: "trash")
                            Spacer()
                            Text(trashed.count, format: .number).foregroundStyle(Surface.secondaryLabel).tabularNumbers()
                            Image(systemName: "chevron.forward").font(TextStyle.caption).foregroundStyle(Surface.tertiaryLabel)
                        }
                        .foregroundStyle(Surface.label)
                        .padding(.horizontal, Space.x5)
                        .padding(.vertical, Space.x4)
                        .contentShape(Rectangle())
                        .themedCard()
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("documents.bin")
                }
            }
            .padding(.horizontal, Space.x5)
            .padding(.vertical, Space.x4)
            .padding(.bottom, selecting ? 80 : 0)
        }
        // On the list itself: given to the whole screen it would also be the
        // name of every button in the bar under it.
        .accessibilityIdentifier("library.grid")
        .refreshable {
            library.refresh()
            library.indexNow()
        }
        .themedGround(systemColour: Surface.window)
        .overlay {
            if folders.isEmpty && files.isEmpty {
                if isTop {
                    EmptyState(symbol: "folder", title: "No documents yet", message: "PDFs saved here from the share sheet, and scans, appear in this list.")
                } else {
                    EmptyState(symbol: "folder", title: "This folder is empty", message: "Move documents here from their menu, or with Select.")
                }
            }
        }
        .toolbar { toolbar(files: files, folders: folders) }
        .toolbar(selecting ? .hidden : .automatic, for: .tabBar)
        .safeAreaInset(edge: .bottom) {
            if selecting { selectionBar(files: files) }
        }
        .alert("New folder", isPresented: $naming) {
            TextField("Name", text: $newName)
            Button("Make") {
                library.createFolder(named: newName, in: place.url)
            }
            .accessibilityIdentifier("documents.newFolder.make")
            Button("Cancel", role: .cancel) {}
        }
        .alert("Rename", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Name", text: $newName)
            Button("Rename") {
                if let url = renaming { library.rename(url, to: newName) }
                renaming = nil
            }
            .accessibilityIdentifier("documents.rename.done")
            Button("Cancel", role: .cancel) { renaming = nil }
        }
        .alert("Couldn’t do that", isPresented: Binding(get: { library.fileProblem != nil }, set: { if !$0 { library.fileProblem = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(library.fileProblem ?? "")
        }
        .confirmationDialog(pendingDelete.count == 1 ? Text("Delete this?") : Text("Delete \(pendingDelete.count) items?"),
                            isPresented: Binding(get: { !pendingDelete.isEmpty }, set: { if !$0 { pendingDelete = [] } }),
                            titleVisibility: .visible) {
            Button("Delete", role: .destructive) {
                library.trash(pendingDelete)
                pendingDelete = []
                endSelecting()
            }
            .accessibilityIdentifier("documents.delete.confirm")
        } message: {
            Text("It stays in Recently deleted for 30 days.")
        }
        .sheet(isPresented: Binding(get: { !moving.isEmpty }, set: { if !$0 { moving = [] } })) {
            MoveSheet(library: library, moving: moving) { folder in
                library.move(moving, into: folder)
                moving = []
                endSelecting()
            }
            .appEnvironment()
        }
        .sheet(item: $tagging) { document in
            DocumentTagsSheet(library: library, document: document)
        }
    }

    // MARK: - Toolbar

    @ToolbarContentBuilder
    private func toolbar(files: [LocalDocument], folders: [LibraryFolder]) -> some ToolbarContent {
        if selecting {
            ToolbarItem(placement: .cancellationAction) {
                let all = Set(files.map(\.url) + folders.map(\.url))
                Button(selection == all && !all.isEmpty ? "Select none" : "Select all") {
                    selection = selection == all ? [] : all
                }
            }
            ToolbarItem(placement: .confirmationAction) {
                Button("Done") { endSelecting() }
                    .accessibilityIdentifier("documents.select.done")
            }
        } else {
            ToolbarItemGroup(placement: .primaryAction) {
                Button("New folder", systemImage: "folder.badge.plus") {
                    newName = String(localized: "New folder")
                    naming = true
                }
                .accessibilityIdentifier("documents.newFolder")
                Menu("Arrange", systemImage: layout == .grid ? "square.grid.2x2" : "list.bullet") {
                    Button("Select", systemImage: "checkmark.circle") {
                        selecting = true
                    }
                    .accessibilityIdentifier("documents.select")
                    // The way it looks, as pictures: first pages or lines.
                    Picker("View", selection: $layout) {
                        Label("Pages", systemImage: "square.grid.2x2").tag(LibraryLayout.grid)
                        Label("List", systemImage: "list.bullet").tag(LibraryLayout.list)
                    }
                    .pickerStyle(.palette)
                    Picker("Sort by", selection: $sort) {
                        Label("Newest first", systemImage: "clock").tag(LibrarySort.date)
                        Label("Name", systemImage: "textformat").tag(LibrarySort.name)
                        Label("Size", systemImage: "internaldrive").tag(LibrarySort.size)
                    }
                }
                .accessibilityIdentifier("documents.arrange")
            }
        }
    }

    private func endSelecting() {
        selecting = false
        selection = []
    }

    // MARK: - The bar while selecting

    private func selectionBar(files: [LocalDocument]) -> some View {
        let chosen = Array(selection)
        let pdfs = files.filter { selection.contains($0.url) }.map(\.url)
        return HStack(spacing: Space.x3) {
            ShareLink(items: pdfs) {
                barLabel("Share", symbol: "square.and.arrow.up")
            }
            .disabled(pdfs.isEmpty)
            Button { moving = chosen } label: { barLabel("Move", symbol: "folder") }
                .disabled(chosen.isEmpty)
                .accessibilityIdentifier("documents.select.move")
            Button {
                library.sendToComputer = pdfs
                endSelecting()
            } label: { barLabel("To computer", symbol: "laptopcomputer.and.arrow.down") }
                .disabled(pdfs.isEmpty)
            Button {
                library.combine(urls: pdfs.sorted { $0.lastPathComponent.localizedStandardCompare($1.lastPathComponent) == .orderedAscending })
                endSelecting()
            } label: { barLabel("Combine", symbol: "doc.on.doc") }
                .disabled(pdfs.count < 2)
            Button(role: .destructive) { pendingDelete = chosen } label: { barLabel("Delete", symbol: "trash") }
                .disabled(chosen.isEmpty)
                .accessibilityIdentifier("documents.select.delete")
        }
        .buttonStyle(.plain)
        .padding(.horizontal, Space.x4)
        .padding(.vertical, Space.x3)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: Radius.sheet, style: .continuous))
        .padding(.horizontal, Space.x4)
        .padding(.bottom, Space.x3)
    }

    private func barLabel(_ title: LocalizedStringKey, symbol: String) -> some View {
        VStack(spacing: Space.x2) {
            Image(systemName: symbol).font(.system(size: 20))
            Text(title).font(TextStyle.caption).lineLimit(1).minimumScaleFactor(0.7)
        }
        .frame(maxWidth: .infinity, minHeight: 48)
        .contentShape(Rectangle())
    }

    // MARK: - Folders

    private func folderCard(_ folder: LibraryFolder) -> some View {
        let chosen = selection.contains(folder.url)
        let card = FolderCard(name: folder.name, count: folder.count, selected: selecting ? chosen : nil)
        return Group {
            if selecting {
                Button { toggle(folder.url) } label: { card }
                    .buttonStyle(.pressable)
            } else {
                NavigationLink(value: LibraryPlace(url: folder.url)) { card }
                    .buttonStyle(.pressable)
                    .contextMenu {
                        Button("Rename…", systemImage: "pencil") {
                            newName = folder.name
                            renaming = folder.url
                        }
                        Button("Move to…", systemImage: "folder") { moving = [folder.url] }
                        Button("Delete", systemImage: "trash", role: .destructive) { pendingDelete = [folder.url] }
                    }
            }
        }
        .accessibilityIdentifier("folder.\(folder.name)")
    }

    // MARK: - Files

    private func toggle(_ url: URL) {
        if selection.contains(url) { selection.remove(url) } else { selection.insert(url) }
    }

    private func tap(_ file: LocalDocument) {
        if selecting {
            toggle(file.url)
        } else {
            library.open(file)
        }
    }

    private func detail(_ file: LocalDocument) -> Text {
        let size = Text("\(Int64(file.size), format: .byteCount(style: .file)) · \(file.modified, format: .relative(presentation: .named))")
        guard let tags = library.indexer?.catalog[file.key]?.tags, !tags.isEmpty else { return size }
        return size + Text(verbatim: " · ") + Text(tags.joined(separator: ", "))
    }

    private func gridCell(_ file: LocalDocument) -> some View {
        DocumentGridCell(name: file.name, detail: detail(file), thumbnail: library.thumbnail(forKey: file.key, url: file.url)) {
            tap(file)
        }
        // The cell's name, before the More button joins it: a name given
        // outside would be the button's name too.
        .accessibilityIdentifier("document.\(file.name)")
        .contextMenu { if !selecting { menu(file) } }
        .draggableToNewWindow(DocumentReference(url: file.url), enabled: supportsMultipleWindows && !selecting)
        .overlay(alignment: .topLeading) {
            if library.isNew(file) {
                NewMark().background(Surface.paper, in: Capsule()).padding(Space.x3)
            }
        }
        .overlay(alignment: .topTrailing) {
            if selecting {
                checkmark(selection.contains(file.url)).padding(Space.x3)
            } else {
                moreButton(file).padding(Space.x2)
            }
        }
    }

    /// The file's menu on a button anyone can see: a long press is easy to
    /// never find.
    private func moreButton(_ file: LocalDocument) -> some View {
        Menu {
            menu(file)
        } label: {
            Image(systemName: "ellipsis.circle.fill")
                .font(.system(size: 24))
                .symbolRenderingMode(.palette)
                .foregroundStyle(Surface.label, Surface.groupedCell)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .accessibilityLabel(Text("More"))
        .accessibilityIdentifier("document.more.\(file.name)")
    }

    private func listRow(_ file: LocalDocument) -> some View {
      HStack(spacing: 0) {
        Button { tap(file) } label: {
            HStack(spacing: Space.x4) {
                if selecting { checkmark(selection.contains(file.url)) }
                Group {
                    if let image = library.thumbnail(forKey: file.key, url: file.url) {
                        Image(uiImage: image).resizable().aspectRatio(contentMode: .fit)
                    } else {
                        Image(systemName: "doc.text").foregroundStyle(Surface.tertiaryLabel)
                    }
                }
                .frame(width: 36, height: 48)
                .background(Surface.paper, in: RoundedRectangle(cornerRadius: Radius.control / 2))
                .clipShape(RoundedRectangle(cornerRadius: Radius.control / 2))
                VStack(alignment: .leading, spacing: Space.x1) {
                    Text(file.name).themeFont(.callout).foregroundStyle(Surface.label).lineLimit(2)
                    HStack(spacing: Space.x3) {
                        if library.isNew(file) { NewMark() }
                        detail(file).themeFont(.caption).foregroundStyle(Surface.secondaryLabel).lineLimit(1)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(.leading, Space.x5)
            .padding(.vertical, Space.x3)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .contextMenu { if !selecting { menu(file) } }
        .accessibilityIdentifier("document.\(file.name)")
        if !selecting { moreButton(file) }
      }
      .padding(.trailing, Space.x3)
    }

    private func checkmark(_ on: Bool) -> some View {
        Image(systemName: on ? "checkmark.circle.fill" : "circle")
            .font(.system(size: 24))
            .foregroundStyle(on ? Color.accentColor : Surface.secondaryLabel)
            .background(Circle().fill(Surface.paper).padding(2))
            .accessibilityHidden(true)
    }

    @ViewBuilder
    private func menu(_ file: LocalDocument) -> some View {
        ShareLink(item: file.url) {
            Label("Share…", systemImage: "square.and.arrow.up")
        }
        Button("Send to computer", systemImage: "laptopcomputer.and.arrow.down") {
            library.sendToComputer = [file.url]
        }
        Divider()
        Button("Rename…", systemImage: "pencil") {
            newName = file.name
            renaming = file.url
        }
        Button("Duplicate", systemImage: "plus.square.on.square") { library.duplicate(file.url) }
        Button("Move to…", systemImage: "folder") { moving = [file.url] }
        let starred = library.isStarred(file.url)
        Button(starred ? "Unstar" : "Star", systemImage: starred ? "star.slash" : "star") { library.toggleStar(file.url) }
        if let indexed = library.indexer?.catalog[file.key] {
            Button("Tags…", systemImage: "tag") { tagging = indexed }
        }
        if supportsMultipleWindows, let reference = DocumentReference(url: file.url) {
            Button("Open in New Window", systemImage: "macwindow.badge.plus") {
                openWindow(id: "document", value: reference)
            }
        }
        Divider()
        Button("Delete", systemImage: "trash", role: .destructive) { pendingDelete = [file.url] }
    }
}

/// A folder of My documents as a card: a folder drawn in the theme's own
/// colours with its name and how many documents are inside.
struct FolderCard: View {
    let name: String
    let count: Int
    /// While selecting: whether it is chosen. Nil otherwise.
    var selected: Bool?

    var body: some View {
        VStack(alignment: .leading, spacing: Space.x3) {
            HStack(alignment: .top) {
                Image(systemName: count > 0 ? "folder.fill" : "folder")
                    .font(.system(size: 30, weight: .regular))
                    .foregroundStyle(Color.accentColor)
                Spacer()
                if let selected {
                    Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                        .font(.system(size: 22))
                        .foregroundStyle(selected ? Color.accentColor : Surface.secondaryLabel)
                }
            }
            Text(name)
                .themeFont(.callout)
                .fontWeight(.semibold)
                .foregroundStyle(Surface.label)
                .lineLimit(2)
                .multilineTextAlignment(.leading)
            Text("\(count) documents")
                .themeFont(.caption)
                .foregroundStyle(Surface.secondaryLabel)
                .tabularNumbers()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Space.x5)
        .background(Surface.groupedCell, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        .overlay {
            if selected == true {
                RoundedRectangle(cornerRadius: Radius.card, style: .continuous).strokeBorder(Color.accentColor, lineWidth: 2)
            }
        }
        .contentShape(RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

/// "Move to…": every folder of My documents, its top first, and a new one.
struct MoveSheet: View {
    let library: LibraryModel
    let moving: [URL]
    let done: (URL) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var naming = false
    @State private var newName = ""

    /// A folder can't go into itself or into one of its own folders.
    private func allowed(_ place: LibraryPlace) -> Bool {
        let path = place.url.standardizedFileURL.path
        return !moving.contains { url in
            let source = url.standardizedFileURL.path
            return path == source || path.hasPrefix(source + "/")
        }
    }

    var body: some View {
        NavigationStack {
            List {
                ForEach(library.allFolders().filter(allowed), id: \.self) { place in
                    Button {
                        done(place.url)
                        dismiss()
                    } label: {
                        let path = library.placeName(place)
                        let depth = path.map { $0.split(separator: "/").count } ?? 0
                        Label {
                            if let path {
                                Text(verbatim: (path as NSString).lastPathComponent)
                            } else {
                                Text("My documents")
                            }
                        } icon: {
                            Image(systemName: path == nil ? "tray.full" : "folder")
                        }
                        .padding(.leading, CGFloat(max(0, depth - 1)) * Space.x6)
                    }
                    .foregroundStyle(Surface.label)
                    .accessibilityIdentifier("move.\(library.placeName(place) ?? "top")")
                }
            }
            .themedScrollBackground()
            .navigationTitle(moving.count == 1 ? Text("Move to") : Text("Move \(moving.count) items to"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .primaryAction) {
                    Button("New folder", systemImage: "folder.badge.plus") {
                        newName = String(localized: "New folder")
                        naming = true
                    }
                }
            }
            .alert("New folder", isPresented: $naming) {
                TextField("Name", text: $newName)
                Button("Make and move here") {
                    if let folder = library.createFolder(named: newName, in: library.documentsFolder) {
                        done(folder)
                        dismiss()
                    }
                }
                Button("Cancel", role: .cancel) {}
            }
        }
        .presentationDetents([.medium, .large])
    }
}

/// The navigation value for Recently deleted.
struct LibraryBin: Hashable {}

/// Recently deleted: what was deleted in the last 30 days, to put back or
/// delete for good.
struct RecentlyDeletedView: View {
    let library: LibraryModel
    @State private var emptying = false

    var body: some View {
        let items = library.trashedItems
        List {
            Section {
                ForEach(items) { item in
                    HStack(spacing: Space.x4) {
                        Image(systemName: item.isFolder ? "folder" : "doc.text")
                            .foregroundStyle(Surface.secondaryLabel)
                        VStack(alignment: .leading, spacing: Space.x1) {
                            Text(item.displayName).foregroundStyle(Surface.label).lineLimit(2)
                            Text("Deleted \(item.deletedAt, format: .relative(presentation: .named))")
                                .font(TextStyle.caption)
                                .foregroundStyle(Surface.secondaryLabel)
                        }
                        Spacer()
                        Button("Put back") { library.restore(item) }
                            .buttonStyle(.bordered)
                            .accessibilityIdentifier("bin.restore.\(item.displayName)")
                    }
                    .swipeActions {
                        Button("Delete now", role: .destructive) { library.deleteForever([item]) }
                    }
                }
            } footer: {
                Text("Deleted documents are kept here for 30 days, then deleted for good.")
            }
        }
        .themedScrollBackground()
        .overlay {
            if items.isEmpty {
                EmptyState(symbol: "trash", title: "Nothing deleted", message: "Deleted documents are kept here for 30 days, then deleted for good.")
            }
        }
        .navigationTitle("Recently deleted")
        .toolbar {
            if !items.isEmpty {
                ToolbarItem(placement: .primaryAction) {
                    Button("Empty", role: .destructive) { emptying = true }
                }
            }
        }
        .confirmationDialog("Delete everything here for good?", isPresented: $emptying, titleVisibility: .visible) {
            Button("Delete for good", role: .destructive) { library.deleteForever(items) }
        } message: {
            Text("This can’t be undone.")
        }
        .accessibilityIdentifier("library.bin")
    }
}

extension View {
    /// The places a Library screen can open: a folder of My documents and
    /// Recently deleted. Every navigation stack of the Library has them.
    func libraryDestinations(_ library: LibraryModel) -> some View {
        navigationDestination(for: LibraryPlace.self) { place in
            MyDocumentsView(library: library, place: place)
                .navigationTitle(Text(verbatim: place.url.lastPathComponent))
        }
        .navigationDestination(for: LibraryBin.self) { _ in
            RecentlyDeletedView(library: library)
        }
    }
}
