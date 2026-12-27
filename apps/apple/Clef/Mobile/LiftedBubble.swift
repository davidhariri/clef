#if os(iOS)
import SwiftUI

struct LiftedBubble: Shape {
    let badge: HorizontalEdge?

    var layoutDirectionBehavior: LayoutDirectionBehavior { .mirrors }

    func path(in rect: CGRect) -> Path {
        let bubble = RoundedRectangle(cornerRadius: bubbleRadius, style: .continuous).path(in: rect)
        guard let badge else { return bubble }

        let center = badge == .leading ? rect.minX - 6 : rect.maxX + 6
        return bubble.union(Path(ellipseIn: CGRect(x: center - 17.5, y: rect.minY - 9.5, width: 35, height: 35)))
    }
}
#endif
