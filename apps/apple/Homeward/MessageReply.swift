import SwiftUI

struct ReplyFocus: View {
    let message: Snapshot.Message
    let agentName: String
    let tint: AgentColor
    let draft: MessageDraft
    let api: ChatAPI?
    let cancel: () -> Void

    var body: some View {
        VStack(spacing: 4) {
            Text(message.role == "user" ? "Replying to yourself" : "Replying to \(agentName)")
                .font(.subheadline.weight(.medium))
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .padding(.horizontal, 48)
                .frame(maxWidth: .infinity, minHeight: targetSize)
                .overlay(alignment: .trailing) {
                    Button(action: cancel) {
                        Image(systemName: "xmark.circle.fill")
                            .symbolRenderingMode(.hierarchical)
                            .font(.title2)
                            .foregroundStyle(.secondary)
                            .frame(width: targetSize, height: targetSize)
                            .contentShape(Circle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Cancel reply")
                    .keyboardShortcut(.cancelAction)
                }

            ScrollView {
                MessageBody(message: message, agentName: agentName, tint: tint, draft: draft, api: api, origin: nil)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: message.role == "user" ? .trailing : .leading)
                    .padding(.horizontal)
                    .padding(.vertical, 8)
            }
            .scrollBounceBehavior(.basedOnSize)
            .scrollDismissesKeyboard(.interactively)
            .defaultScrollAnchor(.bottom, for: .alignment)
        }
        .accessibilityAction(.escape, cancel)
    }
}

struct QuotedMessage: View {
    let original: Snapshot.Message
    let agentName: String
    let jump: () -> Void

    var body: some View {
        Button(action: jump) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: original.role == "user" ? "You" : agentName)
                    .font(.caption.weight(.semibold))
                    .lineLimit(1)
                Text(verbatim: snippet)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
            .multilineTextAlignment(.leading)
            .padding(.horizontal, 12)
            .padding(.vertical, 7)
            .frame(minWidth: targetSize, minHeight: targetSize)
            .background(.quaternary, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(alignment: .leading) {
                Capsule().fill(Color.accentColor).frame(width: 3).padding(.vertical, 9)
            }
        }
        .buttonStyle(.plain)
        .accessibilityHint("Jump to original message")
    }

    private var snippet: String {
        if original.text.isEmpty, let files = original.attachments { return files.map(\.name).joined(separator: ", ") }
        if original.text.isEmpty, original.picture != nil { return "Picture" }
        let text = String(original.text.prefix(240))
        let plain = original.role == "user" ? text : String(AttributedString.reply(text).characters)
        return plain.split(whereSeparator: \.isNewline).joined(separator: " ")
    }
}
