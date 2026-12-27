import SwiftUI

struct RichReplyView: View {
    let reply: RichReply
    let draft: MessageDraft
    let message: Snapshot.Message
    let tint: ChatTint
    let api: ChatAPI?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !reply.links.isEmpty {
                ReplyLinks(links: reply.links, entry: message.id, api: api)
            }

            if !reply.options.isEmpty {
                ReplyOptions(options: reply.options, draft: draft, question: message.interim == true ? message.id : nil, tint: tint)
                    .padding(.trailing, bubbleGutter)
            }
        }
    }
}

private struct ReplyOptions: View {
    let options: [String]
    let draft: MessageDraft
    let question: String?
    let tint: ChatTint
    @Environment(\.accessibilityDifferentiateWithoutColor) private var differentiateWithoutColor
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var selection: Selection?

    private struct Selection {
        let original: String
        let option: String

        var text: String {
            original + (original.isEmpty || original.last?.isWhitespace == true ? "" : " ") + option
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            ForEach(Array(zip(["A", "B", "C", "D"], options)), id: \.1) { letter, option in
                choice(option, letter: letter, selected: selection?.option == option)
            }
        }
        .padding(6)
        .disabled(draft.composing)
        .frame(maxWidth: 380)
        .modifier(MessageCard())
        .onChange(of: selection == nil ? nil : draft.text) { _, text in
            if let text, selection?.text != text { selection = nil }
        }
    }

    private func choice(_ option: String, letter: String, selected: Bool) -> some View {
        Button {
            let current = selection?.text == draft.text ? selection : nil
            let original = current?.original ?? draft.text
            let next = current?.option == option ? nil : Selection(original: original, option: option)
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.18)) {
                selection = next
                draft.setChoice(next?.text ?? original, after: original, question: question)
            }
        } label: {
            HStack(spacing: 10) {
                MessageCardTile(
                    content: selected && differentiateWithoutColor ? Text(Image(systemName: "checkmark")) : Text(verbatim: letter),
                    fill: selected ? tint.color : Color(.tertiarySystemFill),
                    foreground: selected ? tint.foreground : .secondary
                )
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
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityHint(selected ? "Remove from message" : "Add to message without sending")
    }
}

private struct ChoiceButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(enabled ? 1 : 0.5)
            .background(
                Color(.tertiarySystemFill).opacity(configuration.isPressed ? 1 : 0),
                in: RoundedRectangle(cornerRadius: 14, style: .continuous)
            )
    }
}

private struct ReplyLinks: View {
    let links: [RichReply.Link]
    let entry: String
    let api: ChatAPI?
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.openURL) private var openURL

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(Array(links.enumerated()), id: \.element.url) { index, link in
                    VStack(spacing: 0) {
                        if let host = link.photoHost {
                            ReplyPhoto(entry: entry, index: index, host: host, api: api)
                                .id(link.imageUrl)
                        }
                        destination(link)
                    }
                    .modifier(MessageCard())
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

    private func destination(_ link: RichReply.Link) -> some View {
        Button {
            openURL(link.url)
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: link.title)
                    .font(.subheadline.weight(.semibold))
                Text(verbatim: link.description)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                Spacer(minLength: 8)
                HStack {
                    Text(verbatim: link.host.replacingOccurrences(of: ".", with: ".\u{200B}"))
                        .accessibilityLabel(link.host)
                    Spacer(minLength: 0)
                    Image(systemName: "arrow.up.right")
                        .accessibilityHidden(true)
                }
                .font(.caption.weight(.medium))
                .foregroundStyle(.secondary)
            }
            .multilineTextAlignment(.leading)
            .padding(14)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .contentShape(Rectangle())
        }
        .buttonStyle(MessageCardButtonStyle())
        .accessibilityRemoveTraits(.isButton)
        .accessibilityAddTraits(.isLink)
        .accessibilityHint("Open in browser")
    }
}

private struct ReplyPhoto: View {
    let entry: String
    let index: Int
    let host: String
    let api: ChatAPI?
    @State private var photo: MessageAttachment?
    @State private var loading: Task<Void, Never>?
    @State private var failure: String?
    @State private var presenting = false
    @State private var visible = false

    var body: some View {
        Button(action: tap) {
            ZStack {
                Color.clear.aspectRatio(16 / 9, contentMode: .fit)
                prompt.opacity(photo == nil ? 1 : 0).accessibilityHidden(true)
            }
            .frame(maxWidth: .infinity)
            .fixedSize(horizontal: false, vertical: true)
            .background {
                Color(.tertiarySystemFill)
                    .overlay { PictureShimmer(active: loading != nil && visible) }
                    .clipped()
            }
            .overlay {
                if let photo, let thumbnail = photo.thumbnail {
                    #if os(iOS)
                    if presenting {
                        PhotoPresentation(thumbnail: thumbnail, radius: 0, load: { photo }) { presenting = false }
                    } else {
                        filled(thumbnail)
                    }
                    #else
                    filled(thumbnail).modifier(QuickLookPresentation(presenting: $presenting) { photo })
                    #endif
                }
            }
            .clipped()
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onScrollVisibilityChange(threshold: 0.99) { visible = $0 }
        .disabled(photo == nil && loading == nil && (api == nil || !visible))
        .accessibilityLabel([failure, action, host].compactMap { $0 }.joined(separator: ", "))
        .onChange(of: api == nil) { if api == nil { cancel() } }
        .onDisappear {
            cancel()
            if !presenting { photo = nil }
        }
    }

    private func filled(_ thumbnail: CGImage) -> some View {
        GeometryReader { geometry in
            Image(decorative: thumbnail, scale: 1)
                .resizable()
                .scaledToFill()
                .frame(width: geometry.size.width, height: geometry.size.height)
        }
    }

    private var prompt: some View {
        VStack(spacing: 6) {
            ZStack {
                Image(systemName: "photo").font(.title2)
                    .opacity(failure == nil ? 1 : 0)
                if let failure { Text(failure).font(.footnote) }
            }
            Text(action).font(.subheadline.weight(.semibold)).foregroundStyle(.tint)
            Text(verbatim: host.replacingOccurrences(of: ".", with: ".\u{200B}"))
                .font(.footnote)
        }
        .foregroundStyle(.secondary)
        .padding(12)
    }

    private var action: String {
        if photo != nil { return "View photo" }
        if loading != nil { return "Cancel" }
        return failure == nil ? "Load photo" : "Try again"
    }

    private func cancel() {
        loading?.cancel()
        loading = nil
    }

    private func tap() {
        if photo != nil {
            presenting = true
            return
        }
        if loading != nil {
            cancel()
            return
        }
        guard let api else { return }

        failure = nil
        loading = Task {
            do {
                let file = try await api.replyPhoto(entry: entry, index: index, host: host)
                try Task.checkCancellation()
                photo = file
            } catch {
                guard !Task.isCancelled else { return }
                failure = error is ChatAPI.PhotoError ? "Internet access is off" : "Couldn’t load photo"
            }
            loading = nil
        }
    }
}
