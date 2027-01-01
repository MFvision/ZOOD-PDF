import SwiftUI

/// The app starts here, so that one thing is settled before SwiftUI begins.
///
/// SwiftUI works out on a quiet background queue how to compare the values
/// of its views. Until that is ready it takes the columns of a
/// `NavigationSplitView` for changed each time it looks at them, lays the
/// window out again, and leaves the background queue no time on a busy iPad:
/// thousands of layouts, one second to more than a minute without an answer
/// as a shared file opened (bug P34, 2026-12-31). An empty split view does it
/// too, and other apps have met it. With this set the comparing is worked out
/// at once, where it is needed.
///
/// Only on an iPad: an iPhone has no columns, and its start would take longer
/// for nothing. Apple does not document the name; a system that does not know
/// it ignores it. If it ever has to go, the other way is a
/// `UISplitViewController` of our own in place of the split view.
@main
enum Main {
    static func main() {
        if UIDevice.current.userInterfaceIdiom == .pad { setenv("AG_ASYNC_LAYOUTS", "0", 1) }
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
        // The app lock, over every window there will be (Settings/AppLock.swift).
        AppLock.shared.start()
        #if DEBUG && targetEnvironment(simulator)
        MainPulse.start()
        #endif
        DebugLaunch.watchHoldups()
    }

    var body: some Scene {
        WindowGroup(id: "library") {
            LibraryShell()
                .appEnvironment()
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
            DocumentCommands()
        }
    }
}
