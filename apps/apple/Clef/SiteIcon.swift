import SwiftUI

struct SiteIcon: View {
    let page: MessageLinks.Page
    let entry: String
    let size: CGFloat
    let api: ChatAPI?
    @State private var image: CGImage?

    var body: some View {
        let icon = image ?? SiteIcons.images[page.host]

        ZStack {
            if let icon {
                Image(decorative: icon, scale: 1)
                    .resizable()
                    .interpolation(.high)
                    .overlay(Circle().strokeBorder(.black.opacity(0.08)))
                    .transition(.opacity)
            } else {
                Text(verbatim: page.site.prefix(1).uppercased())
                    .font(.system(size: size * 0.52, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(tint)
            }
        }
        .frame(width: size, height: size)
        .clipShape(Circle())
        .animation(.easeOut(duration: 0.2), value: icon == nil)
        .accessibilityHidden(true)
        .task(id: api != nil) {
            guard icon == nil, let api else { return }
            image = await SiteIcons.load(page.host, entry: entry, api: api)
        }
    }

    private var tint: Color {
        let tints = [0x1D5C8A, 0xB4481A, 0x2D7D46, 0x6B4FA0, 0xA32E5F, 0x5B6470]
        let position = page.site.utf8.reduce(0) { ($0 &* 31 &+ Int($1)) & 0xFFFF }
        return ChatTint(rawValue: tints[position % tints.count]).color
    }
}

@MainActor
private enum SiteIcons {
    static var images: [String: CGImage] = [:]
    private static var missing: Set<String> = []

    static func load(_ host: String, entry: String, api: ChatAPI) async -> CGImage? {
        if let image = images[host] { return image }
        guard !missing.contains(host) else { return nil }

        do {
            guard let image = try await api.siteIcon(entry: entry, host: host) else {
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
