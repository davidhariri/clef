import SwiftUI

struct WebPicture: Decodable, Equatable, Sendable {
    static let limit = 8 * 1024 * 1024

    let type: String
    let width: Int
    let height: Int
    let source: String

    var url: URL? { URL(string: source) }

    var shape: CGFloat { min(3, max(0.45, CGFloat(max(1, width)) / CGFloat(max(1, height)))) }

    var displayWidth: CGFloat {
        let natural = max(CGFloat(width) / 2, min(160, CGFloat(width)))
        return max(64, min(natural, 340 * shape))
    }
}

struct MessagePicture: View {
    let message: Snapshot.Message
    let picture: WebPicture
    let draft: MessageDraft
    let api: ChatAPI?
    @Environment(\.accessibilityPlayAnimatedImages) private var playsAnimatedImages
    @State private var file: MessageAttachment?
    @State private var playback = PicturePlayback()
    @State private var presenting = false
    @State private var visible = false
    @State private var failed = false

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: bubbleRadius, style: .continuous)
        let file = file ?? draft.attachments.cached(message, index: 0)
        let still = playback.frame ?? file?.thumbnail

        Button { presenting = true } label: {
            Color(.secondarySystemFill)
                .aspectRatio(picture.shape, contentMode: .fit)
                .overlay {
                    ZStack {
                        #if os(iOS)
                        if presenting {
                            PhotoPresentation(thumbnail: still, radius: bubbleRadius, playback: playback, load: load) { presenting = false }
                        } else {
                            content(still)
                        }
                        #else
                        content(still)
                        #endif
                    }
                    .animation(.easeOut(duration: 0.25), value: still == nil)
                }
                .clipShape(shape)
                .overlay(shape.strokeBorder(.primary.opacity(0.06)))
                .contentShape(shape)
        }
        .buttonStyle(AttachmentPress())
        .frame(maxWidth: picture.displayWidth)
        .accessibilityLabel(["Picture", picture.url?.host()].compactMap { $0 }.joined(separator: " from "))
        .accessibilityValue(still == nil ? (failed ? "Couldn’t load" : "Loading") : "")
        #if os(macOS)
        .modifier(QuickLookPresentation(presenting: $presenting, load: load))
        .help(picture.url?.host() ?? "")
        #else
        .accessibilityHint("Opens full screen")
        #endif
        .onScrollVisibilityChange(threshold: 0.05) { visible = $0 }
        .task(id: visible && api != nil && !presenting) {
            guard visible, api != nil, !presenting, self.file == nil else { return }
            failed = false
            do {
                _ = try await load()
            } catch {
                if !Task.isCancelled { failed = true }
            }
        }
        .task(id: visible && !presenting && playsAnimatedImages && self.file != nil) {
            guard visible, !presenting, playsAnimatedImages, let file = self.file else { return }
            await playback.play(file)
        }
        .onDisappear {
            guard !presenting else { return }
            self.file = nil
            playback.frame = nil
        }
    }

    @ViewBuilder
    private func content(_ still: CGImage?) -> some View {
        if let still {
            Image(decorative: still, scale: 1)
                .resizable()
                .scaledToFill()
        } else if failed {
            ViewThatFits {
                VStack(spacing: 6) {
                    Image(systemName: "photo").font(.title2)
                    Text("Couldn’t load").font(.footnote).fixedSize()
                }
                Image(systemName: "photo").font(.title2)
            }
            .foregroundStyle(.secondary)
        } else {
            PictureShimmer(active: visible && api != nil)
        }
    }

    private func load() async throws -> MessageAttachment {
        if let file { return file }
        if let cached = draft.attachments.cached(message, index: 0) {
            file = cached
            return cached
        }
        guard let api else { throw ChatError.unavailable }

        let result = try await api.picture(entry: message.id, info: picture)
        try Task.checkCancellation()
        draft.attachments.cache(result, message: message, index: 0)
        file = result
        return result
    }
}
