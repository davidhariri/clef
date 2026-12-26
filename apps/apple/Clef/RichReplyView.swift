import SwiftUI

struct RichReplyView: View {
    let reply: RichReply
    let draft: MessageDraft

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !reply.links.isEmpty {
                ReplyLinks(links: reply.links)
            }

            if !reply.options.isEmpty {
                ReplyOptions(options: reply.options, draft: draft)
            }
        }
    }
}

private struct ReplyOptions: View {
    let options: [String]
    let draft: MessageDraft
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
                draft.text = next?.text ?? original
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
    @Environment(\.openURL) private var openURL

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(links, id: \.url) { link in
                    card(link)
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

    private func card(_ link: RichReply.Link) -> some View {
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
            .background(Color(.systemGray6), in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityRemoveTraits(.isButton)
        .accessibilityAddTraits(.isLink)
        .accessibilityHint("Open in browser")
    }
}
