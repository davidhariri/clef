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
    private(set) var query: MentionQuery?
    private(set) var composing = false
    @ObservationIgnored private(set) var selection = NSRange(location: 0, length: 0)
    private var choiceQuestion: String?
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

    func edit(_ value: String, replacing range: NSRange) {
        choiceQuestion = nil
        if query != nil { dismissSuggestions() }

        if !mentions.isEmpty {
            let delta = value.utf16.count - text.utf16.count
            mentions = mentions.compactMap { $0.adjusted(for: range, delta: delta, in: value) }
        }
        text = value
    }

    func setChoice(_ value: String, after original: String, question: String? = nil) {
        guard text.utf8.starts(with: original.utf8) else { return }

        let start = original.utf16.count
        edit(value, replacing: NSRange(location: start, length: text.utf16.count - start))
        if original.isEmpty && !value.isEmpty { choiceQuestion = question }
        selection = NSRange(location: value.utf16.count, length: 0)
    }

    func select(_ agent: Conversation, for query: MentionQuery) {
        guard self.query == query, !mentions.contains(where: { $0.id == agent.id }) else { return }

        let mention = AgentMention(id: agent.id, name: agent.name, offset: query.range.location)
        let completion = query.completion(for: mention.reference, in: text)
        let value = (text as NSString).replacingCharacters(in: completion.range, with: completion.replacement)

        edit(value, replacing: completion.range)
        mentions.append(mention)
        mentions.sort { $0.offset < $1.offset }
        selection = NSRange(location: completion.caret, length: 0)
    }

    func submit(to api: ChatAPI) throws -> String {
        let item = try Outgoing(text, replyTo: reply?.id ?? choiceQuestion, files: attachments.files, mentions: mentions)
        pending.append(item)
        choiceQuestion = nil
        mentions = []
        dismissSuggestions()
        attachments.clear()
        text = ""
        selection = NSRange(location: 0, length: 0)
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
    let agents: [Conversation]
    let currentID: String?
    let tint: ChatTint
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
        .padding(.vertical, 3)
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
        let matches = agents.filter { agent in
            agent.id != currentID && !draft.mentions.contains { $0.id == agent.id }
                && (query.search.isEmpty || agent.name.localizedStandardContains(query.search))
        }

        if !matches.isEmpty {
            let height = max(44, suggestionHeight)
            let rows = verticalSizeClass == .compact ? 1 : max(1, Int(132 / height))

            ScrollView {
                LazyVStack(spacing: 0) {
                    ForEach(matches) { agent in
                        suggestion(agent, query: query, height: height)
                    }
                }
            }
            .frame(height: CGFloat(min(rows, matches.count)) * height)
            .scrollBounceBehavior(.basedOnSize)
            .padding(.top, 4)
            .padding(.leading, 12)
            .padding(.trailing, 3)
            .compositingGroup()
            .transition(.opacity)
        }
    }

    private func suggestion(_ agent: Conversation, query: MentionQuery, height: CGFloat) -> some View {
        Button {
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.18)) { draft.select(agent, for: query) }
        } label: {
            HStack(spacing: 13) {
                AgentAvatar(agent: agent, size: 26)
                HStack(alignment: .firstTextBaseline, spacing: 3) {
                    Text(verbatim: agent.name).lineLimit(1)
                    Text(verbatim: agent.id)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .fixedSize()
                }
                Spacer(minLength: 0)
            }
            .padding(.trailing, 14)
            .frame(height: height)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint("Mention this agent")
    }

    private func field(enabled: Bool) -> some View {
        HStack(alignment: .bottom, spacing: 4) {
            AttachmentMenu(attachments: draft.attachments)

            MessageField(draft: draft, text: draft.text, replyID: draft.reply?.id, agents: agents, submit: submit)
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
                ComposerIcon(name: "arrow.up", tint: enabled ? tint : nil)
                    .foregroundStyle(enabled ? tint.foreground : Color(.secondaryLabel))
                    .animation(reduceMotion ? nil : .smooth(duration: 0.18), value: enabled)
            }
            .buttonStyle(SendPress())
            .accessibilityLabel("Send")
            .keyboardShortcut(.return, modifiers: .command)
            .disabled(!enabled)
        }
        .padding(.horizontal, 3)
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

private struct MessageField: UIViewRepresentable {
    let draft: MessageDraft
    let text: String
    let replyID: String?
    let agents: [Conversation]
    let submit: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var movement: Animation? { reduceMotion ? nil : .messageMovement }

    func makeUIView(context: Context) -> Editor {
        let view = Editor()
        view.delegate = view
        view.textStorage.delegate = view
        view.backgroundColor = .clear
        view.font = .preferredFont(forTextStyle: .body)
        view.adjustsFontForContentSizeCategory = true
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.accessibilityLabel = "Message"
        view.returnKeyType = view.traitCollection.userInterfaceIdiom == .pad ? .send : .default
        view.registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (view: Editor, _) in
            view.font = view.bodyFont
            view.styleMentions()
        }

        return view
    }

    func updateUIView(_ view: Editor, context: Context) {
        let focus = replyID != nil && view.field?.replyID != replyID
        view.field = self
        view.sync(draft.text, selection: draft.selection)
        if focus, view.window != nil { view.becomeFirstResponder() }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: Editor, context: Context) -> CGSize? {
        guard let width = proposal.width else { return nil }

        let font = uiView.bodyFont
        let size = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        let available = max(ceil(font.lineHeight), proposal.height ?? .greatestFiniteMagnitude)
        return CGSize(width: width, height: min(size.height, ceil(font.lineHeight * 6), available))
    }

    final class Editor: UITextView, UITextViewDelegate, @MainActor NSTextStorageDelegate {
        var field: MessageField?

        private var opened = false
        private var syncing = false
        private var styled = false
        private var editorHeight: CGFloat = 0

        func sync(_ value: String, selection: NSRange) {
            guard markedTextRange == nil else { return }

            syncing = true
            defer { syncing = false }
            let replaced = !text.utf8.elementsEqual(value.utf8)
            if replaced { text = value }
            styleMentions()
            if replaced, selectedRange != selection { selectedRange = selection }
        }

        var bodyFont: UIFont { .preferredFont(forTextStyle: .body, compatibleWith: traitCollection) }

        func styleMentions() {
            guard markedTextRange == nil, let field else { return }

            let mentions = field.draft.mentions
            guard styled || !mentions.isEmpty else { return }

            styled = !mentions.isEmpty
            font = bodyFont
            textColor = .label
            textStorage.beginEditing()
            for mention in mentions where mention.range.upperBound <= textStorage.length {
                style(mention, tint: field.agents.first { $0.id == mention.id }?.tint ?? .blue)
            }
            textStorage.endEditing()
            typingAttributes = [.font: bodyFont, .foregroundColor: UIColor.label]
        }

        private func style(_ mention: AgentMention, tint: ChatTint) {
            let size = bodyFont.pointSize
            let color = UIColor { UIColor(tint.readable(dark: $0.userInterfaceStyle == .dark)) }
            let hidden: [NSAttributedString.Key: Any] = [
                .font: UIFont.systemFont(ofSize: 0.1), .foregroundColor: UIColor.clear,
            ]
            let name = NSRange(location: mention.offset + 1, length: mention.name.utf16.count)
            let sign = NSRange(location: name.upperBound + 1, length: 1)
            let number = NSRange(location: sign.upperBound, length: mention.range.upperBound - sign.upperBound)

            textStorage.addAttributes(hidden, range: NSRange(location: mention.offset, length: 1))
            textStorage.addAttributes(hidden, range: sign)
            textStorage.addAttributes([.font: UIFont.systemFont(ofSize: size, weight: .semibold), .foregroundColor: color], range: name)
            textStorage.addAttribute(.font, value: UIFont.systemFont(ofSize: size * 0.3), range: NSRange(location: name.upperBound, length: 1))
            textStorage.addAttributes(
                [.font: UIFont.systemFont(ofSize: size * 0.72, weight: .medium), .foregroundColor: color.withAlphaComponent(0.8)],
                range: number
            )
        }

        func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            guard markedTextRange == nil, let mentions = field?.draft.mentions, !mentions.isEmpty else { return true }

            let edit = mentions.covering(range)
            guard edit != range else { return true }

            selectedRange = edit
            if text.isEmpty { deleteBackward() } else { insertText(text) }
            return false
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            guard editorHeight != bounds.height else { return }

            editorHeight = bounds.height
            if isFirstResponder, field?.draft.query != nil { scrollRangeToVisible(selectedRange) }
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard window != nil, !opened else { return }

            opened = true
            if field?.draft.focusOnOpen == true || field?.replyID != nil { becomeFirstResponder() }
        }

        override var keyCommands: [UIKeyCommand]? {
            guard markedTextRange == nil else { return nil }

            let send = UIKeyCommand(input: "\r", modifierFlags: [], action: #selector(sendMessage))
            let newline = UIKeyCommand(input: "\r", modifierFlags: .shift, action: #selector(insertLine))
            send.wantsPriorityOverSystemBehavior = true
            newline.wantsPriorityOverSystemBehavior = true

            guard field?.draft.query != nil else { return [send, newline] }

            let close = UIKeyCommand(input: UIKeyCommand.inputEscape, modifierFlags: [], action: #selector(closeSuggestions))
            close.wantsPriorityOverSystemBehavior = true

            return [send, newline, close]
        }

        @objc private func closeSuggestions() {
            guard let field else { return }

            withAnimation(field.movement) { field.draft.dismissSuggestions() }
        }

        @objc private func sendMessage() {
            guard markedTextRange == nil else { return }

            field?.submit()
            if let draft = field?.draft, draft.text.isEmpty { sync("", selection: draft.selection) }
        }

        @objc private func insertLine() {
            super.insertText("\n")
        }

        override func insertText(_ text: String) {
            if text == "\n", returnKeyType == .send, markedTextRange == nil {
                sendMessage()
            } else {
                super.insertText(text)
            }
        }

        func textStorage(_ storage: NSTextStorage, didProcessEditing actions: NSTextStorage.EditActions,
                         range: NSRange, changeInLength delta: Int) {
            guard !syncing, actions.contains(.editedCharacters), let field else { return }

            let replaced = NSRange(location: range.location, length: range.length - delta)
            withAnimation(field.movement) { field.draft.edit(storage.string, replacing: replaced) }
        }

        func textViewDidChange(_ textView: UITextView) {
            styleMentions()
            textViewDidChangeSelection(textView)
        }

        func textViewDidChangeSelection(_ textView: UITextView) {
            guard !syncing, let field else { return }

            let mentions = field.draft.mentions
            let snapped = mentions.snapping(selectedRange, from: field.draft.selection)
            guard markedTextRange != nil || snapped == selectedRange else {
                selectedRange = snapped
                return
            }
            if !mentions.isEmpty { typingAttributes = [.font: bodyFont, .foregroundColor: UIColor.label] }

            withAnimation(field.movement) {
                field.draft.move(to: selectedRange, composing: markedTextRange != nil)
            }
        }

        func textViewDidEndEditing(_ textView: UITextView) {
            field?.draft.dismissSuggestions()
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

struct ComposerIcon: View {
    let name: String
    var tint: ChatTint?

    var body: some View {
        Image(systemName: name)
            .font(.system(size: 17, weight: .semibold))
            .frame(width: 36, height: 36)
            .background(tint?.color ?? Color(.tertiarySystemFill), in: Circle())
            .frame(width: 44, height: 44)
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
