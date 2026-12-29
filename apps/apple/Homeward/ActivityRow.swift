import SwiftUI

struct ActivityRow: View {
    let row: TranscriptRow
    let inspect: (ActivityDetail) -> Void
    @ScaledMetric(relativeTo: .footnote) private var iconWidth: CGFloat = 18

    private var group: ActivityGroup? {
        if case .activity(let group, _) = row { return group }
        return nil
    }

    private var message: Snapshot.Message? {
        switch row {
        case .message(let message, _): message
        case .activity(let group, _): group.messages.last
        }
    }

    var body: some View {
        if let message {
            Group {
                if message.role == "compaction" {
                    line(message, disclosure: false)
                } else {
                    Button {
                        inspect(ActivityDetail(id: row.id))
                    } label: {
                        line(message, disclosure: true)
                            .frame(minHeight: 28)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("Opens activity details")
                }
            }
            .font(.footnote)
            .foregroundStyle(Color.quiet)
            .padding(.horizontal, 8)
        }
    }

    private func line(_ message: Snapshot.Message, disclosure: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 7) {
            Image(systemName: icon(message))
                .frame(width: iconWidth)
                .accessibilityHidden(true)
            label(message)
                .fixedSize(horizontal: false, vertical: true)
            if disclosure {
                Image(systemName: "chevron.right")
                    .font(.caption2)
                    .accessibilityHidden(true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func icon(_ message: Snapshot.Message) -> String {
        if let group, group.hasEvents { return group.icon }
        return message.activityIcon
    }

    @ViewBuilder private func label(_ message: Snapshot.Message) -> some View {
        if let group, group.hasEvents {
            Text(group.title)
        } else if message.role == "usage" {
            Text(ActivityStats(message: message).summary)
                .monospacedDigit()
        } else if message.role == "cacheBreak", let previous = message.previous, let cached = message.cached {
            Text("Cache break · \(ActivityStats.count(previous)) → \(ActivityStats.count(cached))")
                .monospacedDigit()
                .accessibilityLabel("Cache break. Cached tokens dropped from \(previous) to \(cached).")
        } else if message.role == "compaction" {
            Text(message.state == "streaming"
                 ? (message.text.contains("background") ? "Compacting context in background" : "Compacting context before reply")
                 : "Context compacted")
        } else {
            Text(message.activityTitle)
        }
    }
}

struct ActivityDetail: Identifiable {
    let id: String
}
