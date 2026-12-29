import SwiftUI

struct RichReplyView: View {
    let reply: RichReply
    let draft: MessageDraft
    let message: Snapshot.Message
    let latest: Bool
    let shared: Bool
    let api: ChatAPI?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !reply.links.isEmpty {
                ReplyLinks(links: reply.links, message: message, draft: draft, api: api)
            }

            if latest, !reply.options.isEmpty {
                ReplyOptions(options: reply.options, replyTo: shared ? message.id : nil, draft: draft, api: api)
                    .padding(.trailing, bubbleGutter)
            }
        }
    }
}

private struct ReplyOptions: View {
    let options: [String]
    let replyTo: String?
    let draft: MessageDraft
    let api: ChatAPI?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(spacing: 0) {
            ForEach(Array(zip(["A", "B", "C", "D"], options)), id: \.1) { letter, option in
                choice(option, letter: letter)
            }
        }
        .padding(6)
        .disabled(api == nil || draft.composing || !draft.text.isEmpty)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: draft.text.isEmpty)
        .frame(maxWidth: 380)
        .modifier(MessageCard())
    }

    private func choice(_ option: String, letter: String) -> some View {
        Button {
            guard let api else { return }
            withAnimation(reduceMotion ? nil : .messageMovement) {
                try? draft.send(option: option, replyTo: replyTo, to: api)
            }
        } label: {
            HStack(spacing: 10) {
                MessageCardTile(content: Text(verbatim: letter))
                Text(verbatim: option)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
            }
            .padding(8)
            .frame(minHeight: targetSize)
            .contentShape(Rectangle())
        }
        .buttonStyle(ChoiceButtonStyle())
        .accessibilityLabel(option)
        .accessibilityHint("Sends this answer")
    }
}

private struct ChoiceButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(enabled ? 1 : 0.5)
            .background(
                Color.incomingBubble.opacity(configuration.isPressed ? 1 : 0),
                in: RoundedRectangle(cornerRadius: 14, style: .continuous)
            )
    }
}

private struct ReplyLinks: View {
    let links: [RichReply.Link]
    let message: Snapshot.Message
    let draft: MessageDraft
    let api: ChatAPI?
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.openURL) private var openURL

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(Array(links.enumerated()), id: \.element.url) { index, link in
                    VStack(spacing: 0) {
                        if let picture = link.picture {
                            ReplyPicture(message: message, index: index, picture: picture, shape: pictureShape,
                                         draft: draft, api: api)
                        } else if links.contains(where: { $0.picture != nil }) {
                            Image(systemName: "link").font(.title2).foregroundStyle(.tertiary)
                                .accessibilityHidden(true)
                                .frame(maxWidth: .infinity, maxHeight: .infinity)
                                .modifier(ReplyPictureFrame(shape: pictureShape))
                        }
                        destination(link)
                    }
                    .modifier(MessageCard())
                    #if os(iOS)
                    .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: bubbleRadius, style: .continuous))
                    .modifier(LinkMenu(url: link.url))
                    #endif
                    .containerRelativeFrame(.horizontal) { width, _ in
                        if links.count == 1 { return min(380, width - bubbleGutter) }
                        return min(textSize.isAccessibilitySize ? 380 : 260, width * 0.84)
                    }
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            .scrollTargetLayout()
        }
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        .scrollTargetBehavior(.viewAligned)
        .contentMargins(.horizontal, transcriptMargin, for: .scrollContent)
        .padding(.horizontal, -transcriptMargin)
    }

    private var pictureShape: CGFloat {
        min(16 / 9, max(1, links.compactMap(\.picture?.shape).min() ?? 1))
    }

    private func destination(_ link: RichReply.Link) -> some View {
        Button {
            openURL(link.url)
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: link.title)
                    .font(.subheadline.weight(.semibold))
                Text(verbatim: link.description)
                    .font(.footnote)
                    .foregroundStyle(Color.quiet)
                Spacer(minLength: 8)
                HStack {
                    Text(verbatim: link.host.replacingOccurrences(of: ".", with: ".\u{200B}"))
                        .accessibilityLabel(link.host)
                    Spacer(minLength: 0)
                    Image(systemName: "arrow.up.right")
                        .accessibilityHidden(true)
                }
                .font(.caption.weight(.medium))
                .foregroundStyle(Color.quiet)
            }
            .multilineTextAlignment(.leading)
            .padding(14)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .contentShape(Rectangle())
        }
        .buttonStyle(MessageCardButtonStyle())
        .accessibilityRemoveTraits(.isButton)
        .accessibilityAddTraits(.isLink)
        .accessibilityHint("Opens the page")
    }
}

private struct ReplyPictureFrame: ViewModifier {
    let shape: CGFloat

    func body(content: Content) -> some View {
        Color.incomingBubble
            .aspectRatio(shape, contentMode: .fit)
            .frame(maxWidth: .infinity)
            .fixedSize(horizontal: false, vertical: true)
            .overlay { content }
            .clipped()
            .contentShape(Rectangle())
    }
}

private struct ReplyPicture: View {
    let message: Snapshot.Message
    let index: Int
    let picture: WebPicture
    let shape: CGFloat
    let draft: MessageDraft
    let api: ChatAPI?
    @State private var file: MessageAttachment?
    @State private var presenting = false
    @State private var visible = false
    @State private var failed = false

    var body: some View {
        let file = file ?? draft.attachments.cached(message, index: cacheIndex)

        Button { presenting = true } label: {
            ZStack {
                #if os(iOS)
                if presenting {
                    PhotoPresentation(thumbnail: file?.thumbnail, radius: 0, load: load) { presenting = false }
                } else {
                    content(file?.thumbnail)
                }
                #else
                content(file?.thumbnail)
                #endif
            }
            .animation(.easeOut(duration: 0.25), value: file == nil)
            .modifier(ReplyPictureFrame(shape: shape))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(["Picture", picture.url?.host()].compactMap { $0 }.joined(separator: " from "))
        .accessibilityValue(file == nil ? (failed ? "Couldn’t load" : "Loading") : "")
        #if os(macOS)
        .modifier(QuickLookPresentation(presenting: $presenting, load: load))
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
        .onDisappear {
            if !presenting { self.file = nil }
        }
    }

    private var cacheIndex: Int { index + 1 }

    @ViewBuilder
    private func content(_ still: CGImage?) -> some View {
        if let still {
            Image(decorative: still, scale: 1)
                .resizable()
                .scaledToFill()
        } else if failed {
            Image(systemName: "photo").font(.title2).foregroundStyle(Color.quiet)
        } else {
            PictureShimmer(active: visible && api != nil)
        }
    }

    private func load() async throws -> MessageAttachment {
        if let file = file ?? draft.attachments.cached(message, index: cacheIndex) {
            self.file = file
            return file
        }
        guard let api else { throw ChatError.unavailable }

        let result = try await api.picture(entry: message.id, link: index, info: picture)
        try Task.checkCancellation()
        draft.attachments.cache(result, message: message, index: cacheIndex)
        file = result
        return result
    }
}
