import SwiftUI

let bubbleGutter: CGFloat = 48
let transcriptWidth: CGFloat = 720
private let typingWidth: CGFloat = 57

struct ComposerMotion {
    private(set) var height: CGFloat = 0
    private var collapsedHeight: CGFloat = 0
    var departures: [String: CGRect] = [:]

    mutating func measure(_ height: CGFloat, empty: Bool) {
        if empty { collapsedHeight = height }
        self.height = height
    }

    mutating func collapse() {
        if collapsedHeight > 0 { height = collapsedHeight }
    }
}

struct TypingDots: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pulse = false

    var body: some View {
        HStack(spacing: 4) {
            ForEach(0..<3) { index in
                Circle()
                    .fill(.secondary)
                    .frame(width: 7, height: 7)
                    .opacity(pulse || reduceMotion ? 1 : 0.42)
                    .animation(
                        reduceMotion ? nil : .easeInOut(duration: 0.48).repeatForever().delay(0.14 * Double(index)),
                        value: pulse
                    )
            }
        }
        .onChange(of: reduceMotion, initial: true) { pulse = !reduceMotion }
        .frame(width: typingWidth)
    }
}

extension Animation {
    static let messageMovement = Animation.smooth(duration: 0.3)
}

extension AnyTransition {
    static func replyExpansion(toEdge: Bool) -> AnyTransition {
        .asymmetric(
            insertion: .modifier(
                active: ReplyExpansion(toEdge: toEdge, progress: 0),
                identity: ReplyExpansion(toEdge: toEdge, progress: 1)
            ),
            removal: .identity
        )
    }
}

private struct ReplyExpansion: ViewModifier, Animatable {
    let toEdge: Bool
    var progress: CGFloat

    nonisolated var animatableData: CGFloat {
        get { progress }
        set { progress = newValue }
    }

    func body(content: Content) -> some View {
        if progress >= 1 {
            content
        } else {
            content
                .opacity(min(1, max(0, (progress - 0.25) * 1.7)))
                .overlay(alignment: .topLeading) {
                    if progress < 0.5 {
                        TypingDots()
                            .frame(height: minimumReplyHeight)
                            .opacity(1 - progress * 2)
                    }
                }
                .background(Color.incomingBubble.opacity(min(1, (1 - progress) * 2)))
                .clipShape(OpeningPill(trailing: toEdge ? transcriptMargin : -bubbleGutter, progress: progress))
        }
    }
}

private struct OpeningPill: Shape {
    let trailing: CGFloat
    var progress: CGFloat

    var layoutDirectionBehavior: LayoutDirectionBehavior { .mirrors }

    func path(in rect: CGRect) -> Path {
        let width = typingWidth + (rect.width + trailing - typingWidth) * progress * (2 - progress)
        let height = minimumReplyHeight + (rect.height - minimumReplyHeight) * progress
        return RoundedRectangle(cornerRadius: bubbleRadius, style: .continuous).path(in: CGRect(x: 0, y: 0, width: width, height: height))
    }
}

struct BubbleDestination: ViewModifier {
    let message: Snapshot.Message
    let tint: AgentColor
    let origin: CGRect?

    func body(content: Content) -> some View {
        content
            .anchorPreference(key: SentBubbles.self, value: .bounds) { anchor in
                guard let origin else { return [] }
                return [SentBubble(id: message.displayID, text: message.userText(tint.foreground), tint: tint, origin: origin, destination: anchor)]
            }
            .animation(nil) { $0.opacity(origin == nil ? 1 : 0) }
    }
}

private struct SentBubble: Identifiable {
    let id: String
    let text: AttributedString
    let tint: AgentColor
    let origin: CGRect
    let destination: Anchor<CGRect>
}

private struct SentBubbles: PreferenceKey {
    static var defaultValue: [SentBubble] { [] }

    static func reduce(value: inout [SentBubble], nextValue: () -> [SentBubble]) {
        value.append(contentsOf: nextValue())
    }
}

struct BubbleFlights: ViewModifier {
    func body(content: Content) -> some View {
        content.overlayPreferenceValue(SentBubbles.self) { bubbles in
            GeometryReader { geometry in
                ForEach(bubbles) { bubble in
                    let frame = geometry[bubble.destination]
                    let bounds = geometry.frame(in: .global)
                    let origin = bubble.origin.offsetBy(dx: -bounds.minX, dy: -bounds.minY)

                    if frame.intersects(CGRect(origin: .zero, size: geometry.size)) {
                        Text(bubble.text)
                            .padding(bubblePadding)
                            .frame(width: frame.width, height: frame.height)
                            .transition(.asymmetric(insertion: .modifier(
                                active: Flight(tint: bubble.tint, origin: origin, frame: frame, progress: 0),
                                identity: Flight(tint: bubble.tint, origin: origin, frame: frame, progress: 1)
                            ), removal: .identity))
                    }
                }
            }
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
    }
}

private struct Flight: ViewModifier, Animatable {
    let tint: AgentColor
    let origin: CGRect
    let frame: CGRect
    @Environment(\.layoutDirection) var direction
    var progress: CGFloat

    nonisolated var animatableData: CGFloat {
        get { progress }
        set { progress = newValue }
    }

    func body(content: Content) -> some View {
        let startX = direction == .leftToRight ? origin.minX - bubblePadding.leading : origin.maxX + bubblePadding.leading - frame.width
        let startBottom = origin.maxY + bubblePadding.bottom
        let startHeight = min(frame.height, origin.height + bubblePadding.top + bubblePadding.bottom)
        let travel = progress * (1.5 - 0.5 * progress)
        let x = startX + (frame.minX - startX) * travel
        let bottom = startBottom + (frame.maxY - startBottom) * travel
        let height = startHeight + (frame.height - startHeight) * travel

        content
            .foregroundStyle(progress < 0.22 ? Color.ink : tint.foreground)
            .frame(height: height, alignment: .bottom)
            .background(tint.bubble.opacity(min(1, progress * 3.5)))
            .clipShape(RoundedRectangle(cornerRadius: bubbleRadius, style: .continuous))
            .position(x: x + frame.width / 2, y: bottom - height / 2)
    }
}
