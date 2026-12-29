import Foundation

struct ActivityGroup {
    let id: String
    var messages: [Snapshot.Message]

    var hasEvents: Bool { messages.contains { $0.role != "usage" } }

    var title: String {
        let calls = messages.filter { $0.role == "toolCall" }
        let commands = calls.filter { $0.name == "bash" }.count
        let tools = calls.count - commands
        var parts: [String] = []
        if commands > 0 { parts.append("Ran \(commands) \(commands == 1 ? "command" : "commands")") }
        if tools > 0 { parts.append("Called \(tools) \(tools == 1 ? "tool" : "tools")") }
        if parts.isEmpty { parts.append(messages.contains { $0.role == "thinking" } ? "Thought" : "Tool results") }
        let failures = calls.filter { $0.state == "error" }.count
        if failures > 0 { parts.append("\(failures) failed") }
        return parts.joined(separator: " · ")
    }

    var icon: String {
        if messages.contains(where: { $0.state == "error" }) { return "exclamationmark.triangle" }
        if messages.contains(where: { $0.role == "toolCall" || $0.role == "toolResult" }) { return "terminal" }
        return "brain.head.profile"
    }
}

enum TranscriptRow: Identifiable {
    case message(Snapshot.Message, end: Int)
    case activity(ActivityGroup, end: Int)

    var id: String {
        switch self {
        case .message(let message, _): message.displayID
        case .activity(let group, _): group.id
        }
    }

    var end: Int {
        switch self {
        case .message(_, let end), .activity(_, let end): end
        }
    }

    static func make(_ messages: [Snapshot.Message]) -> [TranscriptRow] {
        var rows: [TranscriptRow] = []
        var pending: ActivityGroup?
        for (index, message) in messages.enumerated() {
            switch message.role {
            case "thinking", "toolCall", "toolResult", "usage":
                if pending == nil { pending = ActivityGroup(id: "activity:\(message.id)", messages: []) }
                pending?.messages.append(message)
            default:
                if let pending { rows.append(.activity(pending, end: index)) }
                pending = nil
                rows.append(.message(message, end: index + 1))
            }
        }
        if let pending { rows.append(.activity(pending, end: messages.count)) }
        return rows
    }
}

extension Snapshot.Message {
    var activityTitle: String {
        switch role {
        case "thinking": "Thinking"
        case "toolCall": name ?? "Tool call"
        case "toolResult": name.map { "\($0) result" } ?? "Tool result"
        case "usage": "Model call"
        case "cacheBreak": "Cache break"
        case "compaction": state == "streaming" ? "Compacting context" : "Context compacted"
        default: "Activity"
        }
    }

    var activityIcon: String {
        switch role {
        case "thinking": "brain.head.profile"
        case "toolCall": "terminal"
        case "toolResult": "text.alignleft"
        case "usage": "gauge.with.dots.needle.33percent"
        case "cacheBreak": "exclamationmark.triangle"
        case "compaction": "text.badge.minus"
        default: "ellipsis"
        }
    }
}

struct ActivityStats {
    let message: Snapshot.Message

    static func count(_ value: Int) -> String {
        guard value >= 1000 else { return value.formatted() }
        let divisor = value >= 1_000_000 ? 1_000_000.0 : 1000.0
        let number = (Double(value) / divisor).formatted(.number.precision(.fractionLength(0...1)))
        return number + (divisor == 1000 ? "K" : "M")
    }

    var cache: String {
        guard let input = message.input, input > 0, let cached = message.cached else { return "N/A" }
        return (Double(cached) / Double(input)).formatted(.percent.precision(.fractionLength(0...1)))
    }

    var speed: String? {
        guard let value = message.tokensPerSecond, value.isFinite, value > 0 else { return nil }
        return value.formatted(.number.precision(value < 0.1 ? .significantDigits(1) : .fractionLength(1))) + " tok/s"
    }

    var latency: String? {
        guard let ms = message.turnLatencyMs, ms > 0 else { return nil }
        if ms < 1000 { return "\(ms) ms" }
        return (Double(ms) / 1000).formatted(.number.precision(.fractionLength(1))) + " s"
    }

    var tokens: String {
        let counts = [message.input.map { "\(Self.count($0)) in" }, message.output.map { "\(Self.count($0)) out" }]
        return (counts.compactMap { $0 } + ["\(cache) cached"] + [speed].compactMap { $0 }).joined(separator: " · ")
    }

    var summary: String {
        [speed, latency, "\(cache) cached"].compactMap { $0 }.joined(separator: " · ")
    }
}

struct Usage {
    let calls: Int
    let input: Int?
    let output: Int?
    let cached: Int?
    let time: String?
    let speed: String?

    init(_ messages: [Snapshot.Message]) {
        func total(_ field: KeyPath<Snapshot.Message, Int?>) -> Int? {
            let values = messages.compactMap { $0[keyPath: field] }
            return values.isEmpty ? nil : values.reduce(0, +)
        }

        calls = messages.count
        input = total(\.input)
        output = total(\.output)
        cached = total(\.cached)
        time = messages.last { $0.turnLatencyMs != nil }.flatMap { ActivityStats(message: $0).latency }
        speed = messages.last { $0.tokensPerSecond != nil }.flatMap { ActivityStats(message: $0).speed }
    }

    var cachedShare: Double? {
        guard let input, input > 0, let cached else { return nil }
        return Double(cached) / Double(input)
    }
}
