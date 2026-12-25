import SwiftUI

struct MessageComposer: View {
    let api: ChatAPI?
    let status: String?
    let responding: Bool

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var sending = false
    @State private var draft = ""
    @State private var sendError: String?
    @State private var sendKey = UUID()

    var body: some View {
        let enabled = canSend

        VStack(spacing: 8) {
            if let note = sendError ?? status {
                Text(note).font(.footnote).foregroundStyle(.secondary)
            }

            HStack(alignment: .bottom, spacing: 2) {
                MessageField(text: input, submit: submit)
                    .overlay(alignment: .topLeading) {
                        if input.wrappedValue.isEmpty {
                            Text("Message").foregroundStyle(Color(.placeholderText))
                                .allowsHitTesting(false)
                                .accessibilityHidden(true)
                        }
                    }
                    .padding(.vertical, 11)
                    .animation(reduceMotion ? nil : .smooth(duration: 0.22), value: sending)

                Button(action: submit) {
                    Image(systemName: "arrow.up")
                        .font(.system(size: 18, weight: .bold))
                        .foregroundStyle(enabled ? Color.white : Color(.secondaryLabel))
                        .frame(width: 36, height: 36)
                        .background(enabled ? Color.sendBlue : Color(.quaternarySystemFill), in: Circle())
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
        }
    }

    private var input: Binding<String> {
        Binding {
            sending ? "" : draft
        } set: { value in
            guard !sending, draft != value else { return }

            draft = value
            sendKey = UUID()
            sendError = nil
        }
    }

    private var canSend: Bool {
        api != nil && !sending && !responding && !text.isEmpty
    }

    private var text: String {
        draft.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func submit() {
        Task { await send() }
    }

    private func send() async {
        guard let api, canSend else { return }

        sending = true
        sendError = nil
        defer { sending = false }

        do {
            try await api.send(text, key: sendKey)
            draft = ""
            sendKey = UUID()
        } catch {
            sendError = (error as? ChatError)?.errorDescription ?? "Send not confirmed. Tap Send to retry."
        }
    }
}

private struct MessageField: UIViewRepresentable {
    @Binding var text: String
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

private struct SendPress: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.88 : 1)
            .opacity(configuration.isPressed ? 0.78 : 1)
            .animation(reduceMotion ? nil : .smooth(duration: 0.14), value: configuration.isPressed)
    }
}
