#if os(iOS)
import SafariServices
import SwiftUI

struct LinkBrowser: ViewModifier {
    @Binding var page: URL?

    func body(content: Content) -> some View {
        content
            .environment(\.openURL, OpenURLAction { url in
                guard ["https", "http"].contains(url.scheme?.lowercased() ?? "") else { return .systemAction }

                page = url
                return .handled
            })
            .background {
                if let page { BrowserPresentation(page: page) { self.page = nil }.accessibilityHidden(true) }
            }
    }
}

private struct BrowserPresentation: UIViewControllerRepresentable {
    let page: URL
    let dismissed: () -> Void

    func makeUIViewController(context: Context) -> Source { Source(page: page, dismissed: dismissed) }

    func updateUIViewController(_ controller: Source, context: Context) {}

    static func dismantleUIViewController(_ controller: Source, coordinator: ()) {
        controller.close()
    }

    final class Source: UIViewController, @MainActor SFSafariViewControllerDelegate {
        private let browser: SFSafariViewController
        private let dismissed: () -> Void
        private var presented = false

        fileprivate init(page: URL, dismissed: @escaping () -> Void) {
            browser = SFSafariViewController(url: page)
            self.dismissed = dismissed
            super.init(nibName: nil, bundle: nil)
        }

        required init?(coder: NSCoder) { nil }

        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            guard !presented else { return }

            presented = true
            browser.delegate = self
            present(browser, animated: true)
        }

        func safariViewControllerDidFinish(_ controller: SFSafariViewController) {
            dismissed()
        }

        fileprivate func close() {
            guard browser.presentingViewController != nil, !browser.isBeingDismissed else { return }

            browser.dismiss(animated: true)
        }
    }
}
#endif
