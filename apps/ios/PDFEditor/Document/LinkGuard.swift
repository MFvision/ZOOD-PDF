import PDFKit
import UIKit

/// A link in a PDF goes where the PDF says, and a PDF is not to be trusted:
/// the words on the page can say one address while the link holds another,
/// and a link can name another app instead of a web page. So a tap on a link
/// opens only a web page or an email, and only after the person has seen
/// where it really goes and said yes.
@MainActor
enum LinkGuard {
    static let allowed: Set<String> = ["https", "http", "mailto"]

    static func canOpen(_ url: URL) -> Bool {
        allowed.contains(url.scheme?.lowercased() ?? "")
    }

    /// The address as the question shows it: whole, so nothing hides behind
    /// a long path, but not endless.
    static func shown(_ url: URL) -> String {
        let whole = url.absoluteString
        let text = url.scheme?.lowercased() == "mailto" ? String(whole.dropFirst("mailto:".count)) : whole
        return text.count > 300 ? String(text.prefix(300)) + "…" : text
    }

    static func ask(_ url: URL, from view: UIView) {
        guard canOpen(url), var presenter = view.window?.rootViewController else { return }
        while let over = presenter.presentedViewController, !over.isBeingDismissed { presenter = over }
        // One question at a time.
        guard !(presenter is UIAlertController) else { return }
        let alert = UIAlertController(title: String(localized: "Open this link?"), message: shown(url), preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: String(localized: "Cancel"), style: .cancel))
        alert.addAction(UIAlertAction(title: String(localized: "Open"), style: .default) { _ in
            UIApplication.shared.open(url)
        })
        presenter.present(alert, animated: true)
    }
}
