import SwiftUI

struct AgentReference: Decodable, Equatable, Sendable {
    let id: String
    let name: String

    var label: String { "\(name) #\(id)" }
    var mention: String { "@\(name)\u{A0}#\(id)" }

    func text(number: Font) -> Text {
        Text("\(Text(verbatim: name))\(Text(verbatim: "\u{202F}\(id)").font(number).foregroundStyle(.secondary))")
    }
}

struct AgentExchangeBubble: ViewModifier {
    func body(content: Content) -> some View {
        content
            .font(.subheadline)
            .foregroundStyle(.primary)
            .background {
                RoundedRectangle(cornerRadius: 20, style: .continuous)
                    .strokeBorder(Color.primary.opacity(0.45), lineWidth: 1)
            }
    }
}

struct ContactedAgent: View {
    let reference: AgentReference
    let agent: Conversation?
    let open: (Conversation) -> Void

    var body: some View {
        Button { if let agent { open(agent) } } label: {
            HStack(spacing: 6) {
                AgentAvatar(agent: agent ?? Conversation(reference), size: 20)
                Text("Messaged \(reference.text(number: .caption2).fontWeight(.semibold).foregroundStyle(Color.primary))")
                    .lineLimit(2)
                if agent != nil {
                    Image(systemName: "chevron.forward").font(.caption2.weight(.semibold))
                }
            }
            .font(.footnote)
            .foregroundStyle(.secondary)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(agent == nil)
        .padding(.vertical, -6)
        .frame(maxWidth: .infinity)
        .accessibilityLabel("Messaged \(reference.label)")
        .accessibilityHint(agent == nil ? "" : "Opens this agent’s chat")
    }
}

struct IncomingAgentMessage: View {
    let text: String
    let reference: AgentReference
    let agent: Conversation?
    let open: (Conversation) -> Void

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 20, style: .continuous)

        VStack(alignment: .trailing, spacing: 0) {
            Button { if let agent { open(agent) } } label: {
                HStack(spacing: 6) {
                    AgentAvatar(agent: agent ?? Conversation(reference), size: 20)
                    Text("From \(reference.text(number: .caption2).fontWeight(.semibold).foregroundStyle(Color.primary))")
                        .lineLimit(2)
                }
                .font(.footnote)
                .foregroundStyle(.secondary)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(agent == nil)
            .padding(.vertical, -6)
            .padding(.trailing, 5)
            .accessibilityLabel("From \(reference.label)")
            .accessibilityHint(agent == nil ? "" : "Opens this agent’s chat")

            Text(AttributedString.reply(text))
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .frame(minHeight: minimumReplyHeight)
                .modifier(AgentExchangeBubble())
                .contentShape(.contextMenuPreview, shape)
                .contextMenu {
                    Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = text }
                }
                .accessibilityLabel(reference.name)
                .accessibilityValue(Text(AttributedString.reply(text)))
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, bubbleGutter)
    }
}

private extension Conversation {
    init(_ reference: AgentReference) {
        self.init(id: reference.id, title: reference.name, status: "idle", lastMessage: nil, activity: nil)
    }
}
