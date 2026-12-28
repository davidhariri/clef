import SwiftUI

struct AgentLook: Equatable, Sendable {
    var shape = AgentShape.home
    var color = AgentColor.teal
}

struct AgentAvatar: View {
    let agent: Conversation
    let size: CGFloat

    var body: some View {
        AgentIcon(look: agent.look, size: size)
    }
}

struct AgentIcon: View {
    let look: AgentLook
    let size: CGFloat

    var body: some View {
        ZStack {
            AgentPart(shape: look.shape, part: .visor).fill(look.color.visor)
            AgentPart(shape: look.shape, part: .eyes).fill(look.color.eyes)
        }
        .frame(width: size, height: size)
        .background { surface }
        .accessibilityHidden(true)
    }

    @ViewBuilder
    private var surface: some View {
        let outline = AgentPart(shape: look.shape, part: .outline)
        let fade = LinearGradient(
            colors: [look.color.top, look.color.bottom],
            startPoint: UnitPoint(x: 0.5, y: 0.09), endPoint: UnitPoint(x: 0.5, y: 0.93)
        )

        #if os(macOS)
        outline.fill(fade)
        #else
        if #available(iOS 26, *) {
            Color.clear
                .glassEffect(.regular.tint(look.color.bottom), in: outline)
                .overlay { outline.fill(fade).opacity(0.7).allowsHitTesting(false) }
        } else {
            outline.fill(fade)
        }
        #endif
    }
}

private struct AgentPart: Shape {
    enum Part { case outline, visor, eyes }

    let shape: AgentShape
    let part: Part

    func path(in rect: CGRect) -> Path {
        switch part {
        case .outline: shape.outline(in: rect)
        case .visor: shape.visor(in: rect)
        case .eyes: shape.eyes(in: rect)
        }
    }
}

struct GlassCircle: ViewModifier {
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
            content.glassEffect(.regular.interactive(), in: Circle())
        } else {
            content
                .background(Color(.quaternarySystemFill).opacity(0.94), in: Circle())
                .background(.regularMaterial, in: Circle())
                .overlay(Circle().strokeBorder(.white.opacity(0.3)))
        }
    }
}
