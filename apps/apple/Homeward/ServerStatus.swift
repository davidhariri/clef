import SwiftUI

struct ServerStatus: View {
    let server: Server
    let name: String
    var status: String?

    var body: some View {
        HStack(spacing: 12) {
            MessageCardTile(content: Text(Image(systemName: "macmini")))
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: name).font(.headline).foregroundStyle(Color.ink)
                HStack(spacing: 6) {
                    Circle().fill(color).frame(width: 7, height: 7).accessibilityHidden(true)
                    Text(status ?? server.status)
                }
                .font(settingsDetail)
                .foregroundStyle(Color.quiet)
            }
            .lineLimit(1)
        }
        .accessibilityElement(children: .combine)
    }

    private var color: Color {
        if server.reachable { return AgentColor.green.bottom }
        return server.error == nil ? Color.quiet.opacity(0.6) : AgentColor.orange.bottom
    }
}
