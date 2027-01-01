import SwiftUI

/// ZOOD PDF (محرر زود PDF). Three kinds of scene: the Library (the first window); a
/// document in a window of its own, opened from the Library on iPad; and
/// documents handed to the app from outside — Files, Mail, Safari, "Open
/// in" — which open in a document scene of their own. All take the chosen
/// language and appearance from Settings.
@main
struct PDFEditorApp: App {
    /// For the Home Screen's quick actions, which UIKit delivers.
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate

    init() {
        // ZOOD's faces, before the first scene draws (Design/Brand.swift).
        BrandType.register()
        DebugLaunch.watchHoldups()
    }

    var body: some Scene {
        let _ = DebugLaunch.tally("app")
        WindowGroup(id: "library") {
            if DebugLaunch.trying("bare") {
                BareSplit()
            } else {
                LibraryShell()
                    .appEnvironment()
            }
        }
        WindowGroup(id: "document", for: DocumentReference.self) { $reference in
            DocumentWindow(reference: reference)
                .appEnvironment()
        }
        DocumentGroup(viewing: PDFEditorDocument.self) { configuration in
            NavigationStack {
                DocumentView(model: configuration.document.model)
            }
            .appEnvironment()
        }
        .commands {
            if !DebugLaunch.trying("nocommands") { DocumentCommands() }
        }
    }
}

/// MEASURING: three columns with a word in each and nothing of the app's.
struct BareSplit: View {
    @State private var visibility = NavigationSplitViewVisibility.detailOnly

    var body: some View {
        NavigationSplitView(columnVisibility: $visibility) {
            Text(verbatim: "Sidebar")
        } content: {
            Text(verbatim: "Library")
        } detail: {
            Text(verbatim: "Document")
        }
        .navigationSplitViewStyle(.balanced)
    }
}
