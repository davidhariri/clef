import SwiftUI

@MainActor @Observable
final class MessageDraft {
    struct Outgoing {
        enum Delivery: Equatable {
            case queued, accepted, failed(ChatError)
        }

        let key = UUID()
        let message: Snapshot.Message
        let input: ChatAPI.MessageInput
        var delivery = Delivery.queued

        init(_ text: String, replyTo: String?, files: [MessageAttachment], mention: Conversation?) throws {
            input = try ChatAPI.MessageInput(text: text, replyTo: replyTo, files: files, confirmedTargetID: mention?.id)
            let display = mention.map { "@\($0.name) #\($0.id)\n\(text)" } ?? text
            message = Snapshot.Message(
                id: key.uuidString, requestId: key.uuidString, role: "user", state: "complete", text: display,
                name: nil, result: nil, input: nil, output: nil, cached: nil, tokensPerSecond: nil,
                turnLatencyMs: nil, previous: nil, replyTo: replyTo, reaction: nil, delivery: nil,
                attachments: input.attachments?.map(\.info)
            )
        }
    }

    let attachments = DraftAttachments()
    var text = "" {
        didSet { if dismissedMention && !text.hasPrefix("@") { dismissedMention = false } }
    }
    private(set) var mention: Conversation?
    private var dismissedMention = false
    var reply: Snapshot.Message?
    var focusOnOpen = false
    private(set) var pending: [Outgoing] = []
    @ObservationIgnored private var delivery: Task<Void, Never>?

    var isEmpty: Bool {
        text.isEmpty && mention == nil && reply == nil && attachments.isEmpty && pending.isEmpty && delivery == nil
    }

    var mentionQuery: String? {
        guard text.hasPrefix("@"), !dismissedMention, mention == nil, reply == nil, attachments.isEmpty else { return nil }
        return String(text.dropFirst().prefix(81).prefix(while: { !$0.isNewline }))
    }

    func select(_ agent: Conversation) {
        guard let query = mentionQuery else { return }

        let length = agent.prefixLength(in: query) ?? query.count
        text = String(text.dropFirst(length + 1).drop(while: \.isWhitespace))
        mention = agent
    }

    func removeMention() {
        mention = nil
        dismissedMention = text.hasPrefix("@")
    }

    func submit(_ message: String, to api: ChatAPI) throws -> String {
        let item = try Outgoing(message, replyTo: reply?.id, files: attachments.files, mention: mention)
        pending.append(item)
        mention = nil
        attachments.clear()
        text = ""
        reply = nil
        sendNext(to: api)
        return item.message.displayID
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

private extension Conversation {
    func prefixLength(in query: String) -> Int? {
        guard let range = query.range(of: name, options: [.anchored, .caseInsensitive, .diacriticInsensitive]),
              query[range.upperBound...].first?.isWhitespace == true else { return nil }
        return query[..<range.upperBound].count
    }
}

struct MessageComposer: View {
    @Bindable var draft: MessageDraft
    let api: ChatAPI?
    let agents: [Conversation]
    let currentID: String?
    @Binding var motion: ComposerMotion
    @ScaledMetric(relativeTo: .body) private var suggestionHeight = 46
    @State private var confirming = false
    @State private var editorFrame: CGRect = .zero
    @State private var sendError: String?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let enabled = canSend

        HStack(alignment: .bottom, spacing: 8) {
            AttachmentMenu(attachments: draft.attachments)
                .disabled(draft.mention != nil)

            VStack(spacing: 0) {
                if let agent = draft.mention {
                    selectedAgent(agent).transition(mentionTransition)
                } else if let query = draft.mentionQuery {
                    suggestions(query).transition(.asymmetric(insertion: mentionTransition, removal: .identity))
                }
                PendingAttachments(attachments: draft.attachments)
                field(enabled: enabled)
            }
            .padding(.vertical, 3)
            .modifier(ComposerSurface())
        }
        .alert("Ask \(draft.mention?.name ?? "agent") #\(draft.mention?.id ?? "")?", isPresented: $confirming) {
            Button("Ask Agent") { if draft.mention != nil { send() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Only your question goes to the other agent. It’s saved in both chats, and the answer comes back here. If either agent uses OpenAI, OpenAI receives the shared text.")
        }
        .alert("Couldn’t send message", isPresented: Binding(
            get: { sendError != nil },
            set: { if !$0 { sendError = nil } }
        )) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(sendError ?? "")
        }
    }

    private var mentionMotion: Animation? { reduceMotion ? nil : .easeOut(duration: 0.2) }
    private var mentionTransition: AnyTransition {
        reduceMotion ? .identity : .move(edge: .top).combined(with: .opacity)
    }

    private func removeMention() {
        withAnimation(mentionMotion) { draft.removeMention() }
    }

    private func selectedAgent(_ agent: Conversation) -> some View {
        HStack(spacing: 8) {
            AgentAvatar(agent: agent, size: 26)
            Text(draft.reply == nil ? "Ask \(agent.name)" : "Cancel reply to ask \(agent.name)")
                .lineLimit(2)
            Text("#\(agent.id)").foregroundStyle(.secondary).layoutPriority(1)
            Spacer(minLength: 0)
            closeButton("Remove \(agent.name) from question")
        }
        .font(.subheadline.weight(.medium))
        .padding(.leading, 14)
        .padding(.trailing, 3)
    }

    private func closeButton(_ label: String) -> some View {
        Button(action: removeMention) {
            Image(systemName: "xmark.circle.fill")
                .foregroundStyle(.secondary)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .keyboardShortcut(.cancelAction)
    }

    private func suggestions(_ query: String) -> some View {
        let matches = agents.filter {
            $0.id != currentID && (query.isEmpty || $0.name.localizedStandardContains(query) || $0.prefixLength(in: query) != nil)
        }

        return VStack(spacing: 0) {
            HStack {
                Text(matches.isEmpty ? "No matching agents" : "Ask another agent")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(.secondary)
                Spacer(minLength: 0)
                closeButton("Use as plain text")
            }
            if !matches.isEmpty {
                ScrollView {
                    LazyVStack(spacing: 0) {
                        ForEach(matches) { agent in
                            Button {
                                withAnimation(mentionMotion) { draft.select(agent) }
                            } label: {
                                HStack(spacing: 10) {
                                    AgentAvatar(agent: agent, size: 30)
                                    Text(verbatim: agent.name).lineLimit(1)
                                    Text("#\(agent.id)").font(.subheadline).foregroundStyle(.secondary).layoutPriority(1)
                                    Spacer(minLength: 0)
                                }
                                .frame(minHeight: max(44, suggestionHeight))
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Ask \(agent.name), agent \(agent.id)")
                            .accessibilityHint("Shares only your question and brings the answer here.")
                        }
                    }
                }
                .frame(height: min(160, CGFloat(matches.count) * max(44, suggestionHeight)))
                .scrollBounceBehavior(.basedOnSize)
            }
            Divider().padding(.trailing, 14)
        }
        .padding(.leading, 14)
        .padding(.trailing, 3)
    }

    private func field(enabled: Bool) -> some View {
        let label: String = draft.mention.map { "Ask \($0.name), agent \($0.id)" } ?? "Send"

        return HStack(alignment: .bottom, spacing: 2) {
            MessageField(text: $draft.text, focusOnOpen: draft.focusOnOpen, replyID: draft.reply?.id,
                         removeMention: removeMention, submit: submit)
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { editorFrame = $0 }
                .overlay(alignment: .topLeading) {
                    if draft.text.isEmpty {
                        Text(draft.reply == nil ? "Message" : "Reply").foregroundStyle(Color(.placeholderText))
                            .transition(.asymmetric(insertion: .opacity, removal: .identity))
                            .allowsHitTesting(false)
                            .accessibilityHidden(true)
                    }
                }
                .padding(.vertical, 11)

            Button(action: submit) {
                Image(systemName: "arrow.up")
                    .font(.system(size: 18, weight: .bold))
                    .foregroundStyle(enabled ? .white : Color(.secondaryLabel))
                    .frame(width: 36, height: 36)
                    .modifier(GlassCircle(tint: enabled ? .accentColor : nil, interactive: enabled))
                    .animation(reduceMotion ? nil : .smooth(duration: 0.18)) { button in
                        button.scaleEffect(enabled || reduceMotion ? 1 : 0.9)
                    }
                    .frame(width: 44, height: 44)
                    .contentShape(Circle())
            }
            .buttonStyle(SendPress())
            .accessibilityLabel(label)
            .keyboardShortcut(.return, modifiers: .command)
            .disabled(!enabled)
        }
        .padding(.leading, 17)
        .padding(.trailing, 3)
    }

    private var canSend: Bool {
        guard api != nil, draft.mentionQuery == nil, !draft.attachments.preparing else { return false }
        if draft.mention != nil { return draft.reply == nil && draft.attachments.isEmpty && !text.isEmpty }
        return !draft.attachments.files.isEmpty || !text.isEmpty
    }

    private var text: String {
        draft.text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func submit() {
        guard canSend else { return }
        if draft.mention != nil {
            confirming = true
        } else {
            send()
        }
    }

    private func send() {
        guard let api, canSend else { return }

        do {
            let shouldMove = !text.isEmpty && draft.reply == nil && draft.mention == nil
            var sent: String?
            try withAnimation(reduceMotion ? nil : .messageMovement) {
                let id = try draft.submit(text, to: api)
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

private struct MessageField: UIViewRepresentable {
    @Binding var text: String
    let focusOnOpen: Bool
    let replyID: String?
    let removeMention: () -> Void
    let submit: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var movement: Animation? { reduceMotion ? nil : .messageMovement }

    func makeUIView(context: Context) -> Editor {
        let view = Editor()
        view.delegate = view
        view.backgroundColor = .clear
        view.font = .preferredFont(forTextStyle: .body)
        view.adjustsFontForContentSizeCategory = true
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.accessibilityLabel = "Message"
        view.returnKeyType = view.traitCollection.userInterfaceIdiom == .pad ? .send : .default

        return view
    }

    func updateUIView(_ view: Editor, context: Context) {
        let focus = replyID != nil && view.field?.replyID != replyID
        view.field = self
        if view.text != text { view.text = text }
        if focus, view.window != nil { view.becomeFirstResponder() }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: Editor, context: Context) -> CGSize? {
        guard let width = proposal.width, let font = uiView.font else { return nil }

        let size = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        return CGSize(width: width, height: min(size.height, ceil(font.lineHeight * 6)))
    }

    final class Editor: UITextView, UITextViewDelegate {
        var field: MessageField?

        private var opened = false

        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard window != nil, !opened else { return }

            opened = true
            if field?.focusOnOpen == true || field?.replyID != nil { becomeFirstResponder() }
        }

        override var keyCommands: [UIKeyCommand]? {
            guard markedTextRange == nil else { return nil }

            let send = UIKeyCommand(input: "\r", modifierFlags: [], action: #selector(sendMessage))
            let newline = UIKeyCommand(input: "\r", modifierFlags: .shift, action: #selector(insertLine))
            send.wantsPriorityOverSystemBehavior = true
            newline.wantsPriorityOverSystemBehavior = true

            return [send, newline]
        }

        @objc private func sendMessage() {
            guard markedTextRange == nil else { return }

            field?.submit()
            if field?.text.isEmpty == true { text = "" }
        }

        @objc private func insertLine() {
            super.insertText("\n")
        }

        override func deleteBackward() {
            if !hasText, markedTextRange == nil { field?.removeMention() }
            super.deleteBackward()
        }

        override func insertText(_ text: String) {
            if text == "\n", returnKeyType == .send, markedTextRange == nil {
                sendMessage()
            } else {
                super.insertText(text)
            }
        }

        func textViewDidChange(_ textView: UITextView) {
            guard let field else { return }

            let mentioning = textView.text.hasPrefix("@") || field.text.hasPrefix("@")
            let animation = mentioning && !field.reduceMotion ? Animation.easeOut(duration: 0.2) : field.movement
            withAnimation(animation) { field.text = textView.text }
        }
    }
}

private struct ComposerSurface: ViewModifier {
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: 25, style: .continuous)
        if #available(iOS 26, *) {
            content.glassEffect(.regular, in: shape)
        } else {
            content
                .background(.regularMaterial, in: shape)
                .overlay(shape.strokeBorder(.quaternary))
        }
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
