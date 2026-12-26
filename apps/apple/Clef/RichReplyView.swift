import SwiftUI

struct RichReplyView: View {
    let reply: RichReply
    let draft: MessageDraft
    let message: Snapshot.Message
    let api: ChatAPI?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !reply.links.isEmpty {
                ReplyLinks(links: reply.links, entry: message.id, api: api)
            }

            if !reply.options.isEmpty {
                ReplyOptions(options: reply.options, draft: draft, question: message.interim == true ? message.id : nil)
            }
        }
    }
}

private struct ReplyOptions: View {
    let options: [String]
    let draft: MessageDraft
    let question: String?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .footnote) private var iconSize = 18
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
            ForEach(options, id: \.self) { option in
                if option != options.first { Divider().padding(.leading, 14) }
                choice(option, selected: selection?.option == option)
            }
        }
        .disabled(draft.composing)
        .frame(maxWidth: 380)
        .background(Color(.systemGray6), in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .onChange(of: selection == nil ? nil : draft.text) { _, text in
            if let text, selection?.text != text { selection = nil }
        }
    }

    private func choice(_ option: String, selected: Bool) -> some View {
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
                Text(verbatim: option)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                Image(systemName: selected ? "checkmark" : "arrow.down.left")
                    .font(.footnote.weight(.semibold))
                    .frame(width: iconSize, height: iconSize)
                    .contentTransition(.opacity)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityHint(selected ? "Remove from message" : "Add to message without sending")
    }
}

private struct ReplyLinks: View {
    let links: [RichReply.Link]
    let entry: String
    let api: ChatAPI?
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
                    .background(Color(.systemGray6))
                    .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
                    .containerRelativeFrame(.horizontal) { width, _ in
                        if links.count == 1 || width < 560 {
                            return max(180, min(380, links.count == 1 ? width : width * 0.84))
                        }
                        let peek: CGFloat = links.count > 2 ? 48 : 0
                        return min(380, (width - 8 - peek) / 2)
                    }
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            .scrollTargetLayout()
        }
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        .scrollTargetBehavior(.viewAligned)
    }

    private func destination(_ link: RichReply.Link) -> some View {
        Button {
            openURL(link.url)
        } label: {
            VStack(alignment: .leading, spacing: 5) {
                Text(verbatim: link.title)
                    .font(.headline)
                Text(verbatim: link.description)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                Spacer(minLength: 8)
                HStack {
                    Text(verbatim: link.host.replacingOccurrences(of: ".", with: ".\u{200B}"))
                        .font(.footnote.weight(.medium))
                        .accessibilityLabel(link.host)
                    Spacer(minLength: 0)
                    Image(systemName: "arrow.up.right")
                        .font(.footnote.weight(.semibold))
                        .accessibilityHidden(true)
                }
                .foregroundStyle(.tint)
            }
            .multilineTextAlignment(.leading)
            .padding(14)
            .frame(maxHeight: .infinity, alignment: .topLeading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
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
            .background(Color(.tertiarySystemFill))
            .overlay {
                if let photo, let thumbnail = photo.thumbnail {
                    if presenting {
                        PhotoPresentation(thumbnail: thumbnail, radius: 0, load: { photo }) { presenting = false }
                    } else {
                        GeometryReader { geometry in
                            Image(uiImage: thumbnail)
                                .resizable()
                                .scaledToFill()
                                .frame(width: geometry.size.width, height: geometry.size.height)
                        }
                    }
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

    private var prompt: some View {
        VStack(spacing: 6) {
            ZStack {
                Image(systemName: "photo").font(.title2)
                    .opacity(failure == nil && loading == nil ? 1 : 0)
                if loading != nil { ProgressView() }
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
