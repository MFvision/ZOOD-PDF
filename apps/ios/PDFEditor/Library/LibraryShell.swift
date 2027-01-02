import CoreSpotlight
import QuickLook
import SwiftUI
import UniformTypeIdentifiers

/// The sections of the Library: Home first, then the lists. Folder appears
/// once a folder is chosen in Settings; Clouds would join here when a
/// cloud drive exists on this device (none does), so it is not listed.
enum LibrarySection: String, CaseIterable, Identifiable {
    case home
    case recents
    case starred
    case documents
    case folder
    case tags

    var id: String { rawValue }

    var title: LocalizedStringKey {
        switch self {
        case .home: "Home"
        case .recents: "Recents"
        case .starred: "Starred"
        case .documents: "My documents"
        case .folder: "Folder"
        case .tags: "Tags"
        }
    }

    var symbol: String {
        switch self {
        case .home: "house"
        case .recents: "clock"
        case .starred: "star"
        case .documents: "folder"
        case .folder: "icloud"
        case .tags: "tag"
        }
    }
}

/// The tools the sidebar lists under "Tools": each one the app does today.
enum LibraryTool: String, CaseIterable, Identifiable {
    case askZood
    case scan
    case create
    case combine
    case quickTools
    case sort
    case cloud
    case search
    case batch
    case help

    var id: String { rawValue }

    var title: LocalizedStringKey {
        switch self {
        case .scan: "Scan"
        case .create: "Create a PDF"
        case .combine: "Combine files"
        case .search: "Search"
        case .batch: "Batch"
        case .askZood: "Ask ZOOD"
        case .quickTools: "Quick tools"
        case .sort: "Sort with ZOOD"
        case .cloud: "Cloud drives"
        case .help: "Help & Support"
        }
    }

    var symbol: String {
        switch self {
        case .scan: "doc.viewfinder"
        case .create: "photo.on.rectangle.angled"
        case .combine: "doc.on.doc"
        case .search: "text.magnifyingglass"
        case .batch: "square.stack.3d.down.forward"
        case .askZood: "sparkles"
        case .quickTools: "bolt"
        case .sort: "tray.2"
        case .cloud: "cloud"
        case .help: "questionmark.circle"
        }
    }
}

/// The full screens the Tools open over the Library.
enum LibraryScreen: String, Identifiable {
    case askZood
    case quickTools
    case sort
    case cloud
    case help

    var id: String { rawValue }
}

/// The Library: a three-column split view on iPad (sections and tools, the
/// section, the document), a stack on iPhone with Home at its root. Which
/// section and which document are on screen come back with the scene.
///
/// On a screen with room for two panes but not three — iPhone Duo unfolded
/// (about 626 by 890 points), an iPad in portrait or in a narrow window — it
/// is a book: the section on one half and the document on the other, the
/// fold between them, the sections in a sidebar over the left. A document
/// opened there takes the whole screen; the split view's button brings the
/// Library back beside it. Folding the phone moves the same document, with
/// whatever it had open, onto the outer screen's stack (`DocumentScreen`).
struct LibraryShell: View {
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.scenePhase) private var scenePhase
    @State private var library: LibraryModel
    private let lock = AppLock.shared
    @Namespace private var zoom
    @SceneStorage("library.section") private var sectionID = LibrarySection.home.rawValue
    @SceneStorage("library.document") private var restoredBookmark: String?
    @State private var columnVisibility: NavigationSplitViewVisibility = .all
    /// The person had put the sidebar away before the document was opened: it
    /// stays away when the document is closed.
    @State private var sidebarPutAway = false
    /// My documents is what the Library column shows, reached from Home
    /// ("See all" or its row) rather than from the sidebar.
    @State private var documentsInColumn = false
    /// The window's width, for the two-pane book layout (`bookWidth`).
    @State private var width: CGFloat = 0
    /// The iPhone's menu: the tab bar, or the classic stack (Settings).
    @AppStorage(SettingsKey.menuStyle) private var menuStyle: MenuStyle = .tabs
    /// The screen the app opens on (Settings › Open with).
    @AppStorage(SettingsKey.startScreen) private var startScreen: StartScreen = .lastPlace
    @SceneStorage("library.tab") private var tabID = AppTab.home.rawValue
    /// The tab a document was opened in: it is pushed on that tab's stack.
    @State private var openedIn: AppTab?
    @State private var showingCreate = false
    @State private var pendingCreate: CreateChoice?
    /// The classic stack's sections, so Open with › My files can start there.
    @State private var classicPath: [LibrarySection] = []
    /// What the iPad's Library column has pushed over its section: a folder,
    /// Recently deleted, a section reached from Home.
    @State private var columnPath = NavigationPath()
    @State private var showingSettings = false
    @State private var showingImporter = false
    @State private var showingCombiner = false
    @State private var showingBatch = false
    /// The phone remote for ZOOD PDF on a computer (Remote/RemoteView.swift).
    @State private var showingRemote = false
    /// Ask ZOOD, Quick tools, Sort, the cloud drives, Help: one screen at a time.
    @State private var screen: LibraryScreen?
    @State private var restored = false
    /// The welcome tour: shown once, the first time the app is opened, and
    /// from Settings whenever it is asked for again.
    @AppStorage(SettingsKey.onboardingSeen) private var onboardingSeen = false
    @State private var showingOnboarding = false

    /// Something is in front of the Library: a shared file waits on Home
    /// instead of opening unseen behind it.
    private var covered: Bool {
        showingRemote || showingBatch || screen != nil || library.scanRequested || showingSettings || showingOnboarding
            || showingCreate || showingImporter || showingCombiner
    }

    init() {
        #if DEBUG
        // A UI test keeps the app's documents in a folder of its own:
        // `-warraqDocumentsFolder <path>`.
        if let folder = UserDefaults.standard.string(forKey: "warraqDocumentsFolder"), !folder.isEmpty {
            _library = State(initialValue: LibraryModel(documentsFolder: URL(filePath: folder, directoryHint: .isDirectory)))
            return
        }
        #endif
        _library = State(initialValue: LibraryModel())
    }

    private var section: Binding<LibrarySection?> {
        Binding(
            get: { LibrarySection(rawValue: sectionID) ?? .home },
            set: { sectionID = ($0 ?? .home).rawValue }
        )
    }

    private var sections: [LibrarySection] {
        LibrarySection.allCases.filter { $0 != .folder || library.chosenFolder != nil }
    }

    private var actions: HomeActions {
        HomeActions(
            open: { showingImporter = true },
            scan: {
                library.scanStart = .camera
                library.scanRequested = true
            },
            // "Create a PDF" is pictures into a PDF: it starts at the photo
            // picker, not at the camera.
            create: {
                library.scanStart = .pictures
                library.scanRequested = true
            },
            combine: { showingCombiner = true },
            search: { library.requestedSearch = "" },
            settings: { showingSettings = true },
            batch: { showingBatch = true },
            tool: { tool in run(tool) },
            remote: { showingRemote = true }
        )
    }

    /// Room for two panes, not three: below this the three columns would
    /// leave the pages a strip, so a document opened takes the whole screen.
    /// Every iPad held upright is below it (the 13-inch is 1032 points wide);
    /// the 11-inch and 13-inch on their sides are above it.
    static let bookBreakpoint: CGFloat = 1150
    /// Below this the Library takes half the screen, up to the fold. From
    /// here up (a 13-inch iPad held upright, 1024 or 1032 points) it keeps
    /// its own width beside the document's pane, as Mail's list does. Half
    /// was tried there: iPadOS then found room for the sidebar as well and
    /// squeezed the Library to a 280-point strip between the two.
    static let halfBelow: CGFloat = 1000

    private var bookWidth: Bool { width > 0 && width < Self.bookBreakpoint }

    /// The columns that fit a window this wide. On a book-width screen a
    /// document opened takes the whole screen, and the Library comes back
    /// when it is closed; the sidebar stays behind its button. On a wider one
    /// the Library stands beside the document and the sidebar makes way: with
    /// all three the pages had 555 of a 13-inch iPad's 1,376 points, and the
    /// bar no room for the document's name and page (run 53291024613). Chosen
    /// before the columns are built: all three used to be asked for first and
    /// put right while they were being laid out, and a shared file then stood
    /// beside the Library instead of taking the screen. (That the iPad did not
    /// answer meanwhile has another cause: `Main` in PDFEditorApp.swift.)
    private func columns(for width: CGFloat) -> NavigationSplitViewVisibility {
        let open = library.opened != nil
        if width >= Self.bookBreakpoint { return open ? .doubleColumn : .all }
        return open ? .detailOnly : .doubleColumn
    }

    /// The two halves of a book: the Library up to the fold.
    private var halves: Bool { bookWidth && width < Self.halfBelow }

    var body: some View {
        Group {
            if sizeClass == .compact {
                if menuStyle == .tabs {
                    tabs
                } else {
                    compact
                }
            } else if width > 0, restored {
                regular
                    .onAppear { DebugLaunch.note("columns are up, \(Int(width)) points wide") }
            } else {
                // Built once it is known how wide the window is and which
                // document it opens with (`columns(for:)`).
                Color.clear
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { measured in
            // Only while the columns are not built: at the start, and in a
            // window that starts narrow, as on an iPhone, and is made wide.
            // Changed from here once they are, the iPad turned upright kept
            // the Library beside the document (run 53087883415).
            if width == 0 || sizeClass == .compact { columnVisibility = columns(for: measured) }
            width = measured
        }
        .sheet(isPresented: $showingSettings) {
            SettingsView(library: library)
        }
        .fullScreenCover(item: $screen) { screen in
            Group {
                switch screen {
                case .askZood: AskZoodView(library: library, run: { tool in self.screen = nil; Task { @MainActor in run(tool) } })
                case .quickTools: QuickToolsView(library: library)
                case .sort: SortView(library: library)
                case .cloud: CloudView(open: { url in library.open(url: url) })
                case .help: HelpCenterView()
                }
            }
            .appEnvironment()
            .environment(library)
        }
        // A save that went back to OneDrive or Google Drive, for a moment.
        .overlay(alignment: .top) {
            CloudSaveBanner()
        }
        // "Added to My documents", for a moment.
        .overlay(alignment: .top) {
            LibraryNoticeBanner(library: library)
        }
        .overlay(alignment: .bottom) {
            KeptCopiesBanner(library: library)
        }
        .fullScreenCover(isPresented: $showingRemote, onDismiss: { library.sendToComputer = [] }) {
            // A PDF sent from the computer joins the Library and opens.
            RemoteView(sending: library.sendToComputer) { file in
                guard let bytes = try? Data(contentsOf: file) else { return }
                showingRemote = false
                _ = try? library.adopt(bytes: bytes, name: file.deletingPathExtension().lastPathComponent)
            }
            .appEnvironment()
        }
        // "Send to computer" on a document: the remote opens with it.
        .onChange(of: library.sendToComputer) { _, files in
            if !files.isEmpty { showingRemote = true }
        }
        // Batch: a sequence of steps over many files (Batch/).
        .fullScreenCover(isPresented: $showingBatch) {
            BatchView(library: library)
                .appEnvironment()
        }
        // The Library for the screens that choose among its files (Compare).
        .environment(library)
        // The welcome tour, over the Library on the first run — and only once
        // the app lock has let the person in.
        .fullScreenCover(isPresented: $showingOnboarding) {
            OnboardingView {
                onboardingSeen = true
                showingOnboarding = false
            }
            .appEnvironment()
        }
        .onChange(of: lock.state, initial: true) { _, state in
            guard state == .unlocked, !showingOnboarding, Onboarding.shouldShow(seen: onboardingSeen) else { return }
            showingOnboarding = true
        }
        // The scanner itself (part C): it opens at the camera where there is
        // one and says why where there is not; what it saves joins the Library
        // and its index.
        .fullScreenCover(isPresented: $library.scanRequested) {
            ScanView(start: library.scanStart, documentsFolder: library.documentsFolder) { url in
                library.refresh()
                library.indexNow()
                library.open(url: url)
            }
            .appEnvironment()
        }
        .fileImporter(isPresented: $showingImporter, allowedContentTypes: [.pdf] + OtherFiles.types) { result in
            if case let .success(url) = result {
                library.open(url: url)
            }
        }
        // A file that is not a PDF, shown as it is by the system's previewer.
        .quickLookPreview(Binding(get: { library.previewing }, set: { if $0 == nil { library.endPreview() } }))
        .fileImporter(isPresented: $showingCombiner, allowedContentTypes: [.pdf, .image], allowsMultipleSelection: true) { result in
            if case let .success(urls) = result {
                library.combine(urls: urls)
            }
        }
        .onOpenURL { url in
            library.handle(url)
        }
        .onContinueUserActivity(CSSearchableItemActionType) { activity in
            if let key = SpotlightIndex.key(from: activity) {
                library.open(key: key)
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: AppRoute.notification)) { _ in
            library.takePendingRoute()
        }
        .alert("Could not open", isPresented: Binding(get: { library.error != nil }, set: { if !$0 { library.error = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(library.error ?? "")
        }
        .alert("Not everything was added", isPresented: Binding(get: { library.leftOut != nil }, set: { if !$0 { library.leftOut = nil } }),
               presenting: library.leftOut) { left in
            Button("OK", role: .cancel) { library.open(url: left.url) }
        } message: { left in
            Text(verbatim: left.note)
        }
        // A document left with changes not saved: asked about, not dropped.
        // It cannot be waved away, so nothing is lost to a stray tap; an
        // error on screen is read first.
        .alert("Save the changes?",
               isPresented: Binding(get: { !library.leftUnsaved.isEmpty && library.error == nil }, set: { _ in }),
               presenting: library.leftUnsaved.first) { _ in
            Button("Save") { library.resolveUnsaved(save: true) }
                .accessibilityIdentifier("unsaved.save")
            Button("Don’t Save", role: .destructive) { library.resolveUnsaved(save: false) }
                .accessibilityIdentifier("unsaved.discard")
        } message: { model in
            Text(verbatim: model.name)
        }
        .onChange(of: scenePhase, initial: true) { _, phase in
            switch phase {
            case .active:
                library.takeUnsavedCopies()
                library.takeInbox(mayOpen: !covered)
                library.refresh()
                library.takePendingRoute()
                Task {
                    await library.prepareIndex()
                    // Hosting unit tests, the app leaves the machine to them:
                    // the tests index folders of their own.
                    if ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] == nil {
                        library.indexNow()
                    }
                }
            case .background:
                library.keepUnsavedCopies()
            default:
                break
            }
        }
        // Several files shared at once: Home, where they are listed.
        .onChange(of: library.homeRequests) {
            tabID = AppTab.home.rawValue
            sectionID = LibrarySection.home.rawValue
            classicPath = []
            columnPath = NavigationPath()
        }
        .onChange(of: library.opened?.url) {
            if sizeClass == .compact { columnVisibility = columns(for: width) }
            // The scene remembers the open document by a bookmark: another
            // one when the work goes on in a copy.
            restoredBookmark = library.opened?.url.flatMap { try? $0.bookmarkData(options: .minimalBookmark).base64EncodedString() }
        }
        .task {
            guard !restored else { return }
            defer {
                columnVisibility = columns(for: width)
                restored = true
            }
            AppGroup.setFlag("cameraAvailable", DocumentCameraView.isSupported)
            // Listens for saves of files that came from a cloud drive.
            _ = CloudCenter.shared
            restoreScene()
        }
    }

    // MARK: - iPad

    private var regular: some View {
        NavigationSplitView(columnVisibility: $columnVisibility) {
            List(selection: section) {
                Section {
                    ForEach(sections) { item in
                        Label {
                            if item == .folder, let folder = library.chosenFolder {
                                Text(folder.name)
                            } else {
                                Text(item.title)
                            }
                        } icon: {
                            Image(systemName: item.symbol)
                        }
                        .tag(item)
                        .accessibilityIdentifier("sidebar.\(item.rawValue)")
                    }
                } header: {
                    VStack(alignment: .leading, spacing: Space.x1) {
                        Text("Library")
                        Text("Nothing leaves this device.")
                            .font(TextStyle.caption)
                            .textCase(nil)
                    }
                }
                Section("Tools") {
                    ForEach(LibraryTool.allCases) { tool in
                        Button {
                            run(tool)
                        } label: {
                            Label(tool.title, systemImage: tool.symbol)
                        }
                        .accessibilityIdentifier("tool.\(tool.rawValue)")
                    }
                }
            }
            // The sidebar takes the theme's ground; on the system theme it
            // keeps the system's own source-list material.
            .themedScrollBackground()
            .navigationTitle(Text(verbatim: AppName.isolated))
        } content: {
            // The Library column is a stack of its own: a folder, Recently
            // deleted and "See all" open in this column, with a way back,
            // and the column beside it stays the document's. (Without the
            // stack they took the document's column and hid what was opened.)
            NavigationStack(path: $columnPath) {
                // The actions sit with the content, where the design target
                // puts them, and where they are in portrait too (the sidebar
                // is then an overlay).
                SearchHost(library: library) {
                    content(for: section.wrappedValue ?? .home)
                }
                .navigationTitle(section.wrappedValue?.title ?? "Home")
                .toolbar { libraryToolbar }
                .themedToolbar()
                .navigationDestination(for: LibrarySection.self) { pushed in
                    content(for: pushed)
                        .navigationTitle(pushed.title)
                        .onAppear { if pushed == .documents { documentsInColumn = true } }
                        .onDisappear { if pushed == .documents { documentsInColumn = false } }
                }
                .libraryDestinations(library)
            }
            // A book: the section takes the half up to the fold. Elsewhere
            // wide enough for Home's cards two abreast, never a strip.
            .modifier(LibraryColumn(half: halves ? width / 2 : nil, roomy: width >= 1300))
        } detail: {
            if let opened = library.opened {
                DocumentView(model: opened)
                    .id(opened.id)
                    // A way to put the document away: on an iPad nothing
                    // else closes it, and held upright it has the whole
                    // screen.
                    .toolbar {
                        ToolbarItem(placement: .topBarLeading) {
                            Button("Close", systemImage: "xmark") { library.opened = nil }
                                .accessibilityIdentifier("document.close")
                        }
                    }
            } else if !library.recents.isEmpty || (!library.documents.isEmpty && section.wrappedValue != .documents && !documentsInColumn) {
                // Not half a screen of nothing: the documents to go back to
                // (not My documents a second time beside its own list).
                PickUpPanel(library: library) { showingImporter = true }
            } else {
                EmptyState(symbol: "doc.text", title: "No document open", message: "Choose a document, or open one from Files.", actionTitle: "Open…") {
                    showingImporter = true
                }
                .background(Surface.underPage)
            }
        }
        .navigationSplitViewStyle(.balanced)
        .onChange(of: library.opened?.id) { before, now in
            if bookWidth {
                sidebarPutAway = false
                arrangeBook()
            } else {
                makeWay(opening: before == nil && now != nil, closing: now == nil)
            }
        }
        // Another section starts from its own first screen.
        .onChange(of: sectionID) {
            columnPath = NavigationPath()
        }
        // Said as the columns are first built too, not only when the width
        // changes.
        .onChange(of: bookWidth, initial: true) { wasBook, isBook in
            if isBook {
                arrangeBook()
            } else if wasBook {
                Task { await showColumnsAtRest() }
            }
        }
        .onChange(of: halves) {
            arrangeBook()
        }
    }

    /// On a wide screen: the sidebar goes behind its button as a document is
    /// opened and comes back when it is closed. Between the two the columns
    /// stay as the person leaves them, also when another document follows.
    private func makeWay(opening: Bool, closing: Bool) {
        if opening {
            sidebarPutAway = columnVisibility == .doubleColumn || columnVisibility == .detailOnly
            if !sidebarPutAway { columnVisibility = .doubleColumn }
        } else if closing {
            // Brought back by hand meanwhile, it stays.
            columnVisibility = sidebarPutAway && columnVisibility != .all ? .doubleColumn : .all
            sidebarPutAway = false
        }
    }

    /// On a book-width screen a document opened takes the whole screen and
    /// the Library comes back when it is closed.
    private func arrangeBook() {
        guard bookWidth else { return }
        columnVisibility = columns(for: width)
    }

    /// The iPad was turned on its side, or its window made wide: the columns
    /// there is room for now, asked for once the turn is over. Asked for while
    /// the window was still turning, iPadOS left a document alone on the
    /// screen, and the Library did not come back (run 53110368201).
    private func showColumnsAtRest() async {
        for _ in 1...3 {
            var waits = 0
            repeat {
                try? await Task.sleep(for: .milliseconds(300))
                waits += 1
            } while waits < 20 && Self.frontController?.transitionCoordinator != nil
            guard !bookWidth, sizeClass != .compact else { return }
            let alone = Self.splitController(in: Self.frontController)?.displayMode == .secondaryOnly
            let wanted = columns(for: width)
            DebugLaunch.note("wide and at rest: asked for already: \(columnVisibility == wanted), the document alone: \(alone)")
            if columnVisibility == wanted {
                guard alone else { return }
                // Said already and not done: only another value is heard.
                columnVisibility = .detailOnly
                try? await Task.sleep(for: .milliseconds(50))
            }
            columnVisibility = wanted
        }
    }

    private static var frontController: UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        return (scenes.first { $0.activationState == .foregroundActive } ?? scenes.first)?.keyWindow?.rootViewController
    }

    private static func splitController(in controller: UIViewController?) -> UISplitViewController? {
        guard let controller else { return nil }
        if let split = controller as? UISplitViewController { return split }
        for child in controller.children {
            if let split = splitController(in: child) { return split }
        }
        return nil
    }

    private func run(_ tool: LibraryTool) {
        switch tool {
        case .scan: actions.scan()
        case .create: actions.create()
        case .combine: actions.combine()
        case .search: actions.search()
        case .batch: actions.batch()
        case .askZood: screen = .askZood
        case .quickTools: screen = .quickTools
        case .sort: screen = .sort
        case .cloud: screen = .cloud
        case .help: screen = .help
        }
    }

    @ViewBuilder
    private func content(for section: LibrarySection) -> some View {
        switch section {
        case .home: HomeView(library: library, actions: actions)
        case .tags: TagsView(library: library)
        case .documents: MyDocumentsView(library: library, place: LibraryPlace(url: library.documentsFolder))
        default: DocumentGrid(library: library, section: section)
        }
    }

    // MARK: - iPhone

    private var compact: some View {
        NavigationStack(path: $classicPath) {
            SearchHost(library: library) {
                HomeView(library: library, actions: actions)
            }
            .navigationTitle(Text(verbatim: AppName.isolated))
            .toolbar {
                libraryToolbar
                // Classic has no Me tab: Settings sits where people look
                // for it, at the top, not only at the bottom of Home.
                ToolbarItem(placement: .topBarLeading) {
                    Button("Settings", systemImage: "gearshape") { showingSettings = true }
                        .accessibilityIdentifier("library.settings")
                }
            }
            .themedToolbar()
            .navigationDestination(item: $library.opened) { model in
                DocumentView(model: model)
                    .zoomed(from: library.zoomSource, in: zoom)
                    // Once it is back in its thumbnail: a document opened
                    // next from Files or a search has no thumbnail to leave.
                    .onDisappear { if library.opened == nil { library.zoomSource = nil } }
            }
            .navigationDestination(for: LibrarySection.self) { section in
                content(for: section)
                    .navigationTitle(section.title)
            }
            .libraryDestinations(library)
            .environment(\.zoomNamespace, zoom)
        }
    }

    // MARK: - iPhone, tabs

    private var currentTab: AppTab { AppTab(rawValue: tabID) ?? .home }

    /// The tab bar's selection: the create button opens its sheet and
    /// leaves the tab that was on screen where it is.
    private var tabSelection: Binding<AppTab> {
        Binding(
            get: { currentTab },
            set: { tab in
                if tab == .create {
                    showingCreate = true
                } else {
                    tabID = tab.rawValue
                }
            }
        )
    }

    private var tabs: some View {
        TabView(selection: tabSelection) {
            Tab("Home", systemImage: "house", value: AppTab.home) {
                tabStack(.home) {
                    SearchHost(library: library) {
                        HomeView(library: library, actions: actions)
                    }
                    .navigationTitle(Text(verbatim: AppName.isolated))
                    .toolbar { libraryToolbar }
                }
            }
            Tab("My files", systemImage: "folder", value: AppTab.files) {
                tabStack(.files) {
                    FilesTab(library: library, cloud: { run(.cloud) })
                        .navigationTitle("My files")
                }
            }
            Tab("Create", systemImage: "plus.circle.fill", value: AppTab.create) {
                Color.clear
            }
            Tab("Tools", systemImage: "square.grid.2x2", value: AppTab.tools) {
                tabStack(.tools) {
                    ToolsTab(run: runFromTools, remote: { showingRemote = true })
                        .navigationTitle("Tools")
                }
            }
            Tab("Me", systemImage: "person.crop.circle", value: AppTab.me) {
                tabStack(.me) {
                    MeTab(settings: { showingSettings = true })
                        .navigationTitle("Me")
                }
            }
        }
        .sheet(isPresented: $showingCreate, onDismiss: takeCreate) {
            CreateSheet { pendingCreate = $0 }
                .appEnvironment()
        }
        .onChange(of: library.opened?.id, initial: true) { _, opened in
            // A document opens on the stack of the tab it was opened from
            // (a widget's or a search's too: the tab on screen).
            if opened == nil {
                openedIn = nil
            } else if openedIn == nil {
                openedIn = currentTab
            }
        }
    }

    /// One tab's stack: its root, the document pushed over it with the tab
    /// bar put away, and the Library's sections. The edge swipe goes back.
    private func tabStack<Root: View>(_ tab: AppTab, @ViewBuilder root: () -> Root) -> some View {
        NavigationStack {
            root()
                .themedToolbar()
                .navigationDestination(item: document(in: tab)) { model in
                    DocumentView(model: model)
                        .toolbar(.hidden, for: .tabBar)
                        .zoomed(from: library.zoomSource, in: zoom)
                        .onDisappear { if library.opened == nil { library.zoomSource = nil } }
                }
                .navigationDestination(for: LibrarySection.self) { section in
                    content(for: section)
                        .navigationTitle(section.title)
                }
                .libraryDestinations(library)
                .environment(\.zoomNamespace, zoom)
        }
    }

    private func document(in tab: AppTab) -> Binding<DocumentModel?> {
        Binding(
            get: { openedIn == tab ? library.opened : nil },
            set: { model in
                if model == nil, openedIn == tab {
                    library.opened = nil
                }
            }
        )
    }

    private func runFromTools(_ tool: LibraryTool) {
        if tool == .search {
            // The search field lives on Home.
            tabID = AppTab.home.rawValue
        }
        run(tool)
    }

    /// The create sheet's choice, once the sheet has gone.
    private func takeCreate() {
        guard let choice = pendingCreate else { return }
        pendingCreate = nil
        switch choice {
        case .scan: actions.scan()
        case .pictures: actions.create()
        case .open: actions.open()
        case .combine: actions.combine()
        }
    }

    @ToolbarContentBuilder
    private var libraryToolbar: some ToolbarContent {
        ToolbarItemGroup(placement: .primaryAction) {
            Button("Scan", systemImage: "doc.viewfinder") {
                library.scanStart = .camera
                library.scanRequested = true
            }
            .accessibilityIdentifier("library.scan")
            Button("Open…", systemImage: "folder.badge.plus") {
                showingImporter = true
            }
            .accessibilityIdentifier("library.open")
            Button("Phone remote", systemImage: "iphone.radiowaves.left.and.right") {
                showingRemote = true
            }
            .accessibilityIdentifier("library.remote")
        }
    }

    // MARK: - Restoring

    private func restoreScene() {
        #if DEBUG
        // A UI test, or a run from the command line: `-warraqReset 1` starts
        // from an empty Library, `-warraqImport <folder>` copies its PDFs and
        // pictures into Documents, `-warraqOpen <path>` opens a file.
        if UserDefaults.standard.bool(forKey: "warraqReset") {
            try? library.store.clear()
            restoredBookmark = nil
            library.refresh()
        }
        // `-warraqFresh 1`: the home screen and nothing over it — no document
        // restored from the last scene, no route another test left (a
        // Shortcut's "Scan"), so the test sees what it looks for.
        // It also empties My documents, the index and the thumbnails, so a
        // test starts from the files it imports and nothing an earlier run left.
        if UserDefaults.standard.bool(forKey: "warraqFresh") {
            _ = AppRoute.takePending()
            library.scanRequested = false
            library.requestedSearch = nil
            library.closeDocument()
            restoredBookmark = nil
            sectionID = LibrarySection.home.rawValue
            // The iPhone comes back to the tab an earlier test left it on.
            tabID = AppTab.home.rawValue
            let files = (try? FileManager.default.contentsOfDirectory(at: library.documentsFolder, includingPropertiesForKeys: nil)) ?? []
            for file in files { try? FileManager.default.removeItem(at: file) }
            // What an earlier test left unsaved came back as "… (recovered)".
            try? FileManager.default.removeItem(at: LibraryModel.defaultUnsavedFolder)
            library.keptCopies = []
            try? FileManager.default.removeItem(at: library.indexURL.deletingLastPathComponent())
            try? FileManager.default.removeItem(at: AppGroup.thumbnailsURL)
            try? library.store.clear()
            try? library.stars.clear()
            library.clearArrivals()
            library.refresh()
            if UserDefaults.standard.string(forKey: "warraqOpen") == nil, UserDefaults.standard.string(forKey: "warraqImport") == nil,
               UserDefaults.standard.string(forKey: "warraqShare") == nil {
                return
            }
        }
        if let folder = UserDefaults.standard.string(forKey: "warraqImport"), !folder.isEmpty {
            let source = URL(filePath: folder, directoryHint: .isDirectory)
            let files = (try? FileManager.default.contentsOfDirectory(at: source, includingPropertiesForKeys: nil)) ?? []
            for file in files where file.pathExtension.lowercased() == "pdf" || LibraryFileKind.imageExtensions.contains(file.pathExtension.lowercased()) {
                let destination = library.documentsFolder.appending(path: file.lastPathComponent)
                if !FileManager.default.fileExists(atPath: destination.path) {
                    try? FileManager.default.copyItem(at: file, to: destination)
                }
            }
            library.refresh()
            library.indexNow()
        }
        // `-warraqShare <folder>`: its PDFs arrive as the share extension
        // leaves them, in the Inbox.
        if let folder = UserDefaults.standard.string(forKey: "warraqShare"), !folder.isEmpty {
            let inbox = AppGroup.ensure(library.inboxURL)
            let files = (try? FileManager.default.contentsOfDirectory(at: URL(filePath: folder, directoryHint: .isDirectory), includingPropertiesForKeys: nil)) ?? []
            for file in files where file.pathExtension.lowercased() == "pdf" {
                _ = try? ShareInbox.put(file, named: file.lastPathComponent, in: inbox)
            }
            library.takeInbox(mayOpen: !covered)
            return
        }
        if let path = UserDefaults.standard.string(forKey: "warraqOpen"), !path.isEmpty {
            // What an earlier test left has no place over this one's screen.
            library.keptCopies = []
            library.open(url: URL(filePath: path))
            return
        }
        if let photos = UserDefaults.standard.string(forKey: "warraqScan"), !photos.isEmpty {
            library.scanRequested = true
            return
        }
        #endif
        // A file shared to the app comes before the last document and the
        // start screen: it is what the person opened the app for. Taken here
        // too, since the scene may be put back before it is active.
        library.takeInbox(mayOpen: !covered)
        if library.tookArrivals { return }
        switch startScreen {
        case .lastPlace:
            if let restoredBookmark, let data = Data(base64Encoded: restoredBookmark) {
                library.open(bookmark: data)
            }
        case .home:
            tabID = AppTab.home.rawValue
            sectionID = LibrarySection.home.rawValue
        case .scanner:
            tabID = AppTab.home.rawValue
            library.scanStart = .camera
            library.scanRequested = true
        case .files:
            tabID = AppTab.files.rawValue
            sectionID = LibrarySection.documents.rawValue
            classicPath = [.documents]
        case .remote:
            tabID = AppTab.home.rawValue
            showingRemote = true
        }
    }
}

/// The search field above a screen: while a query is typed the screen is
/// the Library's results (inside every document); a search asked for from
/// outside (a widget, a Shortcut, the Search card) opens the field.
struct SearchHost<Content: View>: View {
    let library: LibraryModel
    @ViewBuilder let content: Content
    @State private var query = ""
    @State private var presented = false
    @State private var filters = SearchFilters.none

    var body: some View {
        Group {
            if !query.isEmpty {
                LibrarySearchResults(library: library, query: query, filters: $filters)
            } else {
                content
            }
        }
        .searchable(text: $query, isPresented: $presented, prompt: Text("Search inside every document"))
        .onSubmit(of: .search) {
            Task {
                let result = await library.search(query, filters: filters)
                library.rememberSearch(query, hits: result.total)
            }
        }
        .onChange(of: library.requestedSearch, initial: true) { _, requested in
            if let requested {
                query = requested
                presented = true
                library.requestedSearch = nil
            }
        }
    }
}

/// The documents of a section as a grid of first pages. Starred shows what
/// was starred from every source.
struct DocumentGrid: View {
    let library: LibraryModel
    let section: LibrarySection
    @State private var pendingDelete: LocalDocument?
    @State private var tagging: IndexedDocument?
    @Environment(\.openWindow) private var openWindow
    @Environment(\.supportsMultipleWindows) private var supportsMultipleWindows

    private let columns = [GridItem(.adaptive(minimum: 140, maximum: 200), spacing: Space.x5, alignment: .top)]

    var body: some View {
        ScrollView {
            IndexStatusView(library: library)
            LazyVGrid(columns: columns, alignment: .leading, spacing: Space.x6) {
                switch section {
                case .recents:
                    ForEach(library.recents) { recent in
                        recentCell(recent)
                    }
                case .documents:
                    ForEach(library.documents) { local in
                        localCell(local)
                    }
                case .folder:
                    ForEach(library.folderFiles) { file in
                        folderCell(file)
                    }
                case .starred:
                    ForEach(library.starredItems) { item in
                        itemCell(item)
                    }
                default:
                    EmptyView()
                }
            }
            .padding(.horizontal, Space.x5)
            .padding(.vertical, Space.x4)
        }
        .refreshable { library.refresh() }
        .themedGround(systemColour: Surface.window)
        .overlay {
            if isEmpty {
                emptyState
            }
        }
        .refreshable {
            library.refresh()
            library.indexNow()
        }
        .accessibilityIdentifier("library.grid")
        .confirmationDialog("Delete this document?", isPresented: Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } }), titleVisibility: .visible, presenting: pendingDelete) { local in
            Button("Delete", role: .destructive) {
                library.delete(local)
            }
        } message: { local in
            Text("\(local.name) will be deleted from this device.")
        }
        .sheet(item: $tagging) { document in
            DocumentTagsSheet(library: library, document: document)
        }
    }

    private var isEmpty: Bool {
        switch section {
        case .recents: library.recents.isEmpty
        case .documents: library.documents.isEmpty
        case .folder: library.folderFiles.isEmpty
        case .starred: library.starredItems.isEmpty
        default: true
        }
    }

    @ViewBuilder
    private var emptyState: some View {
        switch section {
        case .documents:
            EmptyState(symbol: "folder", title: "No documents yet", message: "PDFs saved here from the share sheet, and scans, appear in this list.")
        case .folder:
            EmptyState(symbol: "icloud", title: "Nothing in this folder yet", message: "PDFs and pictures in the chosen folder appear here once they are on this device.")
        case .starred:
            EmptyState(symbol: "star", title: "Nothing starred yet", message: "Star a document from its menu to keep it here.")
        default:
            EmptyState(symbol: "clock", title: "Nothing opened yet", message: "Documents you open appear here, with their first page.")
        }
    }

    @ViewBuilder
    private func starButton(_ url: URL?) -> some View {
        if let url {
            let starred = library.isStarred(url)
            Button(starred ? "Unstar" : "Star", systemImage: starred ? "star.slash" : "star") {
                library.toggleStar(url)
            }
        }
    }

    private func recentCell(_ recent: RecentDocument) -> some View {
        DocumentGridCell(
            name: recent.name,
            detail: Text("\(recent.pageCount) pages · \(recent.lastOpened, format: .relative(presentation: .named))"),
            thumbnail: recent.thumbnailURL.flatMap { library.image(at: $0) }
        ) {
            library.open(recent)
        }
        .contextMenu {
            starButton(library.url(of: recent))
            if supportsMultipleWindows {
                Button("Open in New Window", systemImage: "macwindow.badge.plus") {
                    openWindow(id: "document", value: DocumentReference(recent))
                }
            }
            if let url = library.url(of: recent), !library.isInLibrary(url) {
                Button("Add to My documents", systemImage: "tray.and.arrow.down") {
                    Task { await library.addToLibrary(recent) }
                }
            }
            Button("Remove from Recents", systemImage: "clock.badge.xmark") {
                library.forget(recent)
            }
        }
        .draggableToNewWindow(recent, enabled: supportsMultipleWindows)
        .accessibilityIdentifier("recent.\(recent.id.uuidString)")
    }

    private func localCell(_ local: LocalDocument) -> some View {
        let indexed = library.indexer?.catalog[local.key]
        return DocumentGridCell(
            name: local.name,
            detail: detail(for: local, indexed: indexed),
            thumbnail: library.thumbnail(forKey: local.key, url: local.url)
        ) {
            library.open(local)
        }
        .contextMenu {
            starButton(local.url)
            if supportsMultipleWindows {
                Button("Open in New Window", systemImage: "macwindow.badge.plus") {
                    openWindow(id: "document", value: DocumentReference(url: local.url))
                }
            }
            if let indexed {
                Button("Tags…", systemImage: "tag") {
                    tagging = indexed
                }
            }
            Button("Delete", systemImage: "trash", role: .destructive) {
                pendingDelete = local
            }
        }
        .draggableToNewWindow(local.url, enabled: supportsMultipleWindows)
        .accessibilityIdentifier("document.\(local.name)")
    }

    private func detail(for local: LocalDocument, indexed: IndexedDocument?) -> Text {
        let size = Text("\(Int64(local.size), format: .byteCount(style: .file)) · \(local.modified, format: .relative(presentation: .named))")
        guard let indexed, !indexed.tags.isEmpty else { return size }
        return size + Text(verbatim: " · ") + Text(indexed.tags.joined(separator: ", "))
    }

    private func folderCell(_ file: LibraryFile) -> some View {
        let indexed = library.indexer?.catalog[file.key]
        return DocumentGridCell(
            name: file.name,
            detail: indexed.map { Text("\($0.pages) pages · \($0.kind.text)") } ?? Text("Not indexed yet"),
            thumbnail: library.thumbnail(forKey: file.key, url: file.url)
        ) {
            library.open(key: file.key)
        }
        .contextMenu {
            starButton(file.url)
            if let indexed {
                Button("Tags…", systemImage: "tag") {
                    tagging = indexed
                }
            }
        }
        .accessibilityIdentifier("folderFile.\(file.name)")
    }

    private func itemCell(_ item: LibraryItem) -> some View {
        DocumentGridCell(
            name: item.name,
            detail: Text(DocumentDate.text(item.date)),
            thumbnail: library.thumbnail(for: item)
        ) {
            library.open(item)
        }
        .zoomSource(item.id)
        .contextMenu {
            starButton(item.url)
        }
        .accessibilityIdentifier("starred.\(item.name)")
    }
}

extension View {
    /// On iPad, a cell dragged out of the app and dropped at the screen's
    /// edge opens its document in a new window (the `document` scene takes
    /// a `DocumentReference`).
    @ViewBuilder
    func draggableToNewWindow(_ url: URL?, enabled: Bool) -> some View {
        if enabled, let url {
            // Not made until the drag begins (`draggable` keeps the closure).
            draggable(DocumentReference(url: url))
        } else {
            self
        }
    }

    @ViewBuilder
    func draggableToNewWindow(_ recent: RecentDocument, enabled: Bool) -> some View {
        if enabled {
            draggable(DocumentReference(recent))
        } else {
            self
        }
    }
}

/// The Library column's width. On a book (two halves) it is half the
/// window, so the split falls on iPhone Duo's fold. Elsewhere it is an
/// iPhone's width, so Home's cards sit two abreast as they do there: left
/// to itself the split view gives it under 300 points, narrower than any
/// iPhone. (The least stays 320: with less, iPadOS fits the sidebar in on
/// an iPad held upright and the Library becomes a strip.)
private struct LibraryColumn: ViewModifier {
    let half: CGFloat?
    /// A 13-inch iPad on its side has room for a wider column.
    let roomy: Bool

    func body(content: Content) -> some View {
        let width = half.map { max($0, 280) }
        return content.navigationSplitViewColumnWidth(min: width == nil ? 320 : 280, ideal: width ?? (roomy ? 380 : 375), max: width ?? 440)
    }
}

/// The iPad's document column while nothing is open: the recent documents
/// as first pages, so the space is the way back into them — or, before
/// anything has been opened, the newest of My documents.
struct PickUpPanel: View {
    let library: LibraryModel
    let open: () -> Void
    private let columns = [GridItem(.adaptive(minimum: 150, maximum: 210), spacing: Space.x6, alignment: .top)]

    var body: some View {
        let recents = library.recents
        ScrollView {
            VStack(alignment: .leading, spacing: Space.x6) {
                // The title gives way before the button does.
                ViewThatFits(in: .horizontal) {
                    HStack {
                        title(recents.isEmpty)
                        Spacer()
                        openButton
                    }
                    VStack(alignment: .leading, spacing: Space.x4) {
                        title(recents.isEmpty)
                        openButton
                    }
                }
                LazyVGrid(columns: columns, alignment: .leading, spacing: Space.x7) {
                    if recents.isEmpty {
                        ForEach(library.documents.prefix(12)) { file in
                            DocumentGridCell(
                                name: file.name,
                                detail: Text(file.modified, format: .relative(presentation: .named)),
                                thumbnail: library.thumbnail(forKey: file.key, url: file.url)
                            ) {
                                library.open(file)
                            }
                            .accessibilityIdentifier("pickUp.\(file.name)")
                        }
                    } else {
                        ForEach(recents.prefix(12)) { recent in
                            DocumentGridCell(
                                name: recent.name,
                                detail: Text(recent.lastOpened, format: .relative(presentation: .named)),
                                thumbnail: recent.thumbnailURL.flatMap { library.image(at: $0) }
                            ) {
                                library.open(recent)
                            }
                            .accessibilityIdentifier("pickUp.\(recent.name)")
                        }
                    }
                }
            }
            .padding(Space.x8)
        }
        .background(Surface.underPage)
        .accessibilityIdentifier("library.pickUp")
    }

    private func title(_ fresh: Bool) -> some View {
        let words: LocalizedStringKey = fresh ? "My documents" : "Pick up where you left off"
        return Text(words)
            .themeFont(.title)
            .foregroundStyle(Surface.label)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var openButton: some View {
        Button("Open…", systemImage: "folder.badge.plus", action: open)
            .buttonStyle(.bordered)
    }
}
