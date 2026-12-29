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
let removeButton: CGFloat = 18
let suggestionInset = EdgeInsets(top: 5, leading: 5, bottom: 0, trailing: 5)
let suggestionPadding = EdgeInsets(top: 0, leading: 2, bottom: 0, trailing: 10)
let suggestionAvatar: CGFloat = 28
let suggestionSpacing: CGFloat = 6
let reactionSize: CGFloat = 22
let reactionSymbol: CGFloat = 12
let reactionOffset = CGSize(width: 10, height: -12)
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
let removeButton: CGFloat = 26
let suggestionInset = EdgeInsets(top: 4, leading: 12, bottom: 0, trailing: 3)
let suggestionPadding = EdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 14)
let suggestionAvatar: CGFloat = 32
let suggestionSpacing: CGFloat = 13
let reactionSize: CGFloat = 30
let reactionSymbol: CGFloat = 17
let reactionOffset = CGSize(width: 16, height: -14)
#endif

extension PlatformColor {
    static let ink = adaptive(light: 0x0B2F3C, dark: 0xF3EFE7)
    static let surface = adaptive(light: 0xF8F6F1, dark: 0x0A2631)
}

extension Color {
    static let brand = Color("AccentColor")
    static let surface = Color(light: 0xF8F6F1, dark: 0x0A2631)
    static let sidebar = Color(light: 0xEEEAE2, dark: 0x071D26)
    static let selectedRow = Color(light: 0xDFD9CD, dark: 0x17414F)
    static let card = Color(light: 0xFEFDFA, dark: 0x0E303D)
    static let incomingBubble = Color(light: 0xE8E3D9, dark: 0x143A48)
    static let line = Color(light: 0xD8D2C6, dark: 0x235160)
    static let ink = Color(light: 0x0B2F3C, dark: 0xF3EFE7)
    static let quiet = Color(light: 0x48606A, dark: 0xA6BBBC)
    static let badge = Color(light: 0x00728B, dark: 0xFFD36B)
    static let badgeText = Color(light: 0xFFFFFF, dark: 0x2F2002)
}

extension PlatformFont {
    static func rounded(ofSize size: CGFloat, weight: Weight = .regular) -> PlatformFont {
        systemFont(ofSize: size, weight: weight).rounded
    }

    var rounded: PlatformFont {
        #if os(macOS)
        fontDescriptor.withDesign(.rounded).flatMap { PlatformFont(descriptor: $0, size: 0) } ?? self
        #else
        fontDescriptor.withDesign(.rounded).map { PlatformFont(descriptor: $0, size: 0) } ?? self
        #endif
    }
}

struct SettingsForm<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        Form {
            #if os(macOS)
            content
            #else
            Group { content }.listRowBackground(Color.card)
            #endif
        }
        .scrollContentBackground(.hidden)
        .pageBackground()
        #if os(macOS)
        .toolbarBackground(Color.surface, for: .windowToolbar)
        .toolbarBackgroundVisibility(.visible, for: .windowToolbar)
        #endif
    }
}

extension View {
    func homewardStyle() -> some View {
        #if os(macOS)
        fontDesign(.rounded).foregroundStyle(Color.ink)
        #else
        fontDesign(.rounded).homewardText()
        #endif
    }

    func homewardText() -> some View {
        foregroundStyle(Color.ink, Color.quiet)
    }

    /// Fills behind the keyboard too. A plain color background stops at its top edge.
    func pageBackground(_ color: Color = .surface) -> some View {
        background { color.ignoresSafeArea() }
    }

    func homewardSheet() -> some View {
        #if os(macOS)
        background { SheetWindowColor() }
        #else
        self
        #endif
    }

    @ViewBuilder
    func destructiveText() -> some View {
        #if os(iOS)
        modifier(DestructiveText())
        #else
        self
        #endif
    }

    func prominentButton() -> some View {
        buttonStyle(.borderedProminent).tint(Color.ink).foregroundStyle(Color.surface)
    }

    @ViewBuilder
    func sheetSize(height: CGFloat = 460) -> some View {
        #if os(macOS)
        formStyle(.grouped).frame(width: 480, height: height).homewardSheet()
        #else
        self
        #endif
    }
}

#if os(iOS)
private struct DestructiveText: ViewModifier {
    @Environment(\.isEnabled) private var enabled

    func body(content: Content) -> some View {
        content.foregroundStyle(enabled ? Color.red : Color.quiet)
    }
}

enum NavigationTitles {
    @MainActor static func style() {
        let bar = UINavigationBar.appearance()
        let title = PlatformFont.systemFont(ofSize: 17, weight: .semibold).rounded
        let large = PlatformFont.systemFont(ofSize: 34, weight: .bold).rounded
        bar.titleTextAttributes = [
            .font: UIFontMetrics(forTextStyle: .headline).scaledFont(for: title), .foregroundColor: PlatformColor.ink
        ]
        bar.largeTitleTextAttributes = [
            .font: UIFontMetrics(forTextStyle: .largeTitle).scaledFont(for: large), .foregroundColor: PlatformColor.ink
        ]
    }
}
#endif

#if os(macOS)
private struct SheetWindowColor: NSViewRepresentable {
    func makeNSView(context: Context) -> Painter { Painter() }
    func updateNSView(_ view: Painter, context: Context) {}

    final class Painter: NSView {
        private let fill = NSBox()

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            fill.removeFromSuperview()
            guard let content = window?.contentView, let frame = content.superview else { return }

            fill.boxType = .custom
            fill.borderWidth = 0
            fill.fillColor = .surface
            fill.frame = frame.bounds
            fill.autoresizingMask = [.width, .height]
            frame.addSubview(fill, positioned: .below, relativeTo: content)
        }
    }
}
#endif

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
