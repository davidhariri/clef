import SwiftUI

<<<<<<< HEAD
extension AgentReference {
    func text(number: Font) -> Text {
        Text("\(Text(verbatim: name))\(Text(verbatim: "\u{202F}\(id)").font(number).foregroundStyle(Color.quiet))")
    }
=======
struct AgentReference: Decodable, Equatable, Sendable {
    let id: String
    let name: String

    var mention: String { "@\(name)\u{A0}#\(id)" }
>>>>>>> origin/main
}

struct AgentExchangeBubble: ViewModifier {
    func body(content: Content) -> some View {
        content
            .font(.subheadline)
            .foregroundStyle(.primary)
            .background {
                RoundedRectangle(cornerRadius: bubbleRadius, style: .continuous)
                    .strokeBorder(Color.ink.opacity(0.45), lineWidth: 1)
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
                AgentAvatar(agent: agent ?? Conversation(reference), size: 24)
                Text("Messaged \(Text(verbatim: reference.name).fontWeight(.semibold).foregroundStyle(Color.ink))")
                    .lineLimit(2)
                if agent != nil {
                    Image(systemName: "chevron.forward").font(.caption2.weight(.semibold))
                }
            }
            .font(.footnote)
            .foregroundStyle(Color.quiet)
            .frame(minHeight: targetSize)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(agent == nil)
        .padding(.vertical, -6)
        .frame(maxWidth: .infinity)
        .accessibilityLabel("Messaged \(reference.name)")
        .accessibilityHint(agent == nil ? "" : "Opens this agent’s chat")
    }
}

struct IncomingAgentMessage: View {
    let text: String
    let reference: AgentReference
    let agent: Conversation?
    let open: (Conversation) -> Void

    var body: some View {
        VStack(alignment: .trailing, spacing: 0) {
            Button { if let agent { open(agent) } } label: {
                HStack(spacing: 6) {
                    AgentAvatar(agent: agent ?? Conversation(reference), size: 24)
                    Text("From \(Text(verbatim: reference.name).fontWeight(.semibold).foregroundStyle(Color.ink))")
                        .lineLimit(2)
                }
                .font(.footnote)
                .foregroundStyle(Color.quiet)
                .frame(minHeight: targetSize)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(agent == nil)
            .padding(.vertical, -6)
            .padding(.trailing, 5)
            .accessibilityLabel("From \(reference.name)")
            .accessibilityHint(agent == nil ? "" : "Opens this agent’s chat")

            LinkedText(content: .reply(text))
                .tint(Color.ink)
                .padding(bubblePadding)
                .frame(minHeight: minimumReplyHeight)
                .modifier(AgentExchangeBubble())
                #if os(iOS)
                .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: bubbleRadius, style: .continuous))
                #endif
                .contextMenu {
                    Button("Copy", systemImage: "doc.on.doc") { Clipboard.copy(text) }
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
