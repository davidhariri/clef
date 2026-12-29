import SwiftUI

struct ActivitySheet: View {
    let messages: [Snapshot.Message]
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let calls = messages.filter { $0.role == "usage" }
        let steps = messages.filter { $0.role != "usage" || calls.count > 1 }

        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    if !calls.isEmpty { UsageSummary(usage: Usage(calls)) }
                    if steps.count == 1, let step = steps.first, let previous = step.previous, let cached = step.cached {
                        CacheDrop(previous: previous, cached: cached)
                    } else if !steps.isEmpty {
                        VStack(alignment: .leading, spacing: 0) {
                            ForEach(steps) { message in
                                ActivityStep(message: message, last: message.id == steps.last?.id)
                            }
                        }
                    }
                }
                .frame(maxWidth: .infinity)
                .padding(20)
            }
            .scrollBounceBehavior(.basedOnSize)
            .pageBackground()
            .softTopEdge()
            .sheetTitle(title(steps))
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .sheetSize(height: height(steps))
        #if os(iOS)
        .presentationDetents(steps.isEmpty || steps.first?.role == "cacheBreak" ? [.medium, .large] : [.large])
        .presentationDragIndicator(.visible)
        .presentationBackground(Color.surface)
        #endif
    }

    private func height(_ steps: [Snapshot.Message]) -> CGFloat {
        if steps.isEmpty { return 200 }
        if steps.count > 1 { return 560 }
        return steps.first?.role == "cacheBreak" ? 236 : 380
    }

    private func title(_ steps: [Snapshot.Message]) -> LocalizedStringKey {
        if steps.isEmpty { return "Model Usage" }
        return steps.first?.role == "cacheBreak" ? "Cache Break" : "Activity"
    }
}

private struct UsageSummary: View {
    let usage: Usage

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            ViewThatFits(in: .horizontal) {
                table(columns: 4)
                table(columns: 2)
                table(columns: 1)
            }

            if let share = usage.cachedShare, let cached = usage.cached, let input = usage.input {
                VStack(alignment: .leading, spacing: 7) {
                    ShareBar(share: share)
                    let source = usage.calls > 1 ? "from the cache in \(usage.calls) model calls" : "from the cache"
                    Text("\(ActivityStats.count(cached)) of \(ActivityStats.count(input)) input tokens came \(source)")
                        .font(settingsDetail)
                        .foregroundStyle(Color.quiet)
                }
                .accessibilityElement(children: .combine)
            }
        }
        .monospacedDigit()
        .padding(16)
        .modifier(MessageCard())
    }

    private var stats: [(label: String, value: String)] {
        let values: [(String, String?)] = [
            ("Time", usage.time),
            ("Speed", usage.speed),
            ("Output", usage.output.map { "\(ActivityStats.count($0)) tokens" }),
            ("Cached", usage.cachedShare?.formatted(.percent.precision(.fractionLength(0...1))))
        ]
        return values.compactMap { label, value in value.map { (label: label, value: $0) } }
    }

    private func table(columns: Int) -> some View {
        let items = stats

        return Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 12) {
            ForEach(Array(stride(from: 0, to: items.count, by: columns)), id: \.self) { start in
                GridRow {
                    ForEach(items[start..<min(start + columns, items.count)], id: \.label) { stat in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: stat.label).font(settingsDetail).foregroundStyle(Color.quiet)
                            Text(verbatim: stat.value).font(.headline)
                        }
                        .lineLimit(1)
                        .fixedSize()
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityElement(children: .combine)
                    }
                }
            }
        }
    }
}

private struct ShareBar: View {
    let share: Double

    var body: some View {
        Capsule()
            .fill(Color.incomingBubble)
            .frame(height: 6)
            .overlay {
                GeometryReader { geometry in
                    Capsule().fill(Color.brand).frame(width: max(6, geometry.size.width * min(max(share, 0), 1)))
                }
            }
            .accessibilityHidden(true)
    }
}

private struct ActivityStep: View {
    let message: Snapshot.Message
    let last: Bool
    @ScaledMetric(relativeTo: .body) private var tile = 28

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(spacing: 4) {
                if message.role == "usage" {
                    Image(systemName: message.activityIcon)
                        .font(.footnote)
                        .foregroundStyle(Color.quiet)
                        .accessibilityHidden(true)
                } else {
                    MessageCardTile(content: Text(Image(systemName: message.activityIcon)))
                }
                if !last { Color.line.frame(width: 1).frame(maxHeight: .infinity) }
            }
            .frame(width: tile)

            VStack(alignment: .leading, spacing: 8) {
                if message.role == "usage" {
                    Text(ActivityStats(message: message).tokens)
                        .font(settingsDetail)
                        .foregroundStyle(Color.quiet)
                        .monospacedDigit()
                } else {
                    title.frame(minHeight: tile)
                    detail
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.bottom, last ? 0 : 20)
        }
    }

    private var title: some View {
        let call = ToolCall(message)

        return HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(verbatim: message.role == "toolCall" ? call.title : message.activityTitle).font(.headline)
            if message.role == "toolCall", let subject = call.subject {
                Text(verbatim: subject)
                    .font(.callout).fontDesign(.monospaced)
                    .foregroundStyle(Color.quiet)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
            Spacer(minLength: 0)
            if message.state == "error" {
                Text("Failed").font(.subheadline.weight(.semibold)).foregroundStyle(.red)
            }
        }
    }

    @ViewBuilder
    private var detail: some View {
        switch message.role {
        case "thinking":
            FoldedText(text: message.text, lines: 6)
        case "toolCall":
            let input = ToolCall(message).input
            CodeCard(input: input, output: message.result, failed: message.state == "error")
        case "cacheBreak":
            if let previous = message.previous, let cached = message.cached {
                CacheDrop(previous: previous, cached: cached)
            }
        default:
            if !message.text.isEmpty { CodeCard(input: nil, output: message.text, failed: message.state == "error") }
        }
    }
}

private struct CacheDrop: View {
    let previous: Int
    let cached: Int

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            row("Before", previous)
            row("After", cached)
            Text("The model reread most of this chat instead of reusing it. That happens after compaction, a change to the instructions, or a long pause.")
                .font(settingsDetail)
                .foregroundStyle(Color.quiet)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(16)
        .modifier(MessageCard())
    }

    private func row(_ label: LocalizedStringKey, _ value: Int) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(label).foregroundStyle(Color.quiet)
                Spacer()
                Text("\(value.formatted()) cached tokens").monospacedDigit()
            }
            .font(.subheadline)
            ShareBar(share: Double(value) / Double(max(previous, 1)))
        }
        .accessibilityElement(children: .combine)
    }
}

private struct CodeCard: View {
    let input: String?
    let output: String?
    let failed: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let input {
                block(input, label: "Copy Input", lines: 8)
                Color.line.opacity(0.7).frame(height: 1)
            }

            if let output, !output.isEmpty {
                block(output, label: "Copy Result", lines: 6).foregroundStyle(failed ? Color.ink : Color.quiet)
            } else {
                Text(output == nil ? "No result recorded yet" : "No output")
                    .font(settingsDetail)
                    .foregroundStyle(Color.quiet)
                    .padding(12)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .modifier(MessageCard())
    }

    private func block(_ text: String, label: LocalizedStringKey, lines: Int) -> some View {
        FoldedText(text: text, lines: lines, code: true)
            .padding(12)
            .padding(.trailing, targetSize - 8)
            .overlay(alignment: .topTrailing) { CopyButton(text: text, label: label) }
    }
}

private struct FoldedText: View {
    let text: String
    let lines: Int
    var code = false
    @State private var expanded = false
    @State private var fullHeight: CGFloat = 0
    @State private var height: CGFloat = 0

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: text)
                .font(code ? .callout : .body).fontDesign(code ? .monospaced : .rounded)
                .lineLimit(expanded ? nil : lines)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
                .background(alignment: .top) {
                    if !expanded {
                        Text(verbatim: String(text.prefix(4000)))
                            .font(code ? .callout : .body).fontDesign(code ? .monospaced : .rounded)
                            .fixedSize(horizontal: false, vertical: true)
                            .hidden()
                            .accessibilityHidden(true)
                            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { fullHeight = $0 }
                    }
                }

            if expanded || fullHeight > height + 1 {
                Button(expanded ? "Show Less" : "Show All") { expanded.toggle() }
                    .buttonStyle(.plain)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Color.brand)
            }
        }
    }
}

private struct CopyButton: View {
    let text: String
    let label: LocalizedStringKey
    @State private var copied = false

    var body: some View {
        Button {
            Clipboard.copy(text)
            copied = true
        } label: {
            Image(systemName: copied ? "checkmark" : "doc.on.doc")
                .font(.footnote)
                .foregroundStyle(Color.quiet)
                .contentTransition(.symbolEffect(.replace))
                .frame(width: targetSize, height: targetSize)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(copied ? "Copied" : label)
        .task(id: copied) {
            guard copied else { return }
            do { try await Task.sleep(for: .seconds(1.5)) } catch { return }
            copied = false
        }
    }
}
