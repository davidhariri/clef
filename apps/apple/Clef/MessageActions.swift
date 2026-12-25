import SwiftUI

struct MessageActions: ViewModifier {
    let message: Snapshot.Message
    let draft: MessageDraft
    let api: ChatAPI?
    let highlighted: Bool
    let pending: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var distance: CGFloat = 0
    @State private var reacting = false
    @State private var failed = false

    private let threshold: CGFloat = 64
    private static let reactions = ["❤️", "👍", "👎", "😂", "😮", "😢"]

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
            .contentShape(.contextMenuPreview, shape)
            .contextMenu {
                if !pending {
                    ControlGroup { reactionButtons }
                        .controlGroupStyle(.palette)
                        .menuActionDismissBehavior(.enabled)
                }
                messageButtons
            }
            .accessibilityActions {
                messageButtons
                if !pending { reactionButtons }
            }
            .overlay(alignment: message.role == "user" ? .bottomLeading : .bottomTrailing) {
                if let reaction = message.reaction {
                    Button { react(nil) } label: {
                        Text(verbatim: reaction)
                            .font(.callout)
                            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                            .padding(5)
                            .background(Color(.secondarySystemBackground), in: Circle())
                            .overlay(Circle().strokeBorder(Color(.systemBackground), lineWidth: 2))
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Circle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Remove \(reaction) reaction")
                    .disabled(api == nil || reacting)
                    .offset(y: 30)
                }
            }
            .padding(.bottom, message.reaction == nil ? 0 : 28)
            .offset(x: offset)
            .background(alignment: .leading) {
                if distance > 0 {
                    Image(systemName: "arrowshape.turn.up.left.fill")
                        .foregroundStyle(distance >= threshold ? Color.accentColor : .secondary)
                        .frame(width: 36, height: 36)
                        .background(.quaternary, in: Circle())
                        .scaleEffect(reduceMotion ? 1 : min(1, distance / threshold))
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

    @ViewBuilder
    private var messageButtons: some View {
        if !pending { Button("Reply", systemImage: "arrowshape.turn.up.left", action: reply) }
        if !message.text.isEmpty {
            Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = message.text }
        }
    }

    private var reactionButtons: some View {
        ForEach(Self.reactions, id: \.self) { emoji in
            Button(emoji) { react(message.reaction == emoji ? nil : emoji) }
                .accessibilityLabel(message.reaction == emoji ? "Remove \(emoji) reaction" : "React with \(emoji)")
                .disabled(api == nil || reacting)
        }
    }

    private func reply() {
        withAnimation(reduceMotion ? nil : .smooth(duration: 0.25)) { draft.reply = message }
    }

    private func react(_ reaction: String?) {
        guard let api, !reacting else { return }
        reacting = true
        Task {
            defer { reacting = false }
            do {
                try await api.react(reaction, to: message.id)
            } catch {
                failed = true
            }
        }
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
