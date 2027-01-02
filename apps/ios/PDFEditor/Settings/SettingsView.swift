import SwiftUI
import UniformTypeIdentifiers
import WarraqCore

/// Settings: the language and the appearance, applied the moment they are
/// chosen; the scanner's default mode; the OCR languages Vision can read
/// here; the folder in Files or iCloud Drive the Library reads; the app
/// lock; "Delete everything", which deletes; and what this build is.
struct SettingsView: View {
    let library: LibraryModel
    @AppStorage(SettingsKey.language) private var language: AppLanguage = .system
    @AppStorage(SettingsKey.appearance) private var appearance: AppAppearance = .system
    @AppStorage(SettingsKey.theme) private var theme: AppTheme = .standard
    @AppStorage(SettingsKey.appLock) private var appLock = false
    @State private var choosingFolder = false
    @State private var showingOnboarding = false
    @State private var confirmingDelete = false
    @State private var deleting = false
    @State private var lockError: LocalizedStringKey?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    var body: some View {
        AppSheet(title: "Settings") {
            Form {
                interface
                // Tabs or classic, the screen to open on, the app icon.
                StartSettingsSection()
                // The scanner's own settings (part C): the colour mode and
                // the OCR languages this device supports.
                ScanSettingsSection()
                // The notification for files shared to ZOOD PDF.
                ArrivalSettingsSection()
                // On-device AI, the form profile and read aloud (part F).
                AISettingsSection()
                ReadAloudSettingsSection()
                folder
                privacy
                everything
                about
            }
            .accessibilityIdentifier("settings.form")
            .fullScreenCover(isPresented: $showingOnboarding) {
                OnboardingView { showingOnboarding = false }
            }
            .fileImporter(isPresented: $choosingFolder, allowedContentTypes: [.folder]) { result in
                if case let .success(url) = result {
                    library.choose(folder: url)
                }
            }
            .confirmationDialog("Delete everything?", isPresented: $confirmingDelete, titleVisibility: .visible) {
                Button("Delete everything", role: .destructive) {
                    deleting = true
                    Task {
                        await library.deleteEverything()
                        deleting = false
                        dismiss()
                    }
                }
                .accessibilityIdentifier("settings.deleteConfirm")
            } message: {
                Text("Every document in My documents, the copies of cloud files, your signatures, certificates and details, the recents and the settings will be deleted from this device, and you will be signed out of cloud drives. Files in the cloud and in your own folder are not touched.")
            }
            .alert("Cannot turn on the lock", isPresented: Binding(get: { lockError != nil }, set: { if !$0 { lockError = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(lockError ?? "")
            }
            .overlay {
                if deleting {
                    ProgressView("Deleting…")
                        .padding(Space.x6)
                        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
                }
            }
        }
        .sensoryFeedback(.selection, trigger: language)
        .sensoryFeedback(.selection, trigger: appearance)
        .sensoryFeedback(.selection, trigger: theme)
    }

    private var interface: some View {
        Section {
            Picker("Language", selection: $language) {
                ForEach(AppLanguage.allCases) { item in
                    Text(item.title).tag(item)
                }
            }
            .accessibilityIdentifier("settings.language")
            Picker("Appearance", selection: $appearance) {
                ForEach(AppAppearance.allCases) { item in
                    Text(item.title).tag(item)
                }
            }
            .accessibilityIdentifier("settings.appearance")
            Picker("Theme", selection: $theme) {
                ForEach(AppTheme.allCases) { item in
                    Text(item.title).tag(item)
                }
            }
            .accessibilityIdentifier("settings.theme")
            // Near the top, where someone looking for it will find it: the
            // tour is shown once and this is the only way back to it.
            Button {
                showingOnboarding = true
            } label: {
                Label("Show the welcome tour", systemImage: "sparkles")
            }
            .accessibilityIdentifier("settings.onboarding")
        } header: {
            Text("Interface")
        } footer: {
            VStack(alignment: .leading, spacing: Space.x2) {
                Text("The system's own parts — alerts, the file browser — follow the language from the next launch. The Settings app can set it too.")
                // What the chosen theme is, and where it stops: the glass one
                // says so on a system without the system's own glass.
                Text(theme.caption)
                if theme == .glass, !ThemeAvailability.hasLiquidGlass {
                    Text("This device is on an older system, so the glass theme uses the frosted materials.")
                }
                if reduceTransparency {
                    Text("Reduce Transparency is on in the system's settings, so every surface is drawn solid.")
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var folder: some View {
        Section {
            if let chosen = library.chosenFolder {
                LabeledContent("Folder", value: chosen.name)
                Button("Choose another folder…") { choosingFolder = true }
                Button("Stop reading this folder", role: .destructive) {
                    Task { await library.forgetFolder() }
                }
                .accessibilityIdentifier("settings.forgetFolder")
            } else {
                Button("Choose a folder in Files or iCloud Drive…") { choosingFolder = true }
                    .accessibilityIdentifier("settings.chooseFolder")
            }
        } header: {
            Text("Library")
        } footer: {
            Text("The Library reads the PDFs and pictures in the folder you choose, as well as My documents, and searches inside them. The files stay where they are.")
        }
    }

    private var privacy: some View {
        Section {
            Toggle(isOn: Binding(get: { appLock }, set: { on in
                if on, !AppLock.canLock {
                    lockError = "Set up Face ID, Touch ID or a passcode on this device first."
                    return
                }
                appLock = on
            })) {
                Label {
                    if let name = AppLock.biometryName {
                        Text("Lock with \(name)")
                    } else {
                        Text("Lock the app")
                    }
                } icon: {
                    Image(systemName: AppLock.biometryName == "Touch ID" ? "touchid" : "faceid")
                }
            }
            .accessibilityIdentifier("settings.appLock")
        } header: {
            Text("Privacy")
        } footer: {
            if let name = AppLock.biometryName {
                Text("With the lock on, the app asks for \(name) whenever it comes to the front. Nothing leaves this device either way.")
            } else {
                Text("With the lock on, the app asks for the passcode whenever it comes to the front. Nothing leaves this device either way.")
            }
        }
    }

    private var everything: some View {
        Section {
            Button("Delete everything…", role: .destructive) {
                confirmingDelete = true
            }
            .accessibilityIdentifier("settings.deleteEverything")
        } footer: {
            Text("Deletes every document kept by the app, your signatures and details, and its settings.")
        }
    }

    private var about: some View {
        Section("About") {
            // ZOOD's logo, the app's maker, with its clear space round it.
            ZoodLogo(kind: .main, height: 40)
                .frame(maxWidth: .infinity)
                .accessibilityIdentifier("settings.logo")
            LabeledContent("Version", value: Self.appVersion)
            LabeledContent("Core", value: Core.version)
            LabeledContent("Privacy") {
                Text("Nothing leaves this device unless you send it.")
                    .multilineTextAlignment(.trailing)
            }
            if let url = URL(string: UIApplication.openSettingsURLString) {
                Link(destination: url) {
                    Label("Open in the Settings app", systemImage: "arrow.up.forward.app")
                }
            }
        }
    }

    static var appVersion: String {
        let info = Bundle.main.infoDictionary
        let version = info?["CFBundleShortVersionString"] as? String ?? "0"
        let build = info?["CFBundleVersion"] as? String ?? "0"
        return "\(version) (\(build))"
    }
}
