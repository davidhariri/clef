import SwiftUI

#if os(macOS)
struct ShareSheet: NSViewRepresentable {
    let files: [URL]
    let dismissed: () -> Void

    func makeNSView(context: Context) -> Source { Source(files: files, dismissed: dismissed) }

    func updateNSView(_ view: Source, context: Context) {}

    final class Source: NSView, @MainActor NSSharingServicePickerDelegate {
        private let files: [URL]
        private let dismissed: () -> Void
        private var picker: NSSharingServicePicker?

        fileprivate init(files: [URL], dismissed: @escaping () -> Void) {
            self.files = files
            self.dismissed = dismissed
            super.init(frame: .zero)
        }

        required init?(coder: NSCoder) { nil }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            guard window != nil, picker == nil else { return }

            let picker = NSSharingServicePicker(items: files)
            picker.delegate = self
            self.picker = picker
            Task { picker.show(relativeTo: bounds, of: self, preferredEdge: .minY) }
        }

        func sharingServicePicker(_ picker: NSSharingServicePicker, didChoose service: NSSharingService?) {
            dismissed()
        }
    }
}
#else
struct ShareSheet: UIViewControllerRepresentable {
    let files: [URL]
    let dismissed: () -> Void

    func makeUIViewController(context: Context) -> Source { Source(files: files, dismissed: dismissed) }

    func updateUIViewController(_ controller: Source, context: Context) {}

    final class Source: UIViewController {
        private let files: [URL]
        private let dismissed: () -> Void
        private var presented = false

        fileprivate init(files: [URL], dismissed: @escaping () -> Void) {
            self.files = files
            self.dismissed = dismissed
            super.init(nibName: nil, bundle: nil)
        }

        required init?(coder: NSCoder) { nil }

        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            guard !presented else { return }

            presented = true
            let sheet = UIActivityViewController(activityItems: files, applicationActivities: nil)
            sheet.popoverPresentationController?.sourceView = view
            sheet.completionWithItemsHandler = { [dismissed] _, _, _, _ in dismissed() }
            present(sheet, animated: true)
        }
    }
}
#endif
