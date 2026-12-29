import SwiftUI

@MainActor @Observable
final class MessageDraft {
    struct Outgoing {
        enum Delivery: Equatable {
            case queued, accepted, failed(ChatError)
        }

        let key = UUID()
        let message: Snapshot.Message
        var input: ChatAPI.MessageInput
        var delivery = Delivery.queued

        init(_ text: String, replyTo: String?, files: [MessageAttachment], mentions: [AgentMention]) throws {
            input = try ChatAPI.MessageInput(text: text, replyTo: replyTo, files: files, mentions: mentions)
            message = Snapshot.Message(
                id: key.uuidString, requestId: key.uuidString, role: "user", state: "complete", text: text,
                name: nil, result: nil, input: nil, output: nil, cached: nil, tokensPerSecond: nil,
                turnLatencyMs: nil, previous: nil, replyTo: replyTo, reaction: nil, delivery: nil,
                attachments: input.attachments?.map(\.info), mentions: mentions.map(\.reference)
            )
        }
    }

    let attachments: DraftAttachments
    private(set) var text = ""
    private(set) var mentions: [AgentMention] = []
    private(set) var query: MentionQuery? {
        didSet { highlighted = 0 }
    }
    private(set) var highlighted = 0
    private(set) var composing = false
    @ObservationIgnored private(set) var selection = NSRange(location: 0, length: 0)
    var reply: Snapshot.Message?
    var focusOnOpen = false
    private(set) var pending: [Outgoing] = []
    @ObservationIgnored private var delivery: Task<Void, Never>?

    init(previews: NSCache<NSString, MessageAttachment> = NSCache()) {
        attachments = DraftAttachments(previews: previews)
    }

    var isEmpty: Bool {
        text.isEmpty && reply == nil && attachments.isEmpty && pending.isEmpty && delivery == nil
    }

    func move(to selection: NSRange, composing: Bool) {
        self.selection = selection
        if self.composing != composing { self.composing = composing }
        let next = composing ? nil : MentionQuery(text: text, selection: selection, mentions: mentions)
        if query != next { query = next }
    }

    func dismissSuggestions() {
        query = nil
    }

    func highlight(_ step: Int, of count: Int) {
        highlighted = min(max(highlighted + step, 0), count - 1)
    }

    func suggestions(from choices: [MentionChoice]) -> [MentionChoice] {
        guard let query else { return [] }

        return choices.filter { choice in
            !mentions.contains { $0.id == choice.id }
                && (query.search.isEmpty || choice.name.localizedStandardContains(query.search))
        }
    }

    func edit(_ value: String, replacing range: NSRange) {
        if query != nil { dismissSuggestions() }

        if !mentions.isEmpty {
            let delta = value.utf16.count - text.utf16.count
            mentions = mentions.compactMap { $0.adjusted(for: range, delta: delta, in: value) }
        }
        text = value
    }

    func select(_ choice: MentionChoice, for query: MentionQuery) {
        guard self.query == query, !mentions.contains(where: { $0.id == choice.id }) else { return }

        let mention = AgentMention(id: choice.id, name: choice.name, offset: query.range.location, numbered: choice.numbered)
        let completion = query.completion(for: mention, in: text)
        let value = (text as NSString).replacingCharacters(in: completion.range, with: completion.replacement)

        edit(value, replacing: completion.range)
        mentions.append(mention)
        mentions.sort { $0.offset < $1.offset }
        selection = NSRange(location: completion.caret, length: 0)
    }

    func submit(to api: ChatAPI) throws -> String {
        let item = try Outgoing(text, replyTo: reply?.id, files: attachments.files, mentions: mentions)
        pending.append(item)
        mentions = []
        dismissSuggestions()
        attachments.clear()
        text = ""
        selection = NSRange(location: 0, length: 0)
        reply = nil
        sendNext(to: api)
        return item.message.displayID
    }

    func send(option: String, replyTo: String?, to api: ChatAPI) throws {
        pending.append(try Outgoing(option, replyTo: replyTo, files: [], mentions: []))
        sendNext(to: api)
    }

    func reconcile(_ messages: [Snapshot.Message]) {
        guard !pending.isEmpty else { return }

        let keys = Set(pending.map { $0.key.uuidString })
        let placed = keys.intersection(messages.reversed().lazy.filter { $0.role == "user" }.compactMap(\.requestId))
        for item in pending where placed.contains(item.key.uuidString) {
            for (index, file) in (item.input.attachments ?? []).enumerated() {
                attachments.cache(file, message: item.message, index: index)
            }
        }
        pending.removeAll { placed.contains($0.key.uuidString) }
    }

    func retry(_ key: UUID, to api: ChatAPI) {
        guard let index = pending.firstIndex(where: { $0.key == key }),
              case .failed = pending[index].delivery else { return }

        if case .failed(.mentionUnavailable) = pending[index].delivery {
            pending[index].input.removeMentions()
        }
        pending[index].delivery = .queued
        sendNext(to: api)
    }

    func discard(_ key: UUID) {
        pending.removeAll { $0.key == key }
    }

    func disconnect() {
        delivery?.cancel()
        delivery = nil
        for index in pending.indices where pending[index].delivery == .queued {
            pending[index].delivery = .failed(.unavailable)
        }
    }

    private func sendNext(to api: ChatAPI) {
        guard delivery == nil, let next = pending.first(where: { $0.delivery == .queued }) else { return }

        delivery = Task {
            let result: Outgoing.Delivery
            do {
                try await api.send(next.input, key: next.key, installation: ReplyNotifications.shared.installation)
                result = .accepted
            } catch {
                result = .failed(error as? ChatError ?? .unavailable)
            }
            guard !Task.isCancelled else { return }

            if result == .accepted { ReplyNotifications.shared.sent() }
            if let index = pending.firstIndex(where: { $0.key == next.key }) {
                pending[index].delivery = result
            }
            delivery = nil
            sendNext(to: api)
        }
    }
}

struct MessageComposer: View {
    let draft: MessageDraft
    let api: ChatAPI?
    let waiting: Bool
    let choices: [MentionChoice]
    let groupAgent: String?
    let tint: AgentColor
    @Binding var motion: ComposerMotion
    @ScaledMetric(relativeTo: .body) private var suggestionHeight = 32
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @State private var editorFrame: CGRect = .zero
    @State private var sendError: String?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let enabled = canSend

        VStack(spacing: 0) {
            VStack(spacing: 0) {
                if let query = draft.query { suggestions(query) }
            }
            .frame(maxWidth: .infinity)
            .clipped()

            PendingAttachments(attachments: draft.attachments)
            field(enabled: enabled)
        }
        .padding(.vertical, composerInset)
        .modifier(ComposerSurface())
        .alert("Couldn’t send message", isPresented: Binding(
            get: { sendError != nil },
            set: { if !$0 { sendError = nil } }
        )) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(sendError ?? "")
        }
    }

    @ViewBuilder
    private func suggestions(_ query: MentionQuery) -> some View {
        let matches = draft.suggestions(from: choices)

        if !matches.isEmpty {
            let height = max(targetSize, suggestionHeight)
            let rows = verticalSizeClass == .compact ? 1 : max(1, Int(132 / height))

            ScrollView {
                LazyVStack(spacing: 0) {
                    ForEach(Array(matches.enumerated()), id: \.element.id) { index, choice in
                        suggestion(choice, query: query, height: height,
                                   numbered: choice.numbered && matches.contains { $0.id != choice.id && $0.name == choice.name })
                            #if os(macOS)
                            .foregroundStyle(index == draft.highlighted ? Color(.alternateSelectedControlTextColor) : Color.ink)
                            .background(index == draft.highlighted ? Color(.selectedContentBackgroundColor) : .clear,
                                        in: RoundedRectangle(cornerRadius: composerRadius - composerInset, style: .continuous))
                            #endif
                    }
                }
            }
            .frame(height: CGFloat(min(rows, matches.count)) * height)
            .scrollBounceBehavior(.basedOnSize)
            .padding(suggestionInset)
            .compositingGroup()
            .transition(.opacity)
        }
    }

    private func suggestion(_ choice: MentionChoice, query: MentionQuery, height: CGFloat, numbered: Bool) -> some View {
        Button {
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.18)) { draft.select(choice, for: query) }
        } label: {
            HStack(spacing: suggestionSpacing) {
                if let agent = choice.agent {
                    AgentAvatar(agent: agent, size: suggestionAvatar)
                } else {
                    PersonAvatar(name: choice.name, size: suggestionAvatar - 4).padding(2)
                }
                HStack(alignment: .firstTextBaseline, spacing: 3) {
                    Text(verbatim: choice.name).lineLimit(1)
                    if numbered {
                        Text(verbatim: choice.id)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .fixedSize()
                    }
                }
                Spacer(minLength: 0)
                if let detail = choice.detail {
                    Text(verbatim: detail).font(.footnote).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            .padding(suggestionPadding)
            .frame(height: height)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint(choice.agent == nil ? "Mentions this person" : "Mentions this agent")
    }

    private func field(enabled: Bool) -> some View {
        HStack(alignment: .bottom, spacing: 4) {
            AttachmentMenu(attachments: draft.attachments)

            MessageField(draft: draft, text: draft.text, replyID: draft.reply?.id, choices: choices, submit: submit)
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { editorFrame = $0 }
                .overlay(alignment: .topLeading) {
                    if draft.text.isEmpty {
                        Text(prompt).foregroundStyle(.placeholder).lineLimit(1)
                            .transition(.asymmetric(insertion: .opacity, removal: .identity))
                            .allowsHitTesting(false)
                            .accessibilityHidden(true)
                    }
                }
                .padding(.vertical, composerTextInset)

            Button(action: submit) {
                ComposerIcon(name: "arrow.up", tint: enabled ? tint : nil)
                    .foregroundStyle(enabled ? tint.foreground : .secondary)
                    .animation(reduceMotion ? nil : .smooth(duration: 0.18), value: enabled)
            }
            .buttonStyle(SendPress())
            .accessibilityLabel("Send")
            .keyboardShortcut(.return, modifiers: .command)
            .disabled(!enabled)
        }
        .padding(.horizontal, composerInset)
    }

    private var prompt: LocalizedStringKey {
        if waiting { return "Waiting to reconnect…" }
        if draft.reply != nil { return "Reply" }
        return groupAgent.map { "Message or ask @\($0)" } ?? "Message"
    }

    private var canSend: Bool {
        guard api != nil, !draft.composing, !draft.attachments.preparing else { return false }
        return !draft.attachments.files.isEmpty || !draft.text.allSatisfy(\.isWhitespace)
    }

    private func submit() {
        guard let api, canSend else { return }

        do {
            let shouldMove = !draft.text.isEmpty && draft.reply == nil
            var sent: String?
            try withAnimation(reduceMotion ? nil : .messageMovement) {
                let id = try draft.submit(to: api)
                motion.collapse()
                if shouldMove, !reduceMotion, !editorFrame.isEmpty {
                    sent = id
                    motion.departures[id] = editorFrame
                }
            } completion: {
                if let sent { motion.departures[sent] = nil }
            }
        } catch {
            sendError = error.localizedDescription
        }
    }
}

private struct ComposerSurface: ViewModifier {
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: composerRadius, style: .continuous)
        if #available(iOS 26, *) {
            content.glassEffect(.regular, in: shape)
        } else {
            content
                .background(.regularMaterial, in: shape)
                .overlay(shape.strokeBorder(.quaternary))
        }
    }
}

struct ComposerIcon: View {
    let name: String
    var tint: AgentColor?

    var body: some View {
        Image(systemName: name)
            .font(.system(size: composerSymbol, weight: .semibold))
            .frame(width: composerButton, height: composerButton)
            .background(tint?.bubble ?? Color.incomingBubble, in: Circle())
            .frame(width: targetSize, height: targetSize)
            .contentShape(Circle())
    }
}

private struct SendPress: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.88 : 1)
            .opacity(configuration.isPressed ? 0.78 : 1)
            .animation(reduceMotion ? nil : .smooth(duration: 0.14), value: configuration.isPressed)
    }
}
