#if os(iOS)
import AVFoundation
import SwiftUI

struct PhotoPresentation: UIViewControllerRepresentable {
    let thumbnail: CGImage?
    let radius: CGFloat
    var playback: PicturePlayback? = nil
    let load: @MainActor () async throws -> MessageAttachment
    let dismissed: () -> Void

    func makeUIViewController(context: Context) -> Source {
        let source = Source(preview: PhotoPreview(thumbnail: thumbnail, playback: playback, load: load), dismissed: dismissed)
        source.view.layer.cornerRadius = radius
        source.view.layer.cornerCurve = .continuous
        return source
    }

    func updateUIViewController(_ controller: Source, context: Context) {
        (controller.view as? UIImageView)?.image = thumbnail.map(UIImage.init(cgImage:))
    }

    final class Source: UIViewController {
        private let preview: PhotoPreview
        private let dismissed: () -> Void
        private var presented = false
        private weak var editor: UITextView?

        fileprivate init(preview: PhotoPreview, dismissed: @escaping () -> Void) {
            self.preview = preview
            self.dismissed = dismissed
            super.init(nibName: nil, bundle: nil)
        }

        required init?(coder: NSCoder) { nil }

        override func loadView() {
            let source = UIImageView(image: preview.thumbnail.map(UIImage.init(cgImage:)))
            source.contentMode = .scaleAspectFill
            source.clipsToBounds = true
            view = source
        }

        private func focusedEditor(in view: UIView) -> UITextView? {
            if view.isFirstResponder { return view as? UITextView }
            for child in view.subviews {
                if let editor = focusedEditor(in: child) { return editor }
            }
            return nil
        }

        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            guard !presented else {
                if let editor, editor.window === view.window, view.window != nil {
                    editor.becomeFirstResponder()
                }
                dismissed()
                return
            }

            presented = true
            if let window = view.window { editor = focusedEditor(in: window) }
            let viewer = UIHostingController(rootView: preview)
            viewer.view.backgroundColor = .black
            viewer.overrideUserInterfaceStyle = .dark
            viewer.modalPresentationStyle = .fullScreen
            let options = UIViewController.Transition.ZoomOptions()
            options.dimmingColor = .black
            if let thumbnail = preview.thumbnail {
                let size = CGSize(width: thumbnail.width, height: thumbnail.height)
                options.alignmentRectProvider = { context in
                    let image = AVMakeRect(aspectRatio: size, insideRect: context.zoomedViewController.view.bounds)
                    return AVMakeRect(aspectRatio: context.sourceView.bounds.size, insideRect: image)
                }
            }
            viewer.preferredTransition = .zoom(options: options) { [weak self] _ in self?.view }
            present(viewer, animated: true)
        }
    }
}

private struct PhotoPreview: View {
    let thumbnail: CGImage?
    let playback: PicturePlayback?
    let load: @MainActor () async throws -> MessageAttachment
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var image: CGImage?
    @State private var original: URL?
    @State private var source: URL?
    @State private var page: URL?
    @State private var showControls = true
    @State private var failed = false
    @State private var attempt = 0

    var body: some View {
        ZStack {
            if failed {
                ContentUnavailableView {
                    Label("Couldn’t open photo", systemImage: "photo")
                } actions: {
                    Button("Try Again") { attempt += 1 }
                }
            } else if let photo = playback?.frame ?? image ?? thumbnail {
                ZoomablePhoto(image: photo) {
                    guard !UIAccessibility.isVoiceOverRunning else { return }
                    withAnimation(reduceMotion ? nil : .easeOut(duration: 0.18)) {
                        showControls.toggle()
                    }
                }
                .ignoresSafeArea()
            } else {
                ProgressView().accessibilityLabel("Opening photo")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .overlay(alignment: .top) {
            if showControls || failed {
                HStack {
                    Button { dismiss() } label: {
                        control("xmark", label: "Close")
                    }
                    Spacer()
                    if let image {
                        let item = Image(decorative: image, scale: 1)
                        if let original {
                            ShareLink(item: original, preview: SharePreview("Picture", image: item)) {
                                control("square.and.arrow.up", label: "Share picture")
                            }
                        } else {
                            ShareLink(item: item, preview: SharePreview("Photo", image: item)) {
                                control("square.and.arrow.up", label: "Share photo")
                            }
                        }
                    }
                }
                .buttonStyle(.plain)
                .padding(.horizontal, 16)
                .padding(.top, 6)
                .transition(.opacity)
            }
        }
        .overlay(alignment: .bottom) {
            if showControls, !failed, let source, let host = source.host() {
                Link(destination: source) {
                    Text(verbatim: host)
                        .font(.footnote)
                        .foregroundStyle(.white.opacity(0.7))
                        .lineLimit(1)
                        .padding(.horizontal, 16)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityHint("Opens the page")
                .modifier(LinkMenu(url: source))
                .transition(.opacity)
            }
        }
        .modifier(LinkBrowser(page: $page))
        .statusBarHidden(!showControls && !failed)
        .accessibilityAction(.escape) { dismiss() }
        .task(id: attempt) {
            guard image == nil else { return }
            failed = false
            do {
                let file = try await load()
                let fullSize = try await AttachmentProcessor.shared.preview(file)
                try Task.checkCancellation()
                if let page = file.source {
                    original = try? await AttachmentProcessor.shared.export(file)
                    source = page
                }
                image = fullSize
                await playback?.play(file)
            } catch {
                if !Task.isCancelled { failed = true }
            }
        }
    }

    private func control(_ icon: String, label: String) -> some View {
        Image(systemName: icon)
            .font(.system(size: 18, weight: .medium))
            .frame(width: 44, height: 44)
            .modifier(GlassCircle())
            .contentShape(Circle())
            .accessibilityLabel(Text(label))
    }
}

private struct ZoomablePhoto: UIViewRepresentable {
    let image: CGImage
    let toggleControls: () -> Void

    func makeUIView(context: Context) -> PhotoScrollView {
        PhotoScrollView(image: image, toggleControls: toggleControls)
    }

    func updateUIView(_ view: PhotoScrollView, context: Context) {
        if view.photo.image?.cgImage !== image { view.photo.image = UIImage(cgImage: image) }
    }

    final class PhotoScrollView: UIScrollView, UIScrollViewDelegate {
        let photo: UIImageView
        let toggleControls: () -> Void
        private var viewport: CGSize = .zero

        init(image: CGImage, toggleControls: @escaping () -> Void) {
            photo = UIImageView(image: UIImage(cgImage: image))
            self.toggleControls = toggleControls
            super.init(frame: .zero)
            photo.contentMode = .scaleAspectFit
            photo.isAccessibilityElement = true
            photo.accessibilityLabel = "Photo"
            addSubview(photo)
            maximumZoomScale = 5
            contentInsetAdjustmentBehavior = .never
            showsVerticalScrollIndicator = false
            showsHorizontalScrollIndicator = false
            delegate = self

            let tap = UITapGestureRecognizer(target: self, action: #selector(toggle))
            let doubleTap = UITapGestureRecognizer(target: self, action: #selector(magnify))
            doubleTap.numberOfTapsRequired = 2
            tap.require(toFail: doubleTap)
            addGestureRecognizer(tap)
            addGestureRecognizer(doubleTap)
        }

        required init?(coder: NSCoder) { nil }

        override func layoutSubviews() {
            super.layoutSubviews()
            guard viewport != bounds.size, !bounds.isEmpty, let size = photo.image?.size else { return }
            viewport = bounds.size
            zoomScale = 1
            let scale = min(viewport.width / size.width, viewport.height / size.height)
            photo.frame = CGRect(x: 0, y: 0, width: size.width * scale, height: size.height * scale)
            contentSize = photo.bounds.size
            centerPhoto()
        }

        private func centerPhoto() {
            photo.center = CGPoint(x: max(contentSize.width, viewport.width) / 2,
                                   y: max(contentSize.height, viewport.height) / 2)
        }

        @objc private func toggle() { toggleControls() }

        @objc private func magnify(_ gesture: UITapGestureRecognizer) {
            let animate = !UIAccessibility.isReduceMotionEnabled
            guard zoomScale == minimumZoomScale else {
                setZoomScale(minimumZoomScale, animated: animate)
                return
            }

            var point = gesture.location(in: photo)
            if !photo.bounds.contains(point) { point = CGPoint(x: photo.bounds.midX, y: photo.bounds.midY) }
            let size = CGSize(width: bounds.width / 3, height: bounds.height / 3)
            zoom(to: CGRect(x: point.x - size.width / 2, y: point.y - size.height / 2,
                            width: size.width, height: size.height), animated: animate)
        }

        func scrollViewDidZoom(_ scrollView: UIScrollView) { centerPhoto() }

        func viewForZooming(in scrollView: UIScrollView) -> UIView? { photo }
    }
}
#endif
