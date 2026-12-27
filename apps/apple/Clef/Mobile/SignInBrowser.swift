#if os(iOS)
import SafariServices
import SwiftUI

struct SignInBrowser: UIViewControllerRepresentable, Identifiable {
    let id = UUID()
    let url: URL
    let cancel: () -> Void

    func makeUIViewController(context: Context) -> SFSafariViewController {
        let browser = SFSafariViewController(url: url)
        browser.dismissButtonStyle = .cancel
        return browser
    }

    func updateUIViewController(_ browser: SFSafariViewController, context: Context) {}
}
#endif
