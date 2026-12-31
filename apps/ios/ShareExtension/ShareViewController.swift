import SwiftUI
import UIKit
import UniformTypeIdentifiers
import WarraqCore

/// "Save to ZOOD PDF" in the share sheet: every PDF shared is copied into
/// the shared container's Inbox, and every picture becomes a page of one
/// new PDF there (the core's `create.images`); the app takes the Inbox
/// into its own Documents folder and its Library the next time it is in
/// front, and opens it. The extension cannot open the app itself: Apple
/// supports that from Today and iMessage extensions only. Nothing leaves
/// the device.
final class ShareViewController: UIViewController {
    private let state = ShareState()

    override func viewDidLoad() {
        super.viewDidLoad()
        let host = UIHostingController(rootView: ShareView(state: state) { [weak self] in
            self?.extensionContext?.completeRequest(returningItems: nil)
        })
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)

        let providers = (extensionContext?.inputItems as? [NSExtensionItem])?
            .flatMap { $0.attachments ?? [] } ?? []
        Task { await state.save(providers) }
    }
}

@MainActor @Observable
final class ShareState {
    enum Phase: Equatable {
        case saving
        /// What was taken, and what was not.
        case saved(ShareIntake.Taken)
        /// The system's description of what went wrong, or one of the
        /// extension's own messages (a key of its String Catalog).
        case failed(LocalizedStringKey)
    }

    var phase: Phase = .saving

    /// The largest side a picture is kept at before it becomes a page.
    private static let maxPixels = 2200

    func save(_ providers: [NSItemProvider]) async {
        let taken = await ShareIntake.take(
            providers, into: AppGroup.ensure(AppGroup.inboxURL),
            // A file name is a String, so this one is localized as one.
            picturesName: String(localized: "Pictures \(Date.now.formatted(date: .abbreviated, time: .shortened))"),
            read: { data, pages, bytes in
                await PicturePages.reading(data, maxPixels: ShareState.maxPixels, room: .init(pages: pages, bytes: bytes))
                    .map { ShareIntake.Pages(pages: $0.pages, unreadable: $0.unreadable, over: $0.over) }
            },
            makePDF: { try? await PicturePages.pdf(of: $0) })
        if taken.saved > 0 {
            phase = .saved(taken)
            await ArrivalNotice.post(title: String(localized: "Saved to ZOOD PDF"),
                                     body: String(localized: "Tap to open what you shared."))
        } else if let problem = taken.problem {
            phase = .failed(LocalizedStringKey(problem))
        } else {
            phase = .failed("Nothing shared was a PDF or a picture that can be read.")
        }
    }
}

struct ShareView: View {
    let state: ShareState
    let done: () -> Void

    var body: some View {
        NavigationStack {
            VStack(spacing: 16) {
                switch state.phase {
                case .saving:
                    ProgressView()
                    Text("Saving…").font(.headline)
                case let .saved(taken):
                    Image(systemName: "checkmark.circle.fill")
                        .font(.system(size: 44))
                        .foregroundStyle(.green)
                    Text("Saved to ZOOD PDF").font(.headline)
                    Text("\(taken.saved) files saved. Open ZOOD PDF to read them.")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                    // What is not in the app is said here, while the person
                    // still has it in front of them.
                    Group {
                        if taken.unreadable > 0 {
                            Text("\(taken.unreadable) could not be read as a PDF or a picture and were not saved.")
                        }
                        if taken.over > 0 {
                            Text("\(taken.over) pages were too many for one go. Share them again in smaller groups.")
                        }
                    }
                    .font(.subheadline)
                    .multilineTextAlignment(.center)
                case let .failed(message):
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 44))
                        .foregroundStyle(.red)
                    Text("Could not save").font(.headline)
                    Text(message).font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
                }
            }
            .padding(32)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .navigationTitle(Text("ZOOD PDF"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", action: done)
                        .disabled(state.phase == .saving)
                }
            }
        }
    }
}
