#if os(iOS)
import SwiftUI

struct SwipeToReply: ViewModifier {
    let shift: CGFloat
    let enabled: Bool
    let reply: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var distance: CGFloat = 0

    private let threshold: CGFloat = 64

    private var offset: CGFloat {
        guard distance > threshold else { return distance }
        let excess = distance - threshold
        return threshold + 28 * excess / (28 + excess)
    }

    func body(content: Content) -> some View {
        content
            .offset(x: offset)
            .background(alignment: .leading) {
                if distance > 0 {
                    Image(systemName: "arrowshape.turn.up.left.fill")
                        .foregroundStyle(distance >= threshold ? Color.brand : .secondary)
                        .frame(width: 36, height: 36)
                        .background(Color.incomingBubble, in: Circle())
                        .scaleEffect(reduceMotion ? 1 : min(1, distance / threshold))
                        .offset(x: shift)
                        .opacity(min(1, distance / threshold))
                        .accessibilityHidden(true)
                }
            }
            .gesture(ReplyPan(change: { distance = $0 }, finish: { commit in
                withAnimation(reduceMotion ? nil : .snappy(duration: 0.25)) { distance = 0 }
                if commit { reply() }
            }, threshold: threshold, enabled: enabled))
            .sensoryFeedback(.impact(weight: .medium), trigger: distance >= threshold) { _, ready in ready }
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
#endif
