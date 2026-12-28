import SwiftUI

#if os(macOS)
let targetSize: CGFloat = 28
let bubbleRadius: CGFloat = 16
let bubblePadding = EdgeInsets(top: 7, leading: 12, bottom: 7, trailing: 12)
let minimumReplyHeight: CGFloat = 30
let transcriptMargin: CGFloat = 20
let bubbleWidth: CGFloat? = 480
let composerButton: CGFloat = 28
let composerSymbol: CGFloat = 13
let composerInset: CGFloat = 5
let composerTextInset: CGFloat = 6
let composerRadius: CGFloat = 19
let suggestionInset = EdgeInsets(top: 5, leading: 5, bottom: 0, trailing: 5)
let suggestionPadding = EdgeInsets(top: 0, leading: 2, bottom: 0, trailing: 10)
let suggestionAvatar: CGFloat = 24
let suggestionSpacing: CGFloat = 6
let reactionSize: CGFloat = 22
let reactionSymbol: CGFloat = 12
let reactionOffset = CGSize(width: 10, height: -12)

extension Color {
    static let surface = Color(nsColor: .windowBackgroundColor)
    static let card = Color(nsColor: .controlBackgroundColor)
    static let incomingBubble = Color(nsColor: .systemGray).mix(with: Color(nsColor: .windowBackgroundColor), by: 0.84)
}
#else
let targetSize: CGFloat = 44
let bubbleRadius: CGFloat = 20
let bubblePadding = EdgeInsets(top: 10, leading: 14, bottom: 10, trailing: 14)
let minimumReplyHeight: CGFloat = 40
let transcriptMargin: CGFloat = 16
let bubbleWidth: CGFloat? = nil
let composerButton: CGFloat = 36
let composerSymbol: CGFloat = 17
let composerInset: CGFloat = 3
let composerTextInset: CGFloat = 11
let composerRadius: CGFloat = 25
let suggestionInset = EdgeInsets(top: 4, leading: 12, bottom: 0, trailing: 3)
let suggestionPadding = EdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 14)
let suggestionAvatar: CGFloat = 26
let suggestionSpacing: CGFloat = 13
let reactionSize: CGFloat = 30
let reactionSymbol: CGFloat = 17
let reactionOffset = CGSize(width: 16, height: -14)

extension Color {
    static let surface = Color(.systemBackground)
    static let card = Color(.secondarySystemGroupedBackground)
    static let incomingBubble = Color(.systemGray6)
}
#endif

extension View {
    @ViewBuilder
    func sheetSize(height: CGFloat = 460) -> some View {
        #if os(macOS)
        formStyle(.grouped).frame(width: 480, height: height)
        #else
        self
        #endif
    }
}

enum Clipboard {
    @MainActor static func copy(_ text: String) {
        #if os(macOS)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        #else
        UIPasteboard.general.string = text
        #endif
    }
}
