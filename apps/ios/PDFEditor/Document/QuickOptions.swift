import PDFKit
import SwiftUI

/// What people do first with a file that was just sent to them. Offered over
/// the file when it opens (`QuickStrip`) and on its row under "Just added".
enum QuickOption: String, CaseIterable, Identifiable, Sendable {
    case sign
    case autofill
    case summarize
    case ask

    var id: String { rawValue }

    var title: LocalizedStringKey {
        switch self {
        case .sign: "Sign"
        case .autofill: "Autofill"
        case .summarize: "Summarize"
        case .ask: "Ask AI"
        }
    }

    var symbol: String {
        switch self {
        case .sign: "signature"
        case .autofill: "rectangle.and.pencil.and.ellipsis"
        case .summarize: "text.justify.leading"
        case .ask: "sparkles"
        }
    }
}

/// The strip over a file that just came in from another app: sign it, fill
/// it, summarize it, ask about it, and keep it when the Library does not have
/// it yet. The cross puts it away for this document.
struct QuickStrip: View {
    let model: DocumentModel
    let run: (QuickOption) -> Void
    /// Nil when the file is in the Library already.
    let add: (() -> Void)?
    let close: () -> Void
    /// Autofill is offered only where there are fields to type in.
    @State private var fillable = false
    @Environment(\.horizontalSizeClass) private var sizeClass

    private var options: [QuickOption] { QuickOption.allCases.filter { $0 != .autofill || fillable } }

    var body: some View {
        HStack(spacing: 0) {
            // All four in sight on an iPhone, where the pictures give way to
            // the words. What still does not fit (large text) is scrolled to.
            // Not `ViewThatFits`: with it the app stopped answering as a
            // shared file opened, on the iPhone and iPad simulators.
            ScrollView(.horizontal, showsIndicators: false) {
                row(icons: sizeClass != .compact)
            }
            Button(action: close) {
                Image(systemName: "xmark")
                    .font(TextStyle.caption)
                    .foregroundStyle(Surface.secondaryLabel)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel(Text("Close"))
            .accessibilityIdentifier("quick.close")
        }
        .padding(.vertical, Space.x1)
        .background(.bar)
        .overlay(alignment: .bottom) { Divider() }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("document.quick")
        // Before the strip is first drawn, not after: Autofill came in a moment
        // later and pushed Summarize away from under the finger.
        .onChange(of: model.revision, initial: true) { fillable = FormAutofill.hasTextFields(model.pdf) }
    }

    private func row(icons: Bool) -> some View {
        HStack(spacing: icons ? Space.x3 : Space.x2) {
            ForEach(options) { option in
                chip(option.title, symbol: icons ? option.symbol : nil) { run(option) }
                    .accessibilityIdentifier("quick.\(option.rawValue)")
            }
            if let add {
                chip("Add to My documents", symbol: icons ? "tray.and.arrow.down" : nil, action: add)
                    .accessibilityIdentifier("document.addToLibrary.strip")
            }
        }
        .padding(.leading, icons ? Space.x5 : Space.x4)
    }

    private func chip(_ title: LocalizedStringKey, symbol: String?, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: Space.x2) {
                if let symbol { Image(systemName: symbol).accessibilityHidden(true) }
                Text(title)
            }
            .font(TextStyle.callout)
            .foregroundStyle(Surface.label)
            .lineLimit(1)
            .fixedSize()
            .padding(.horizontal, Space.x4)
            .frame(minHeight: 36)
            .background(Surface.groupedCell, in: Capsule())
            .overlay(Capsule().strokeBorder(Surface.tertiaryLabel.opacity(0.4)))
            // A finger's height to press, whatever the capsule's.
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.pressable)
    }
}

/// Offered once, with the first shared file: next time, a notification to
/// tap straight after sharing. Settings has the switch.
struct ArrivalNoticeOffer: View {
    let done: () -> Void

    var body: some View {
        RowOrStack(spacing: Space.x3) {
            HStack(spacing: Space.x3) {
                Image(systemName: "bell")
                    .foregroundStyle(Color.accentColor)
                Text("Get a notification to tap when you share a file here?")
                    .themeFont(.callout)
                    .foregroundStyle(Surface.label)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            RowOrStack(spacing: Space.x3) {
                Button("Turn on") {
                    Task {
                        _ = await ArrivalNotice.turnOn()
                        done()
                    }
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.small)
                .fixedSize()
                .frame(minHeight: 44)
                .accessibilityIdentifier("arrival.notice.on")
                Button("Not now", action: done)
                    .font(TextStyle.callout)
                    .fixedSize()
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("arrival.notice.later")
            }
        }
        .padding(.horizontal, Space.x5)
        .background(.bar)
        .overlay(alignment: .bottom) { Divider() }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("arrival.notice")
    }
}

/// Settings › Shared files: the same notification, on or off.
struct ArrivalSettingsSection: View {
    @State private var on = ArrivalNotice.isOn
    @State private var refused = false

    var body: some View {
        Section {
            Toggle(isOn: Binding(get: { on }, set: { wanted in
                on = wanted
                if wanted {
                    Task {
                        on = await ArrivalNotice.turnOn()
                        refused = !on
                    }
                } else {
                    ArrivalNotice.turnOff()
                }
            })) {
                Label("Notify me when I share a file here", systemImage: "bell")
            }
            .accessibilityIdentifier("settings.arrivalNotice")
        } header: {
            Text("Shared files")
        } footer: {
            Text("After you share a file to ZOOD PDF, a notification opens it with one tap. It is made on this device and does not name the file.")
        }
        .alert("Notifications are off", isPresented: $refused) {
            if let url = URL(string: UIApplication.openSettingsURLString) {
                Link("Open in the Settings app", destination: url)
            }
            Button("OK", role: .cancel) {}
        } message: {
            Text("Allow notifications for ZOOD PDF in the Settings app, then turn this on again.")
        }
    }
}
