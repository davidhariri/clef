import CoreImage
import Foundation
import MLXLMCommon

struct ReplyRequest: Decodable, Sendable {
    let messages: [Message]
    let tools: [JSONValue]?
    let maxTokens: Int?
    let reasoningEffort: String?

    var thinks: Bool { reasoningEffort.map { $0 != "none" } ?? false }

    var refusedCalls: Int {
        let known = Set((tools ?? []).compactMap(\.toolName))
        let recent = messages.reversed().prefix { $0.role != "user" }
        return recent.flatMap { $0.toolCalls ?? [] }.count { !known.contains($0.function.name) }
    }

    enum CodingKeys: String, CodingKey {
        case messages, tools
        case maxTokens = "max_tokens"
        case reasoningEffort = "reasoning_effort"
    }

    struct Message: Decodable, Hashable, Sendable {
        let role: String
        let content: Content?
        let toolCalls: [Call]?
        let toolCallID: String?

        var text: String { content?.text ?? "" }

        enum CodingKeys: String, CodingKey {
            case role, content
            case toolCalls = "tool_calls"
            case toolCallID = "tool_call_id"
        }
    }

    struct Call: Decodable, Hashable, Sendable {
        let id: String
        let function: Function

        struct Function: Decodable, Hashable, Sendable {
            let name: String
            let arguments: String
        }

        var values: [String: JSONValue] {
            (try? JSONDecoder().decode([String: JSONValue].self, from: Data(function.arguments.utf8))) ?? [:]
        }
    }

    enum Content: Decodable, Hashable, Sendable {
        case text(String)
        case parts([Part])

        init(from decoder: any Decoder) throws {
            let container = try decoder.singleValueContainer()
            if let text = try? container.decode(String.self) {
                self = .text(text)
            } else {
                self = .parts(try container.decode([Part].self))
            }
        }

        var text: String {
            switch self {
            case .text(let text): text
            case .parts(let parts): parts.compactMap(\.text).joined(separator: "\n")
            }
        }

        var pictures: [String] {
            switch self {
            case .text: []
            case .parts(let parts): parts.compactMap(\.picture?.url)
            }
        }
    }

    struct Part: Decodable, Hashable, Sendable {
        let text: String?
        let picture: Picture?

        struct Picture: Decodable, Hashable, Sendable {
            let url: String
        }

        enum CodingKeys: String, CodingKey {
            case text
            case picture = "image_url"
        }
    }
}

extension ReplyRequest.Message {
    func chat(names: [String: String]) throws -> Chat.Message {
        switch role {
        case "system", "developer":
            .system(text)
        case "assistant":
            .assistant(text, toolCalls: toolCalls?.map(\.chat))
        case "tool":
            .tool(text, id: toolCallID, name: toolCallID.flatMap { names[$0] })
        default:
            .user(text, images: try (content?.pictures ?? []).map(picture))
        }
    }

    private func picture(_ address: String) throws -> UserInput.Image {
        guard
            address.hasPrefix("data:"),
            let comma = address.firstIndex(of: ","),
            let data = Data(base64Encoded: String(address[address.index(after: comma)...])),
            let image = CIImage(data: data, options: [.applyOrientationProperty: true])
        else { throw ReplyError.picture }
        return .ciImage(image)
    }
}

private extension ReplyRequest.Call {
    var chat: ToolCall {
        ToolCall(function: .init(name: function.name, arguments: values), id: id)
    }
}

enum ReplyError: LocalizedError {
    case request, picture, toolCall
    case tooLong(tokens: Int, limit: Int)

    var errorDescription: String? {
        switch self {
        case .request: "The request could not be read"
        case .picture: "The picture could not be read"
        case .toolCall: "The model wrote a tool call that could not be read. Try again."
        case .tooLong(let tokens, let limit):
            "This model's maximum context length is \(limit) tokens. The messages have \(tokens) tokens."
        }
    }
}

private extension JSONValue {
    var toolName: String? {
        guard case .object(let tool) = self, case .object(let function) = tool["function"],
              case .string(let name) = function["name"] else { return nil }
        return name
    }
}
