import SwiftUI

struct AgentAvatar: View {
    let agent: Conversation
    let size: CGFloat

    var body: some View {
        let tint = agent.tint ?? .standard

        Text(verbatim: agent.name.prefix(1).uppercased())
            .font(.system(size: size * 0.48, weight: .semibold))
            .lineLimit(1)
            .minimumScaleFactor(0.5)
            .foregroundStyle(tint.foreground)
            .frame(width: size, height: size)
            .background {
                #if os(macOS)
                Circle().fill(tint.color.gradient)
                #else
                Color.clear.modifier(GlassCircle(tint: tint.color, interactive: false))
                #endif
            }
            .accessibilityHidden(true)
    }
}

struct GlassCircle: ViewModifier {
    let tint: Color?
    let interactive: Bool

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
            content.glassEffect(.regular.tint(tint).interactive(interactive), in: Circle())
        } else {
            content
                .background((tint ?? Color(.quaternarySystemFill)).opacity(0.94), in: Circle())
                .background(.regularMaterial, in: Circle())
                .overlay(Circle().strokeBorder(.white.opacity(0.3)))
        }
    }
}
