import SwiftUI

struct PictureShimmer: View {
    let active: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        if active, !reduceMotion {
            TimelineView(.animation) { context in
                let cycle = context.date.timeIntervalSinceReferenceDate / 1.8
                let progress = cycle - cycle.rounded(.down)

                GeometryReader { geometry in
                    let width = geometry.size.width + geometry.size.height
                    LinearGradient(
                        stops: [
                            .init(color: .white.opacity(0), location: 0.25),
                            .init(color: .white.opacity(colorScheme == .dark ? 0.14 : 0.75), location: 0.5),
                            .init(color: .white.opacity(0), location: 0.75),
                        ],
                        startPoint: .leading,
                        endPoint: .trailing
                    )
                    .frame(width: width, height: width * 2)
                    .rotationEffect(.degrees(25))
                    .position(x: geometry.size.width / 2 + (progress * 2 - 1) * width * 0.65, y: geometry.size.height / 2)
                }
            }
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
    }
}
