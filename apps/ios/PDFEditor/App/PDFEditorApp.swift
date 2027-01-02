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
/// Up to iOS 26 only. On iOS 27.2 the window settles by itself: 18 starts
/// without this, on an iPad, a Pro Max on its side and an iPhone Duo, laid it
/// out 49 times at most, where iOS 26 did it up to 10,582 times. And there it
/// made every start two to three seconds longer (GitHub's Mac, 2027-01-02).
///
/// On every device. It was for iPads alone until 2027-01-02, on the ground that
/// an iPhone has no columns: iPhone Duo unfolded has them, and so has a Plus or
/// a Pro Max on its side, and neither can be known here. A phone may be
/// unfolded or turned at any time, and this can be set only once.
///
/// Apple does not document the name; a system that does not know it ignores
/// it. If it ever has to go, the other way is a `UISplitViewController` of our
/// own in place of the split view.
@main
enum Main {
    static func main() {
        var asSystemHasIt = false
        if #available(iOS 27, *) { asSystemHasIt = true }
        #if DEBUG
        // With and without it, to see which of the two an iOS needs (ArrivalsUITests).
        if CommandLine.arguments.contains("-warraqLayoutRepair") { asSystemHasIt = false }
        if CommandLine.arguments.contains("-warraqNoLayoutRepair") { asSystemHasIt = true }
        #endif
        if !asSystemHasIt { setenv("AG_ASYNC_LAYOUTS", "0", 1) }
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
