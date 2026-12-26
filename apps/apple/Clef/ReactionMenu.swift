import SwiftUI

struct MessageMenuSource: PreferenceKey {
    let bounds: Anchor<CGRect>
    let outgoing: Bool
    let menu: ReactionMenu

    static var defaultValue: MessageMenuSource? { nil }

    static func reduce(value: inout MessageMenuSource?, nextValue: () -> MessageMenuSource?) {
        value = value ?? nextValue()
    }
}

struct MessageMenuOverlay: ViewModifier {
    let composerHeight: CGFloat
    @Environment(\.layoutDirection) private var direction

    private func bottom(_ proxy: GeometryProxy) -> CGFloat {
        if #available(iOS 27.1, *), !proxy.reservedRegions(kind: .division).isEmpty { return 0 }
        return composerHeight
    }

    func body(content: Content) -> some View {
        content.overlayPreferenceValue(MessageMenuSource.self) { source in
            if let source {
                GeometryReader { proxy in
                    let bubble = proxy[source.bounds]
                    let outgoing = source.outgoing
                    let right = outgoing == (direction == .leftToRight)
                    let width = min(280, max(0, proxy.size.width - 16))
                    let inset = right ? proxy.size.width - bubble.maxX : bubble.minX
                    let top = proxy.safeAreaInsets.top + 8
                    let end = proxy.size.height - bottom(proxy) - 8
                    let above = bubble.minY - top > end - bubble.maxY

                    Color.clear
                        .contentShape(Rectangle())
                        .onTapGesture { source.menu.dismiss() }
                        .accessibilityHidden(true)
                        .overlay(alignment: outgoing ? .topTrailing : .topLeading) {
                            source.menu
                                .frame(width: width)
                                .padding(outgoing ? .trailing : .leading, max(8, min(inset, proxy.size.width - width - 8)))
                                .alignmentGuide(.top) { size in
                                    let y = above ? bubble.minY - 14 - size.height : bubble.maxY + 10
                                    return -max(top, min(y, end - size.height))
                                }
                        }
                }
                .transition(.opacity)
            }
        }
    }
}

struct ReactionMenu: View {
    static let quick = ["👍", "👎", "❤️", "😂", "🎉"]
    private static let more = Array("😮😢😍🔥👏🙏🥹🤣😭🤔😅😬🙂🙃😎🤯🥳😡💯✅👀🚀💪🤝🫡🤩😊😴🤷👌").map(String.init)

    let selected: String?
    let canReact: Bool
    let choose: (String) -> Void
    let reply: (() -> Void)?
    let copy: (() -> Void)?
    let dismiss: () -> Void
    @State private var expanded = false
    @ScaledMetric(relativeTo: .body) private var actionHeight: CGFloat = 44

    private var rowHeight: CGFloat { max(44, min(60, actionHeight)) }

    static func label(_ emoji: String, selected: String?) -> String {
        selected == emoji ? "Remove \(emoji) reaction" : "React with \(emoji)"
    }

    var body: some View {
        VStack(spacing: 0) {
            if canReact {
                HStack(spacing: 0) {
                    ForEach(Self.quick, id: \.self, content: choice)
                    Button {
                        withAnimation(.easeOut(duration: 0.16)) { expanded.toggle() }
                    } label: {
                        Image(systemName: expanded ? "chevron.up" : "face.smiling")
                            .font(.system(size: 20))
                            .foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel(expanded ? "Fewer emoji" : "More emoji")
                }
                Divider().padding(.horizontal, 8).padding(.vertical, 4)
            }

            if expanded && canReact {
                ScrollView {
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 0), count: 6), spacing: 0) {
                        ForEach(Self.more, id: \.self, content: choice)
                    }
                }
                .frame(height: rowHeight * (copy == nil ? 1 : 2))
            } else {
                if let reply { action("Reply", icon: "arrowshape.turn.up.left", run: reply) }
                if let copy { action("Copy", icon: "doc.on.doc", run: copy) }
            }
        }
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .padding(8)
        .background {
            RoundedRectangle(cornerRadius: 24)
                .fill(Color(.secondarySystemGroupedBackground))
                .shadow(color: .black.opacity(0.14), radius: 12, y: 4)
                .overlay(RoundedRectangle(cornerRadius: 24).strokeBorder(.quaternary, lineWidth: 0.5))
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape, dismiss)
    }

    private func choice(_ emoji: String) -> some View {
        Button {
            dismiss()
            choose(emoji)
        } label: {
            Text(verbatim: emoji)
                .font(.system(size: 23))
                .frame(width: 38, height: 38)
                .background(selected == emoji ? Color.accentColor.opacity(0.17) : .clear, in: Circle())
                .frame(maxWidth: .infinity, minHeight: 44)
                .contentShape(Rectangle())
        }
        .accessibilityLabel(Self.label(emoji, selected: selected))
        .accessibilityAddTraits(selected == emoji ? .isSelected : [])
    }

    private func action(_ title: String, icon: String, run: @escaping () -> Void) -> some View {
        Button {
            dismiss()
            run()
        } label: {
            Label(title, systemImage: icon)
                .padding(.horizontal, 12)
                .frame(maxWidth: .infinity, minHeight: rowHeight, alignment: .leading)
                .contentShape(Rectangle())
        }
    }
}
