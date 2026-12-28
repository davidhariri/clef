#if os(iOS)
import SwiftUI

struct LinkMenu: ViewModifier {
    let url: URL

    func body(content: Content) -> some View {
        content.contextMenu { LinkCommands(url: url) }
    }
}

struct LinkTargets: ViewModifier {
    @Environment(\.openURL) private var openURL

    func body(content: Content) -> some View {
        content.overlayPreferenceValue(Text.LayoutKey.self) { layouts in
            GeometryReader { geometry in
                ForEach(Array(targets(in: layouts, geometry: geometry).enumerated()), id: \.offset) { _, target in
                    Color.clear
                        .contentShape(Rectangle())
                        .onTapGesture { openURL(target.url) }
                        .contextMenu {
                            LinkCommands(url: target.url)
                        } preview: {
                            LinkAddress(url: target.url)
                        }
                        .frame(width: target.frame.width, height: target.frame.height)
                        .position(x: target.frame.midX, y: target.frame.midY)
                }
            }
            .accessibilityHidden(true)
        }
    }

    private struct Target {
        let url: URL
        var frame: CGRect
    }

    private func targets(in layouts: Text.LayoutKey.Value, geometry: GeometryProxy) -> [Target] {
        var targets: [Target] = []
        for item in layouts {
            let origin = geometry[item.origin]
            for line in item.layout {
                var row: [Target] = []
                for run in line {
                    guard let url = run[LinkAttribute.self]?.url else { continue }

                    let frame = run.typographicBounds.rect.offsetBy(dx: origin.x, dy: origin.y)
                    if row.last?.url == url {
                        row[row.count - 1].frame = row[row.count - 1].frame.union(frame)
                    } else {
                        row.append(Target(url: url, frame: frame))
                    }
                }
                targets += row
            }
        }
        return targets
    }
}

private struct LinkCommands: View {
    let url: URL

    var body: some View {
        Button("Open in Browser", systemImage: "safari") { UIApplication.shared.open(url) }
        ShareLink(item: url) { Label("Share…", systemImage: "square.and.arrow.up") }
    }
}

private struct LinkAddress: View {
    let url: URL

    var body: some View {
        Text(verbatim: MessageLinks.Page(url: url, words: "")?.address ?? url.absoluteString)
            .font(.subheadline)
            .lineLimit(3)
            .padding(14)
            .homewardStyle()
            .background(Color.card)
    }
}
#endif
