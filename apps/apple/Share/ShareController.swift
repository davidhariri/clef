import Intents
import SwiftUI

final class ShareController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        NavigationTitles.style()

        let items = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
        let suggested = (extensionContext?.intent as? INSendMessageIntent)?.conversationIdentifier
        let view = ShareView(draft: ShareDraft(items: items, suggested: suggested)) { [weak self] sent in
            self?.finish(sent: sent)
        }
        let host = UIHostingController(rootView: view.homewardStyle())
        addChild(host)
        host.view.frame = self.view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        self.view.addSubview(host.view)
        host.didMove(toParent: self)
    }

    private func finish(sent: Bool) {
        if sent {
            extensionContext?.completeRequest(returningItems: nil)
        } else {
            extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
        }
    }
}
