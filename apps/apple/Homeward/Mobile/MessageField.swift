#if os(iOS)
import SwiftUI
import UniformTypeIdentifiers

struct MessageField: UIViewRepresentable {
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
        view.font = view.bodyFont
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

        var bodyFont: UIFont { UIFont.preferredFont(forTextStyle: .body, compatibleWith: traitCollection).rounded }

        func styleMentions() {
            guard markedTextRange == nil, let field else { return }

            let mentions = field.draft.mentions
            guard styled || !mentions.isEmpty else { return }

            styled = !mentions.isEmpty
            font = bodyFont
            textColor = .ink
            textStorage.beginEditing()
            for mention in mentions where mention.range.upperBound <= textStorage.length {
                let tint = field.agents.first { $0.id == mention.id }?.tint ?? .teal
                textStorage.style(mention, size: bodyFont.pointSize, color: tint.name)
            }
            textStorage.endEditing()
            typingAttributes = [.font: bodyFont, .foregroundColor: UIColor.ink]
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

        override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
            if action == #selector(paste(_:)),
               UIPasteboard.general.types(forItemSet: nil)?.contains(where: { UTType.picture(in: $0) != nil }) == true {
                return true
            }
            return super.canPerformAction(action, withSender: sender)
        }

        override func paste(_ sender: Any?) {
            let pictures = UIPasteboard.general.itemProviders.filter {
                UTType.picture(in: $0.registeredTypeIdentifiers) != nil
            }
            guard !pictures.isEmpty, let attachments = field?.draft.attachments else {
                super.paste(sender)
                return
            }

            let photos = pictures.map { picture in
                Task { @MainActor in
                    try await withCheckedThrowingContinuation { continuation in
                        _ = picture.loadTransferable(type: SelectedPhoto.self) { photo in
                            continuation.resume(with: photo.map(\.attachment))
                        }
                    }
                }
            }
            attachments.add(count: photos.count) { try await photos[$0].value }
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
            if !mentions.isEmpty { typingAttributes = [.font: bodyFont, .foregroundColor: UIColor.ink] }

            withAnimation(field.movement) {
                field.draft.move(to: selectedRange, composing: markedTextRange != nil)
            }
        }

        func textViewDidEndEditing(_ textView: UITextView) {
            field?.draft.dismissSuggestions()
        }
    }
}
#endif
