import SwiftUI

struct MessageBubble: View {
    let message: Snapshot.Message
    let agentName: String
    let tint: AgentColor
    let draft: MessageDraft
    let api: ChatAPI?
    let highlighted: Bool
    let origin: CGRect?
    let showLinks: (MessageLinks) -> Void
    @Environment(\.layoutDirection) private var direction

    var body: some View {
        let outgoing = message.isMine
        let item = outgoing ? draft.pending.first { $0.message.requestId == message.requestId } : nil

        MessageBody(message: message, agentName: agentName, tint: tint, draft: draft, api: api, origin: origin, showLinks: showLinks)
            .modifier(MessageActions(message: message, agentName: agentName, draft: draft, api: api,
                                     highlighted: highlighted, pending: item != nil))
            .overlay(alignment: .bottomLeading) {
                if let item, case .failed(let error) = item.delivery {
                    Menu {
                        Text(error == .unavailable ? "Send not confirmed" : error.localizedDescription)
                        Button(error == .mentionUnavailable ? "Send Without Mentions" : "Retry") {
                            if let api { draft.retry(item.key, to: api) }
                        }
                        .disabled(api == nil)
                        Button("Discard", role: .destructive) { draft.discard(item.key) }
                    } label: {
                        Image(systemName: "exclamationmark.circle.fill")
                            .foregroundStyle(.red)
                            .frame(width: targetSize, height: targetSize)
                    }
                    .accessibilityLabel("Send not confirmed. Message options")
                    .offset(x: direction == .leftToRight ? -targetSize : targetSize)
                }
            }
            .frame(maxWidth: bubbleWidth, alignment: outgoing ? .trailing : .leading)
            .frame(maxWidth: outgoing ? .infinity : nil, alignment: .trailing)
            .padding(outgoing ? .leading : .trailing, bubbleGutter)
    }
}

struct MessageBody: View {
    let message: Snapshot.Message
    let agentName: String
    let tint: AgentColor
    let draft: MessageDraft
    let api: ChatAPI?
    let origin: CGRect?
    var showLinks: ((MessageLinks) -> Void)?

    var body: some View {
        let outgoing = message.isMine
        let content = message.role == "user" ? message.userText : .reply(message.text)

        VStack(alignment: outgoing ? .trailing : .leading, spacing: 5) {
            if let items = message.attachments, !items.isEmpty {
                TranscriptAttachments(message: message, items: items, draft: draft, api: api)
            }

            if !message.text.isEmpty || message.state == "error" {
                bubble(content, outgoing: outgoing)
            }

            if let picture = message.picture {
                MessagePicture(message: message, picture: picture, draft: draft, api: api)
            }
        }
    }

    private var failure: String {
        if message.error?.localizedCaseInsensitiveContains("does not support tools") == true {
            return "This model doesn’t support tools. Choose another model in Agent Settings."
        }
        if message.error?.contains("context length is too small") == true {
            return "Ollama’s context length is too small for agents. In Ollama’s settings, set it to 32k or more, then send your message again."
        }
        return "\(agentName) couldn’t finish this reply."
    }

    private func bubble(_ content: AttributedString, outgoing: Bool) -> some View {
        let links = message.role == "user" || message.state != "complete" || showLinks == nil ? nil : MessageLinks(entry: message.id, text: content)
        let text = VStack(alignment: .leading, spacing: 4) {
            if !message.text.isEmpty {
                if links == nil {
                    Text(content).tint(Color.ink)
                } else {
                    LinkedText(content: content).tint(Color.ink)
                }
            }

            if message.state == "error" {
                Text(failure).font(.footnote)
            }

            if let links {
                LinkRow(links: links, ring: message.agent == nil ? .incomingBubble : .surface, api: api) { showLinks?(links) }
            }
        }
        .padding(bubblePadding)
        .frame(minHeight: outgoing ? nil : minimumReplyHeight)

        return Group {
            if message.agent != nil {
                text.modifier(AgentExchangeBubble())
            } else {
                text
                    .foregroundStyle(outgoing ? tint.foreground : Color.ink)
                    .background(outgoing ? tint.bubble : .incomingBubble, in: RoundedRectangle(cornerRadius: bubbleRadius, style: .continuous))
            }
        }
        .modifier(BubbleDestination(message: message, tint: tint, origin: origin))
        .accessibilityElement(children: links == nil ? .combine : .contain)
        .accessibilityLabel(message.author(agent: agentName))
        .accessibilityValue(Text((message.state == "error" ? failure + " " : "") + String(content.characters)))
    }
}
