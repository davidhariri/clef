import SwiftUI

struct PendingAttachments: View {
    let attachments: DraftAttachments
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        if !attachments.files.isEmpty || attachments.preparing {
            ScrollView(.horizontal) {
                HStack(spacing: 0) {
                    ForEach(attachments.files) { file in
                        AttachmentTile(info: file.info, pending: true, local: { file })
                            .frame(width: file.info.isImage ? 74 : 178, height: 74)
                            .padding(.top, 10)
                            .padding(.trailing, 10)
                            .overlay(alignment: .topTrailing) { remove(file) }
                    }

                    if attachments.preparing {
                        ProgressView()
                            .frame(width: 74, height: 74)
                            .background(.quaternary, in: RoundedRectangle(cornerRadius: 15))
                            .padding(.top, 10)
                            .accessibilityLabel("Preparing attachments")
                    }
                }
                .padding(.horizontal, 10)
            }
            .scrollIndicators(.hidden)
            .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            .defaultScrollAnchor(.trailing, for: .sizeChanges)
        }
    }

    private func remove(_ file: MessageAttachment) -> some View {
        Button {
            withAnimation(reduceMotion ? nil : .smooth(duration: 0.22)) { attachments.remove(file) }
        } label: {
            Image(systemName: "xmark.circle.fill")
                .font(.system(size: 23, weight: .medium))
                .foregroundStyle(.white, .black.opacity(0.8))
                .background(.white, in: Circle())
                .padding(3)
                .frame(width: 44, height: 44, alignment: .topTrailing)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Remove \(file.name)")
    }
}

struct TranscriptAttachments: View {
    let message: Snapshot.Message
    let items: [AttachmentInfo]
    let draft: MessageDraft
    let api: ChatAPI?

    var body: some View {
        let count = min(items.count, AttachmentInfo.maxCount)
        let columns = count > 1 ? 2 : 1
        let width: CGFloat = count > 1 ? 134 : items.first?.isImage == true ? 194 : 224

        VStack(alignment: message.role == "user" ? .trailing : .leading, spacing: 5) {
            ForEach(0..<((count + columns - 1) / columns), id: \.self) { row in
                let start = row * columns
                HStack(spacing: 5) {
                    ForEach(start..<min(start + columns, count), id: \.self) { index in
                        tile(index: index)
                            .frame(maxWidth: width)
                            .frame(height: count > 1 ? 120 : items[index].isImage ? 194 : 68)
                    }
                }
            }
        }
    }

    private func tile(index: Int) -> some View {
        let info = items[index]
        let pending = draft.pending.first { $0.key.uuidString == message.requestId }?.input.attachments

        return AttachmentTile(info: info, pending: false, connected: api != nil, compact: items.count > 1) {
            let file = pending?.dropFirst(index).first ?? draft.attachments.cached(message, index: index)
            return file?.info == info ? file : nil
        } load: {
            guard let api, pending == nil else { throw ChatError.unavailable }

            let result = try await api.attachment(entry: message.id, index: index, info: info)
            try Task.checkCancellation()
            draft.attachments.cache(result, message: message, index: index)
            return result
        }
    }
}

private struct AttachmentTile: View {
    let info: AttachmentInfo
    let pending: Bool
    var connected = false
    var compact = false
    let local: @MainActor () -> MessageAttachment?
    var load: (@MainActor () async throws -> MessageAttachment)? = nil
    @State private var preview = false
    @State private var thumbnail: UIImage?
    @State private var visible = false

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: pending ? 15 : 19, style: .continuous)

        Button { preview = true } label: {
            ZStack {
                Color(.secondarySystemFill)
                if let image = local()?.thumbnail ?? thumbnail {
                    GeometryReader { geometry in
                        Image(uiImage: image)
                            .resizable()
                            .scaledToFill()
                            .frame(width: geometry.size.width, height: geometry.size.height)
                    }
                } else {
                    label
                }
            }
            .clipShape(shape)
            .overlay(shape.strokeBorder(.primary.opacity(0.06)))
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Preview \(info.name), \(size)")
        .onScrollVisibilityChange(threshold: 0.1) { visible = $0 }
        .task(id: visible && connected && !preview) {
            guard visible, connected, !preview, info.isImage, local() == nil, thumbnail == nil, let load else { return }
            do {
                try await Task.sleep(for: .milliseconds(180))
                thumbnail = try await load().thumbnail
            } catch {
                return
            }
        }
        .onDisappear { thumbnail = nil }
        .sheet(isPresented: $preview) {
            AttachmentPreview(name: info.name) {
                if let file = local() { return file }
                guard let load else { throw AttachmentError.unreadable }
                let result = try await load()
                thumbnail = result.thumbnail
                return result
            }
        }
    }

    private var size: String {
        info.size.formatted(.byteCount(style: .file))
    }

    private var label: some View {
        let stacked = compact || info.isImage
        let layout = stacked ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))

        return layout {
            Image(systemName: info.isImage ? "photo" : "doc.text.fill")
                .font(.title2)
                .foregroundStyle(Color.accentColor)

            VStack(alignment: stacked ? .center : .leading, spacing: 3) {
                Text(verbatim: info.name)
                    .font(.subheadline.weight(.medium))
                    .truncationMode(.middle)
                Text(size)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: stacked ? .center : .leading)
        }
        .lineLimit(1)
        .minimumScaleFactor(0.8)
        .padding(.horizontal, 12)
    }
}

private struct AttachmentPreview: View {
    let name: String
    let load: @MainActor () async throws -> MessageAttachment
    @Environment(\.dismiss) private var dismiss
    @State private var image: UIImage?
    @State private var text: String?
    @State private var failed = false
    @State private var attempt = 0

    var body: some View {
        NavigationStack {
            Group {
                if let image {
                    ZoomablePhoto(image: image)
                } else if let text {
                    ScrollView {
                        Text(verbatim: text)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .textSelection(.enabled)
                            .padding()
                    }
                } else if failed {
                    ContentUnavailableView {
                        Label("Couldn’t open attachment", systemImage: "doc.badge.ellipsis")
                    } actions: {
                        Button("Try Again") { attempt += 1 }
                    }
                } else {
                    ProgressView("Opening attachment…")
                }
            }
            .navigationTitle(name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .task(id: attempt) {
                failed = false
                do {
                    let file = try await load()
                    if file.info.isImage {
                        image = try await AttachmentProcessor.shared.preview(file)
                    } else {
                        text = String(decoding: file.data, as: UTF8.self)
                    }
                } catch {
                    if !Task.isCancelled { failed = true }
                }
            }
        }
    }
}

private struct ZoomablePhoto: UIViewRepresentable {
    let image: UIImage

    func makeUIView(context: Context) -> PhotoScrollView {
        PhotoScrollView(image: image)
    }

    func updateUIView(_ view: PhotoScrollView, context: Context) {}

    final class PhotoScrollView: UIScrollView, UIScrollViewDelegate {
        let photo: UIImageView

        init(image: UIImage) {
            photo = UIImageView(image: image)
            super.init(frame: .zero)
            photo.contentMode = .scaleAspectFit
            photo.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            photo.frame = bounds
            addSubview(photo)
            maximumZoomScale = 5
            delegate = self
        }

        required init?(coder: NSCoder) { nil }

        func viewForZooming(in scrollView: UIScrollView) -> UIView? { photo }
    }
}
