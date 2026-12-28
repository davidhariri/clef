#if os(macOS)
import SwiftUI
import UniformTypeIdentifiers

struct MessageField: NSViewRepresentable {
    let draft: MessageDraft
    let text: String
    let replyID: String?
    let agents: [Conversation]
    let submit: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var movement: Animation? { reduceMotion ? nil : .messageMovement }

    func makeNSView(context: Context) -> NSScrollView {
        let editor = Editor(usingTextLayoutManager: false)
        editor.delegate = editor
        editor.textStorage?.delegate = editor
        editor.font = editor.bodyFont
        editor.textColor = .ink
        editor.isRichText = false
        editor.importsGraphics = false
        editor.allowsUndo = true
        editor.drawsBackground = false
        editor.isContinuousSpellCheckingEnabled = true
        editor.textContainerInset = .zero
        editor.textContainer?.lineFragmentPadding = 0
        editor.textContainer?.widthTracksTextView = true
        editor.isVerticallyResizable = true
        editor.autoresizingMask = .width
        editor.setAccessibilityLabel("Message")

        let scroll = NSScrollView()
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.verticalScrollElasticity = .none
        scroll.documentView = editor
        return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        guard let editor = scroll.documentView as? Editor else { return }

        let focus = replyID != nil && editor.field?.replyID != replyID
        editor.field = self
        editor.sync(draft.text, selection: draft.selection)
        if focus { editor.window?.makeFirstResponder(editor) }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: NSScrollView, context: Context) -> CGSize? {
        guard let width = proposal.width, width.isFinite, let editor = nsView.documentView as? Editor else { return nil }

        let height = editor.height(for: width)
        return CGSize(width: width, height: min(height, proposal.height ?? height))
    }

    final class Editor: NSTextView, NSTextViewDelegate, @MainActor NSTextStorageDelegate {
        var field: MessageField?

        private var opened = false
        private var syncing = false
        private var styled = false

        var bodyFont: NSFont { NSFont.preferredFont(forTextStyle: .body).rounded }

        func height(for width: CGFloat) -> CGFloat {
            let line = ceil(bodyFont.ascender - bodyFont.descender + bodyFont.leading)
            let content = NSMutableAttributedString(attributedString: attributedString())
            if content.length == 0 || string.hasSuffix("\n") {
                content.append(NSAttributedString(string: " ", attributes: [.font: bodyFont]))
            }
            let bounds = content.boundingRect(with: CGSize(width: width, height: .greatestFiniteMagnitude),
                                              options: [.usesLineFragmentOrigin, .usesFontLeading])
            return min(max(line, ceil(bounds.height)), line * 10)
        }

        func sync(_ value: String, selection: NSRange) {
            guard !hasMarkedText() else { return }

            syncing = true
            defer { syncing = false }
            let replaced = !string.utf8.elementsEqual(value.utf8)
            if replaced {
                string = value
                undoManager?.removeAllActions(withTarget: self)
            }
            styleMentions()
            if replaced, selectedRange() != selection { setSelectedRange(selection) }
        }

        func styleMentions() {
            guard !hasMarkedText(), let field, let textStorage else { return }

            let mentions = field.draft.mentions
            guard styled || !mentions.isEmpty else { return }

            styled = !mentions.isEmpty
            textStorage.beginEditing()
            textStorage.setAttributes([.font: bodyFont, .foregroundColor: NSColor.ink],
                                      range: NSRange(location: 0, length: textStorage.length))
            for mention in mentions where mention.range.upperBound <= textStorage.length {
                let tint = field.agents.first { $0.id == mention.id }?.tint ?? .teal
                textStorage.style(mention, size: bodyFont.pointSize, color: tint.name)
            }
            textStorage.endEditing()
            typingAttributes = [.font: bodyFont, .foregroundColor: NSColor.ink]
        }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            guard let window, !opened else { return }

            opened = true
            if NSApp.currentEvent?.type != .keyDown || field?.draft.focusOnOpen == true { window.makeFirstResponder(self) }
        }

        func textView(_ textView: NSTextView, shouldChangeTextIn range: NSRange, replacementString text: String?) -> Bool {
            guard !hasMarkedText(), let text, let mentions = field?.draft.mentions, !mentions.isEmpty else { return true }

            let edit = mentions.covering(range)
            guard edit != range else { return true }

            insertText(text, replacementRange: edit)
            return false
        }

        func textView(_ textView: NSTextView, doCommandBy command: Selector) -> Bool {
            guard let field, !hasMarkedText() else { return false }
            if choose(command) { return true }

            switch command {
            case #selector(insertNewline):
                if NSApp.currentEvent?.modifierFlags.contains(.shift) == true { return false }
                field.submit()
                return true
            case #selector(cancelOperation):
                withAnimation(field.movement) { field.draft.reply = nil }
                return true
            default:
                return false
            }
        }

        private func choose(_ command: Selector) -> Bool {
            guard let field, let query = field.draft.query else { return false }

            let matches = field.draft.suggestions(from: field.agents)
            guard !matches.isEmpty else { return false }

            switch command {
            case #selector(moveUp): field.draft.highlight(-1, of: matches.count)
            case #selector(moveDown): field.draft.highlight(1, of: matches.count)
            case #selector(insertNewline), #selector(insertTab):
                field.draft.select(matches[field.draft.highlighted], for: query)
            case #selector(cancelOperation): withAnimation(field.movement) { field.draft.dismissSuggestions() }
            default: return false
            }
            return true
        }

        func textStorage(_ storage: NSTextStorage, didProcessEditing actions: NSTextStorageEditActions,
                         range: NSRange, changeInLength delta: Int) {
            guard !syncing, actions.contains(.editedCharacters), let field else { return }

            let replaced = NSRange(location: range.location, length: range.length - delta)
            withAnimation(field.movement) { field.draft.edit(storage.string, replacing: replaced) }
        }

        func textDidChange(_ notification: Notification) {
            styleMentions()
            textViewDidChangeSelection(notification)
        }

        func textViewDidChangeSelection(_ notification: Notification) {
            guard !syncing, let field else { return }

            let mentions = field.draft.mentions
            let snapped = mentions.snapping(selectedRange(), from: field.draft.selection)
            guard hasMarkedText() || snapped == selectedRange() else {
                setSelectedRange(snapped)
                return
            }
            if !mentions.isEmpty { typingAttributes = [.font: bodyFont, .foregroundColor: NSColor.ink] }

            withAnimation(field.movement) { field.draft.move(to: selectedRange(), composing: hasMarkedText()) }
        }

        func textDidEndEditing(_ notification: Notification) {
            field?.draft.dismissSuggestions()
        }

        override var readablePasteboardTypes: [NSPasteboard.PasteboardType] {
            [.fileURL] + super.readablePasteboardTypes + NSImage.imageTypes.map { NSPasteboard.PasteboardType($0) }
        }

        override func paste(_ sender: Any?) {
            let pasteboard = NSPasteboard.general
            let pictures = (pasteboard.pasteboardItems ?? []).compactMap { item in
                UTType.picture(in: item.types.map(\.rawValue)).flatMap { item.data(forType: .init($0)) }
            }
            guard pasteboard.availableType(from: [.fileURL]) == nil, !pictures.isEmpty,
                  let attachments = field?.draft.attachments else {
                super.paste(sender)
                return
            }

            attachments.add(count: pictures.count) { try await AttachmentProcessor.shared.photo(pictures[$0]) }
        }

        override func readSelection(from pasteboard: NSPasteboard, type: NSPasteboard.PasteboardType) -> Bool {
            guard type == .fileURL || UTType(type.rawValue)?.conforms(to: .image) == true,
                  let attachments = field?.draft.attachments else {
                return super.readSelection(from: pasteboard, type: type)
            }

            if let files = pasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL],
               !files.isEmpty {
                attachments.add(files)
                return true
            }

            guard let picture = pasteboard.data(forType: type) else { return false }
            attachments.add(count: 1) { _ in try await AttachmentProcessor.shared.photo(picture) }
            return true
        }
    }
}
#endif
