import SwiftUI

struct MessageActions: ViewModifier {
    let message: Snapshot.Message
    let draft: MessageDraft
    let api: ChatAPI?
    let highlighted: Bool
    let pending: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var distance: CGFloat = 0
    @State private var reacting = false
    @State private var failed = false

    private let threshold: CGFloat = 64
    private static let reactions = ["❤️", "👍", "👎", "😂", "😮", "😢"]

    private static let palette = reactions.map { emoji in
        let icon = UIGraphicsImageRenderer(size: CGSize(width: 26, height: 26)).image { _ in
            (emoji as NSString).draw(at: .zero, withAttributes: [.font: UIFont.systemFont(ofSize: 22)])
        }
        return (emoji: emoji, icon: Image(uiImage: icon).renderingMode(.original))
    }

    private var outgoing: Bool { message.role == "user" }
    private var canReact: Bool { api != nil && !pending && !reacting }
    private var progressAlignment: Alignment {
        if message.reaction == nil { return .center }
        return outgoing ? .bottomLeading : .bottomTrailing
    }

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
            .contextMenu { menu }
            .menuOrder(.priority)
            .accessibilityActions {
                messageButtons
                if canReact { reactionButtons }
            }
            .overlay(alignment: outgoing ? .topLeading : .topTrailing) {
                if let reaction = message.reaction {
                    badge(reaction)
                        .id(reaction)
                        .transition(reactionTransition)
                        .frame(width: 0, alignment: outgoing ? .trailing : .leading)
                        .offset(y: -2)
                }
                if reacting {
                    ReactionProgress()
                        .frame(width: 44, height: 44, alignment: progressAlignment)
                        .frame(width: 0, alignment: outgoing ? .trailing : .leading)
                        .allowsHitTesting(false)
                }
            }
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
                .font(.title3)
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                .frame(width: 34, height: 34)
                .background(Color(.secondarySystemBackground), in: Circle())
                .overlay(Circle().strokeBorder(.quaternary, lineWidth: 0.5))
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .contentShape(.contextMenuPreview, Circle())
        .contextMenu { menu }
        .menuOrder(.priority)
        .accessibilityLabel("Remove \(reaction) reaction")
        .disabled(!canReact)
    }

    private var reactionTransition: AnyTransition {
        if reduceMotion { return .opacity.animation(.easeOut(duration: 0.15)) }
        let anchor: UnitPoint = outgoing ? .trailing : .leading
        return .scale(scale: 0.6, anchor: anchor).combined(with: .opacity).animation(.easeOut(duration: 0.2))
    }

    @ViewBuilder
    private var messageButtons: some View {
        if !pending { Button("Reply", systemImage: "arrowshape.turn.up.left", action: reply) }
        if !message.text.isEmpty {
            Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = message.text }
        }
    }

    @ViewBuilder
    private var menu: some View {
        if !pending {
            Group {
                if typeSize > .large {
                    Menu("Reactions", systemImage: "face.smiling") { reactionButtons }
                } else {
                    reactionPalette
                }

                if let reaction = message.reaction {
                    Button("Remove \(reaction) reaction", systemImage: "minus.circle") { react(nil) }
                }
            }
            .disabled(!canReact)
        }
        messageButtons
    }

    private var reactionPalette: some View {
        ControlGroup {
            ForEach(Self.palette, id: \.emoji) { choice in
                Toggle(isOn: Binding(
                    get: { message.reaction == choice.emoji },
                    set: { react($0 ? choice.emoji : nil) }
                )) {
                    Label { Text(reactionLabel(choice.emoji)) } icon: { choice.icon }
                }
            }
        }
        .controlGroupStyle(.palette)
        .menuActionDismissBehavior(.enabled)
    }

    private func reactionLabel(_ emoji: String) -> String {
        message.reaction == emoji ? "Remove \(emoji) reaction" : "React with \(emoji)"
    }

    private var reactionButtons: some View {
        ForEach(Self.reactions, id: \.self) { emoji in
            Button(reactionLabel(emoji)) { react(message.reaction == emoji ? nil : emoji) }
        }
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

private struct ReactionProgress: View {
    @State private var visible = false

    var body: some View {
        ProgressView()
            .controlSize(.mini)
            .padding(3)
            .background(Color(.systemBackground), in: Circle())
            .accessibilityLabel("Updating reaction")
            .opacity(visible ? 1 : 0)
            .task {
                do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
                visible = true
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
