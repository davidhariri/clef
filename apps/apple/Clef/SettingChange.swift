import SwiftUI

struct SettingChange: View {
    let message: Snapshot.Message
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(spacing: 6) {
                icon.accessibilityHidden(true)
                summary.lineLimit(2)
            }
            .font(.footnote)
            .foregroundStyle(.secondary)
            .frame(minHeight: targetSize)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.vertical, -6)
        .frame(maxWidth: .infinity)
        .accessibilityHint("Opens agent settings")
    }

    @ViewBuilder
    private var icon: some View {
        switch message.setting {
        case "color":
            Circle().fill(color).frame(width: 14, height: 14)
        case "thinking":
            Image(systemName: "lightbulb")
        case "forget":
            Image(systemName: "bookmark.slash")
        default:
            Image(systemName: "bookmark")
        }
    }

    private var summary: Text {
        let value = Text(verbatim: message.text).fontWeight(.semibold).foregroundStyle(.primary)
        return switch message.setting {
        case "color": Text("Changed color")
        case "thinking": Text("Thinking set to \(Text(verbatim: level).fontWeight(.semibold).foregroundStyle(.primary))")
        case "remember": Text("Will remember \(value)")
        case "forget": Text("Forgot \(value)")
        default: Text("Changed settings")
        }
    }

    private var level: String {
        message.text == "xhigh" ? "Extra High" : message.text.capitalized
    }

    private var color: Color {
        guard let value = Int(message.text.dropFirst(), radix: 16), message.text.hasPrefix("#") else {
            return ChatTint.blue.color
        }
        return ChatTint(rawValue: value).color
    }
}
