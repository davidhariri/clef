import Foundation

struct ReplyWriter {
    private let id = "chatcmpl-\(UUID().uuidString.lowercased())"
    private var calls = 0

    mutating func lines(for event: ReplyEvent) -> String {
        switch event {
        case .text(let text):
            return line(choice: ["delta": ["content": text]])
        case .thinking(let text):
            return line(choice: ["delta": ["reasoning_content": text]])
        case .call(let call):
            defer { calls += 1 }
            let entry: [String: Any] = [
                "index": calls, "id": call.id, "type": "function",
                "function": ["name": call.function.name, "arguments": call.function.arguments]
            ]
            return line(choice: ["delta": ["tool_calls": [entry]]])
        case .done(let info):
            let reason =
                switch info.stopReason {
                case .length: "length"
                default: calls > 0 ? "tool_calls" : "stop"
                }
            let usage: [String: Any] = [
                "prompt_tokens": info.totalPromptTokenCount,
                "completion_tokens": info.generationTokenCount,
                "total_tokens": info.totalPromptTokenCount + info.generationTokenCount,
                "prompt_tokens_details": ["cached_tokens": info.cachedPromptTokenCount]
            ]
            return line(choice: ["delta": [String: Any](), "finish_reason": reason]) + line(["choices": [Any](), "usage": usage])
        }
    }

    func failure(_ error: any Error) -> String {
        line(["error": ["message": error.localizedDescription]])
    }

    private func line(choice: [String: Any]) -> String {
        line(["choices": [choice.merging(["index": 0]) { first, _ in first }]])
    }

    private func line(_ value: [String: Any]) -> String {
        let chunk = value.merging(["id": id, "object": "chat.completion.chunk"]) { first, _ in first }
        guard let data = try? JSONSerialization.data(withJSONObject: chunk) else { return "" }
        return "data: \(String(decoding: data, as: UTF8.self))\n\n"
    }
}
