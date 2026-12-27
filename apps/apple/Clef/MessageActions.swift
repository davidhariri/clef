import SwiftUI

private enum Reactions {
    static let quick = ["👍", "👎", "❤️", "😂", "🎉"]
    private static let more = Array("😮😢😍🔥👏🙏🥹🤣😭🤔😅😬🙂🙃😎🤯🥳😡💯✅👀🚀💪🤝🫡🤩😊😴🤷👌").map(String.init)

    @MainActor static let palette = (quick + more).map { emoji in
        let icon = UIGraphicsImageRenderer(size: CGSize(width: 28, height: 28)).image { _ in
            (emoji as NSString).draw(at: .zero, withAttributes: [.font: UIFont.systemFont(ofSize: 23)])
        }
        return (emoji: emoji, icon: Image(uiImage: icon).renderingMode(.original))
    }

    static func label(_ emoji: String, selected: String?) -> String {
        selected == emoji ? "Remove \(emoji) reaction" : "React with \(emoji)"
    }
}

struct MessageActions: ViewModifier {
    let message: Snapshot.Message
    let draft: MessageDraft
    let api: ChatAPI?
    let highlighted: Bool
    let pending: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.layoutDirection) private var direction
    @State private var distance: CGFloat = 0
    @State private var reacting = false
    @State private var failed = false

    private let threshold: CGFloat = 64

    private var outgoing: Bool { message.role == "user" }
    private var canReact: Bool { api != nil && !pending && !reacting }

    private var offset: CGFloat {
        guard distance > threshold else { return distance }
        let excess = distance - threshold
        return threshold + 28 * excess / (28 + excess)
    }

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: 20, style: .continuous)

        content
            .overlay {
                if highlighted {
                    shape.strokeBorder(Color.accentColor, lineWidth: 3)
                        .padding(-4)
                        .allowsHitTesting(false)
                }
            }
            .accessibilityActions {
                if !pending { Button("Reply", action: reply) }
                if !message.text.isEmpty { Button("Copy", action: copy) }
                if canReact {
                    ForEach(Reactions.quick, id: \.self) { emoji in
                        Button(Reactions.label(emoji, selected: message.reaction)) {
                            react(message.reaction == emoji ? nil : emoji)
                        }
                    }
                }
            }
            .overlay(alignment: outgoing ? .topLeading : .topTrailing) {
                if let reaction = message.reaction {
                    badge(reaction)
                        .transition(reactionTransition)
                        .frame(width: 0, alignment: outgoing ? .trailing : .leading)
                        .offset(x: outgoing == (direction == .leftToRight) ? 16 : -16, y: -14)
                }
                if reacting {
                    DelayedProgress(size: .mini, delay: .milliseconds(250))
                        .accessibilityLabel("Updating reaction")
                        .frame(width: 44, height: 44, alignment: .bottom)
                        .frame(width: 0, alignment: outgoing ? .trailing : .leading)
                        .allowsHitTesting(false)
                }
            }
            .contentShape(.contextMenuPreview, LiftedBubble(badge: message.reaction == nil ? nil : outgoing ? .leading : .trailing))
            .contextMenu { menu }
            .menuOrder(.fixed)
            .offset(x: offset)
            .background(alignment: .leading) {
                if distance > 0 {
                    Image(systemName: "arrowshape.turn.up.left.fill")
                        .foregroundStyle(distance >= threshold ? Color.accentColor : .secondary)
                        .frame(width: 36, height: 36)
                        .background(.quaternary, in: Circle())
                        .scaleEffect(reduceMotion ? 1 : min(1, distance / threshold))
                        .offset(x: outgoing && message.reaction != nil ? -44 : 0)
                        .opacity(min(1, distance / threshold))
                        .accessibilityHidden(true)
                }
            }
            .gesture(ReplyPan(change: { distance = $0 }, finish: { commit in
                withAnimation(reduceMotion ? nil : .snappy(duration: 0.25)) { distance = 0 }
                if commit { reply() }
            }, threshold: threshold, enabled: !pending))
            .sensoryFeedback(.impact(weight: .medium), trigger: distance >= threshold) { _, ready in ready }
            .alert("Couldn’t update reaction", isPresented: $failed) {
                Button("OK", role: .cancel) {}
            }
    }

    private func badge(_ reaction: String) -> some View {
        Button { react(nil) } label: {
            Text(verbatim: reaction)
                .font(.system(size: 17))
                .contentTransition(.identity)
                .frame(width: 30, height: 30)
                .background(Color(.secondarySystemBackground), in: Circle())
                .padding(2.5)
                .background(Color(.systemBackground), in: Circle())
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Remove \(reaction) reaction")
        .disabled(pending || reacting)
    }

    private var reactionTransition: AnyTransition {
        if reduceMotion { return .opacity.animation(.easeOut(duration: 0.12)) }
        return .asymmetric(
            insertion: .scale(scale: 0.35).combined(with: .opacity).animation(.spring(duration: 0.34, bounce: 0.22)),
            removal: .scale(scale: 0.55).combined(with: .opacity).animation(.easeOut(duration: 0.16))
        )
    }

    @ViewBuilder
    private var menu: some View {
        if canReact {
            ControlGroup {
                ForEach(Reactions.palette, id: \.emoji) { choice in
                    Toggle(isOn: Binding(
                        get: { message.reaction == choice.emoji },
                        set: { react($0 ? choice.emoji : nil) }
                    )) {
                        Label { Text(Reactions.label(choice.emoji, selected: message.reaction)) } icon: { choice.icon }
                    }
                }
            }
            .controlGroupStyle(.palette)
            .menuActionDismissBehavior(.enabled)
        }

        if !pending { Button("Reply", systemImage: "arrowshape.turn.up.left", action: reply) }
        if !message.text.isEmpty { Button("Copy", systemImage: "doc.on.doc", action: copy) }
    }

    private func copy() {
        UIPasteboard.general.string = message.text
    }

    private func reply() {
        withAnimation(reduceMotion ? nil : .smooth(duration: 0.25)) { draft.reply = message }
    }

    private func react(_ reaction: String?) {
        guard let api, canReact else { return }
        reacting = true
        Task {
            defer { reacting = false }
            do {
                try await api.react(reaction, to: message.id)
                UISelectionFeedbackGenerator().selectionChanged()
            } catch {
                failed = true
            }
        }
    }
}

private struct LiftedBubble: Shape {
    let badge: HorizontalEdge?

    var layoutDirectionBehavior: LayoutDirectionBehavior { .mirrors }

    func path(in rect: CGRect) -> Path {
        let bubble = RoundedRectangle(cornerRadius: 20, style: .continuous).path(in: rect)
        guard let badge else { return bubble }

        let center = badge == .leading ? rect.minX - 6 : rect.maxX + 6
        return bubble.union(Path(ellipseIn: CGRect(x: center - 17.5, y: rect.minY - 9.5, width: 35, height: 35)))
    }
}

private struct ReplyPan: UIGestureRecognizerRepresentable {
    let change: (CGFloat) -> Void
    let finish: (Bool) -> Void
    let threshold: CGFloat
    let enabled: Bool

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.isEnabled = enabled
        pan.maximumNumberOfTouches = 1
        pan.delegate = context.coordinator
        return pan
    }

    func updateUIGestureRecognizer(_ recognizer: UIPanGestureRecognizer, context: Context) {
        recognizer.isEnabled = enabled
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
        let distance = max(0, recognizer.translation(in: nil).x)
        switch recognizer.state {
        case .began, .changed: change(distance)
        case .ended: finish(distance >= threshold)
        default: finish(false)
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard let pan = gestureRecognizer as? UIPanGestureRecognizer else { return false }
            let velocity = pan.velocity(in: nil)
            let start = pan.location(in: nil).x - pan.translation(in: nil).x
            return start > 24 && velocity.x > abs(velocity.y) * 1.5
        }
    }
}
