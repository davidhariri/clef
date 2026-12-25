import SwiftUI

@MainActor @Observable
final class MessageDraft {
    struct Outgoing {
        enum Delivery: Equatable {
            case queued, accepted, failed(ChatError)
        }

        let key = UUID()
        let message: Snapshot.Message
        let body: Data
        var delivery = Delivery.queued

        init(_ text: String) throws {
            body = try ChatAPI.messageBody(text)
            message = Snapshot.Message(
                id: key.uuidString, requestId: key.uuidString, role: "user", state: "complete", text: text,
                name: nil, result: nil, input: nil, output: nil, cached: nil, tokensPerSecond: nil,
                turnLatencyMs: nil, previous: nil
            )
        }
    }

    var text = ""
    var focusOnOpen = false
    private(set) var pending: [Outgoing] = []
    @ObservationIgnored private var delivery: Task<Void, Never>?

    var isEmpty: Bool { text.isEmpty && pending.isEmpty && delivery == nil }

    func submit(_ message: String, to api: ChatAPI) throws {
        pending.append(try Outgoing(message))
        text = ""
        sendNext(to: api)
    }

    func reconcile(_ messages: [Snapshot.Message]) {
        guard !pending.isEmpty else { return }

        let keys = Set(pending.map { $0.key.uuidString })
        let placed = keys.intersection(messages.reversed().lazy.filter { $0.role == "user" }.compactMap(\.requestId))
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
                try await api.send(next.body, key: next.key, installation: ReplyNotifications.shared.installation)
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
    @Bindable var draft: MessageDraft
    let api: ChatAPI?
    let tint: ChatTint
    @State private var sendError: String?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let enabled = canSend

        HStack(alignment: .bottom, spacing: 2) {
            MessageField(text: $draft.text, focusOnOpen: draft.focusOnOpen, submit: submit)
                .overlay(alignment: .topLeading) {
                    if draft.text.isEmpty {
                        Text("Message").foregroundStyle(Color(.placeholderText))
                            .allowsHitTesting(false)
                            .accessibilityHidden(true)
                    }
                }
                .padding(.vertical, 11)

            Button(action: submit) {
                Image(systemName: "arrow.up")
                    .font(.system(size: 18, weight: .bold))
                    .foregroundStyle(enabled ? tint.foreground : Color(.secondaryLabel))
                    .frame(width: 36, height: 36)
                    .modifier(SendSurface(tint: enabled ? tint.color : nil))
                    .animation(reduceMotion ? nil : .smooth(duration: 0.18)) { button in
                        button.scaleEffect(enabled || reduceMotion ? 1 : 0.9)
                    }
                    .frame(width: 44, height: 44)
                    .contentShape(Circle())
            }
            .buttonStyle(SendPress())
            .accessibilityLabel("Send")
            .keyboardShortcut(.return, modifiers: .command)
            .disabled(!enabled)
        }
        .padding(.leading, 17)
        .padding(.trailing, 3)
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

    private var canSend: Bool {
        api != nil && !text.isEmpty
    }

    private var text: String {
        draft.text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func submit() {
        guard let api, !text.isEmpty else { return }

        do {
            try withAnimation(reduceMotion ? nil : .smooth(duration: 0.28)) {
                try draft.submit(text, to: api)
            }
        } catch {
            sendError = error.localizedDescription
        }
    }
}

private struct MessageField: UIViewRepresentable {
    @Binding var text: String
    let focusOnOpen: Bool
    let submit: () -> Void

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
        view.field = self
        if view.text != text { view.text = text }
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
            if field?.focusOnOpen == true { becomeFirstResponder() }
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

        override func insertText(_ text: String) {
            if text == "\n", returnKeyType == .send, markedTextRange == nil {
                sendMessage()
            } else {
                super.insertText(text)
            }
        }

        func textViewDidChange(_ textView: UITextView) {
            field?.text = textView.text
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

private struct SendSurface: ViewModifier {
    let tint: Color?

    func body(content: Content) -> some View {
        surface(content)
            .overlay {
                Circle().fill(
                    LinearGradient(
                        colors: [.white.opacity(0.26), .clear, .black.opacity(0.08)],
                        startPoint: .top, endPoint: .bottom
                    )
                )
                .allowsHitTesting(false)
            }
    }

    @ViewBuilder
    private func surface(_ content: Content) -> some View {
        if #available(iOS 26, *) {
            content.glassEffect(.regular.tint(tint).interactive(tint != nil), in: Circle())
        } else {
            content
                .background((tint ?? Color(.quaternarySystemFill)).opacity(0.94), in: Circle())
                .background(.regularMaterial, in: Circle())
                .overlay(Circle().strokeBorder(.white.opacity(0.3)))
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
