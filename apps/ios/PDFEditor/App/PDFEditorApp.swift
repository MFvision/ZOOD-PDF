import SwiftUI

/// The app starts here, so that one thing is settled before SwiftUI begins.
///
/// On iOS 26 SwiftUI works out how to compare the values of its views on a
/// quiet background queue, and until that is ready it takes the columns of a
/// `NavigationSplitView` for changed each time it looks at them: the window
/// is laid out again and again, thousands of times, and the iPad does not
/// answer until the background queue has had its turn. On a busy iPad that
/// took from one second to more than a minute as a shared file opened
/// (2026-12-31, bug P34). With this set the comparison is worked out at once,
/// where it is needed. A system that does not know the name ignores it.
@main
enum Main {
    static func main() {
        if !DebugLaunch.trying("async") { setenv("AG_ASYNC_LAYOUTS", "0", 1) }
        PDFEditorApp.main()
    }
}

/// ZOOD PDF (محرر زود PDF). Three kinds of scene: the Library (the first window); a
/// document in a window of its own, opened from the Library on iPad; and
/// documents handed to the app from outside — Files, Mail, Safari, "Open
/// in" — which open in a document scene of their own. All take the chosen
/// language and appearance from Settings.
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
