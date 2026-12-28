import SwiftUI

struct SiteIcon: View {
    let host: String
    let name: String
    let size: CGFloat
    var corner: CGFloat? = nil
    let source: SiteIconSource?
    @State private var image: CGImage?

    var body: some View {
        let icon = image ?? SiteIcons.images[host]
        let shape = RoundedRectangle(cornerRadius: corner ?? size / 2, style: corner == nil ? .circular : .continuous)

        ZStack {
            if let icon {
                Image(decorative: icon, scale: 1)
                    .resizable()
                    .interpolation(.high)
                    .overlay(shape.strokeBorder(.black.opacity(0.08)))
                    .transition(.opacity)
            } else {
                Text(verbatim: name.prefix(1).uppercased())
                    .font(.system(size: size * 0.52, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(tint)
            }
        }
        .frame(width: size, height: size)
        .clipShape(shape)
        .animation(.easeOut(duration: 0.2), value: icon == nil)
        .accessibilityHidden(true)
        .task(id: source != nil) {
            guard icon == nil, let source else { return }
            image = await SiteIcons.load(host, from: source)
        }
    }

    private var tint: Color {
        let tints = [0x1D5C8A, 0xB4481A, 0x2D7D46, 0x6B4FA0, 0xA32E5F, 0x5B6470]
        let position = name.utf8.reduce(0) { ($0 &* 31 &+ Int($1)) & 0xFFFF }
        let tint = tints[position % tints.count]
        return Color(light: tint, dark: tint)
    }
}

enum SiteIconSource {
    case message(ChatAPI, entry: String)
    case connection(Connection, UUID)

    fileprivate func icon(_ host: String) async throws -> CGImage? {
        switch self {
        case .message(let api, let entry): try await api.siteIcon(entry: entry, host: host)
        case .connection(let connection, let id): try await ChatAPI.connectionIcon(connection, id: id)
        }
    }
}

@MainActor
private enum SiteIcons {
    static var images: [String: CGImage] = [:]
    private static var missing: Set<String> = []

    static func load(_ host: String, from source: SiteIconSource) async -> CGImage? {
        if let image = images[host] { return image }
        guard !missing.contains(host) else { return nil }

        do {
            guard let image = try await source.icon(host) else {
                missing.insert(host)
                return nil
            }
            if images.count >= 200 { images.removeAll() }
            images[host] = image
            return image
        } catch {
            return nil
        }
    }
}
