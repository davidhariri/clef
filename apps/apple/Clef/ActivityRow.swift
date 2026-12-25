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
                detail("Tool call", icon: "terminal")
            case "toolResult":
                detail(message.state == "error" ? "Tool error" : "Tool result", icon: "text.alignleft")
            case "usage":
                usage
            case "cacheBreak":
                cacheBreak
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
            inspect(ActivityDetail(title: heading, message: message))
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
            Text("\(input) in · \(output) out · \(rate) cached")
                .monospacedDigit()
                .foregroundStyle(.secondary)
                .accessibilityLabel("\(input) input tokens, \(output) output tokens, \(rate) cached")
        }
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
    let title: String
    let message: Snapshot.Message
    var id: String { message.id }
}

struct ActivitySheet: View {
    let detail: ActivityDetail
    @Environment(\.dismiss) private var dismiss
    @State private var copied = false

    var body: some View {
        NavigationStack {
            ScrollView {
                Text(verbatim: detail.message.text)
                    .font(.callout.monospaced())
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding()
            }
            .navigationTitle(detail.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc") {
                        UIPasteboard.general.string = detail.message.text
                        copied = true
                    }
                }

                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .presentationDragIndicator(.visible)
    }
}
