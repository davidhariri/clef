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
            .foregroundStyle(.secondary)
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
            let stats = ActivityStats(message: message)
            ViewThatFits(in: .horizontal) {
                Text(stats.full).fixedSize()
                Text(stats.compact)
            }
            .monospacedDigit()
            .accessibilityLabel(stats.details)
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

struct ActivitySheet: View {
    let messages: [Snapshot.Message]
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Group {
                if messages.count == 1, let message = messages.first {
                    ActivityInspection(message: message)
                } else {
                    List(messages) { message in
                        NavigationLink {
                            ActivityInspection(message: message)
                                .toolbar { done }
                        } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                Label(message.activityTitle, systemImage: message.activityIcon)
                                if message.role == "usage" {
                                    Text(ActivityStats(message: message).compact)
                                        .font(.footnote)
                                        .foregroundStyle(.secondary)
                                } else if message.state == "error" {
                                    Text("Failed").font(.footnote).foregroundStyle(.secondary)
                                }
                            }
                        }
                    }
                    .navigationTitle("Activity")
                    .navigationBarTitleDisplayMode(.inline)
                }
            }
            .toolbar { done }
        }
        .presentationDragIndicator(.visible)
    }

    private var done: some ToolbarContent {
        ToolbarItem(placement: .confirmationAction) {
            Button("Done") { dismiss() }
        }
    }
}

private struct ActivityInspection: View {
    let message: Snapshot.Message
    @State private var showResult = false
    @State private var copied = false

    private var content: String? {
        if message.role == "usage" { return ActivityStats(message: message).details }
        if message.role == "cacheBreak", let previous = message.previous, let cached = message.cached {
            return "Cached input fell from \(previous.formatted()) to \(cached.formatted()) tokens. Compaction, changed instructions or cache eviction can reduce reuse."
        }
        return showResult ? message.result : message.text
    }

    var body: some View {
        VStack(spacing: 0) {
            if message.role == "toolCall" {
                Picker("Tool details", selection: $showResult) {
                    Text("Call").tag(false)
                    Text(message.state == "error" ? "Result (error)" : "Result").tag(true)
                }
                .pickerStyle(.segmented)
                .padding(.horizontal)
            }

            ScrollView {
                if let content, !content.isEmpty {
                    Text(verbatim: content)
                        .font(message.role == "toolCall" || message.role == "toolResult" ? .callout.monospaced() : .callout)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding()
                } else {
                    Text(content == nil ? "No result recorded yet." : "No text returned.")
                        .foregroundStyle(.secondary)
                        .padding()
                }
            }
            .id(showResult)
        }
        .onChange(of: showResult) { copied = false }
        .navigationTitle(message.activityTitle)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc") {
                    UIPasteboard.general.string = content
                    copied = true
                }
                .disabled(content?.isEmpty != false)
            }
        }
    }
}
