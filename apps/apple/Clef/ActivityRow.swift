import SwiftUI

struct ActivityRow: View {
    let message: Snapshot.Message
    let inspect: (ActivityDetail) -> Void

    var body: some View {
        Group {
            switch message.role {
            case "thinking":
                detail("Thinking", icon: "brain.head.profile")
            case "toolCall":
                detail(message.state == "error" ? "Tool error" : "Tool call", icon: "terminal")
            case "toolResult":
                detail(message.state == "error" ? "Tool error" : "Tool result", icon: "text.alignleft")
            case "usage":
                usage
            case "cacheBreak":
                cacheBreak
            case "compaction":
                Label(message.text, systemImage: message.state == "streaming" ? "clock.arrow.circlepath" : "text.badge.checkmark")
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            default:
                EmptyView()
            }
        }
        .font(.footnote)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 8)
    }

    private func detail(_ title: String, icon: String) -> some View {
        let heading = message.name.map { "\(title) · \($0)" } ?? title

        return Button {
            inspect(ActivityDetail(id: message.id, title: heading))
        } label: {
            HStack {
                VStack(alignment: .leading, spacing: 3) {
                    Label(heading, systemImage: icon)
                        .fontWeight(.medium)
                    Text(verbatim: message.text)
                        .lineLimit(1)
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                Image(systemName: "chevron.forward")
                    .foregroundStyle(.secondary)
                    .accessibilityHidden(true)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(heading)
        .accessibilityHint("Opens details")
    }

    @ViewBuilder private var usage: some View {
        if let input = message.input, let output = message.output, let cached = message.cached {
            let rate = input > 0 ? (Double(cached) / Double(input)).formatted(.percent.precision(.fractionLength(0...1))) : "N/A"
            let speed = outputRate
            let latency = turnLatency
            let suffix = (speed.map { " · \($0)\u{00A0}tok/s" } ?? "") + (latency.map { " · \($0)" } ?? "")
            let spoken = (speed.map { ", \($0) tokens per second" } ?? "") + (latency.map { ", turn latency \($0)" } ?? "")

            Text("\(input) in · \(output) out · \(rate) cached\(suffix)")
                .monospacedDigit()
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityLabel("\(input) input tokens, \(output) output tokens, \(rate) cached\(spoken)")
        }
    }

    private var turnLatency: String? {
        guard let ms = message.turnLatencyMs, ms > 0 else { return nil }
        if ms < 1000 { return "\(ms)\u{00A0}ms" }

        let seconds = (Double(ms) / 1000).formatted(.number.precision(.fractionLength(1)))
        return "\(seconds)\u{00A0}s"
    }

    private var outputRate: String? {
        guard let speed = message.tokensPerSecond, speed.isFinite, speed > 0 else { return nil }

        return speed.formatted(.number.precision(speed < 0.1 ? .significantDigits(1) : .fractionLength(1)))
    }

    @ViewBuilder private var cacheBreak: some View {
        if let previous = message.previous, let cached = message.cached {
            Label {
                Text("Cache break · \(previous) → \(cached) cached tokens")
            } icon: {
                Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.yellow)
            }
            .fontWeight(.medium)
            .padding(8)
            .background(.yellow.opacity(0.2), in: RoundedRectangle(cornerRadius: 10))
            .accessibilityLabel("Cache break. Cached tokens dropped from \(previous) to \(cached).")
        }
    }
}

struct ActivityDetail: Identifiable {
    let id: String
    let title: String
}

struct ActivitySheet: View {
    let title: String
    let message: Snapshot.Message
    @Environment(\.dismiss) private var dismiss
    @State private var showResult = false
    @State private var copied = false

    private var content: String? { showResult ? message.result : message.text }

    var body: some View {
        NavigationStack {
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
                            .font(.callout.monospaced())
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
            .navigationTitle(message.role == "toolCall" ? message.name ?? title : title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc") {
                        UIPasteboard.general.string = content
                        copied = true
                    }
                    .disabled(content?.isEmpty != false)
                }

                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .presentationDragIndicator(.visible)
    }
}
