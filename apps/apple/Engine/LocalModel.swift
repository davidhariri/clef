import Foundation
import MLX
import MLXLLM
import MLXLMCommon
import MLXVLM

enum ReplyEvent: Sendable {
    case text(String)
    case thinking(String)
    case call(ReplyRequest.Call)
    case done(GenerateCompletionInfo)
}

private struct SavedModel: Downloader {
    func download(
        id: String, revision: String?, matching patterns: [String], useLatest: Bool,
        progressHandler: @Sendable @escaping (Progress) -> Void
    ) async throws -> URL {
        throw CocoaError(.fileNoSuchFile)
    }
}

actor LocalModel {
    private struct Conversation {
        let session: ChatSession
        let system: String?
        let tools: [JSONValue]?
        let messages: [ReplyRequest.Message]
        let reply: Reply
    }

    private struct Reply {
        var text = ""
        var calls: [ReplyRequest.Call] = []
        var refused = false

        func matches(_ message: ReplyRequest.Message) -> Bool {
            let sent = message.toolCalls ?? []
            return message.role == "assistant"
                && message.text.trimmingCharacters(in: .whitespacesAndNewlines)
                    == text.trimmingCharacters(in: .whitespacesAndNewlines)
                && sent.count == calls.count
                && zip(sent, calls).allSatisfy {
                    $0.id == $1.id && $0.function.name == $1.function.name && $0.values == $1.values
                }
        }
    }

    private static let memoryForChats = Int(ProcessInfo.processInfo.physicalMemory / 8)
    private static let mostRefusedCalls = 3
    private static let spareMemory = 512 * 1024 * 1024

    private let container: ModelContainer
    private let tokenizer: any Tokenizer
    private let defaults: GenerateParameters
    private let reasoning: ReasoningConfig?
    private let context: Int
    private let loadedMemory: Int
    private var kept: [Conversation] = []
    private var last: Task<Void, Never>?

    init(folder: URL, context: Int) async throws {
        Memory.cacheLimit = Self.spareMemory
        let container = try await loadModelContainer(
            from: SavedModel(), using: ModelTokenizerLoader(),
            configuration: .init(directory: folder, embeddingStorage: .backed))
        await container.update { $0.model = PictureReader($0.model) ?? $0.model }
        let configuration = await container.configuration
        self.container = container
        self.context = context
        tokenizer = await container.tokenizer
        defaults = container.defaultGenerateParameters
        reasoning = configuration.reasoningConfig
        loadedMemory = Memory.activeMemory
    }

    nonisolated func reply(to request: ReplyRequest) -> AsyncThrowingStream<ReplyEvent, any Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    try await self.inTurn { try await self.generate(request, into: continuation) }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    private func inTurn(_ work: @escaping @Sendable () async throws -> Void) async throws {
        let previous = last
        let task = Task {
            await previous?.value
            try Task.checkCancellation()
            try await work()
        }
        last = Task { _ = await task.result }
        try await withTaskCancellationHandler { try await task.value } onCancel: { task.cancel() }
    }

    private func generate(
        _ request: ReplyRequest,
        into events: AsyncThrowingStream<ReplyEvent, any Error>.Continuation
    ) async throws {
        try checkLength(request)
        let system = request.messages.first.flatMap { $0.role == "system" ? $0.text : nil }
        let messages = Array(request.messages.dropFirst(system == nil ? 0 : 1))
        let (session, input) = try await session(for: messages, system: system, tools: request.tools)

        session.generateParameters = defaults
        session.generateParameters.maxTokens = min(request.maxTokens ?? context, context)
        session.additionalContext = try? reasoning?.promptStrategy.additionalContext(forThinkingEnabled: request.thinks)

        let reply = try await stream(
            session.streamDetails(to: input), retries: request.refusedCalls < Self.mostRefusedCalls, into: events)
        await session.synchronize()
        try Task.checkCancellation()
        guard !reply.refused else { return }

        kept.insert(
            Conversation(session: session, system: system, tools: request.tools, messages: messages, reply: reply),
            at: 0)
        while kept.count > 1, Memory.activeMemory - loadedMemory > Self.memoryForChats {
            kept.removeLast()
        }
    }

    private func stream(
        _ generation: AsyncThrowingStream<Generation, any Error>,
        retries: Bool,
        into events: AsyncThrowingStream<ReplyEvent, any Error>.Continuation
    ) async throws -> Reply {
        var reply = Reply()
        for try await item in generation {
            switch item {
            case .chunk(let text):
                reply.text += text
                events.yield(.text(text))
            case .reasoning(let text):
                events.yield(.thinking(text))
            case .toolCall(let call):
                let sent = ReplyRequest.Call(call)
                reply.calls.append(sent)
                events.yield(.call(sent))
            case .rejectedToolCall(let rejected):
                report("Refused a tool call: \(rejected.reason.rawValue)")
                guard retries else { throw ReplyError.toolCall }

                reply.refused = true
                events.yield(.call(.init(refused: rejected)))
            case .info(let info):
                note(info)
                events.yield(.done(info))
            case .steering:
                break
            }
        }
        return reply
    }

    private func session(
        for messages: [ReplyRequest.Message], system: String?, tools: [JSONValue]?
    ) async throws -> (ChatSession, [Chat.Message]) {
        let names = Dictionary(
            messages.flatMap { $0.toolCalls ?? [] }.map { ($0.id, $0.function.name) },
            uniquingKeysWith: { $1 })
        let next = (messages.lastIndex { $0.role == "assistant" } ?? -1) + 1
        guard next < messages.count else { throw ReplyError.request }
        let input = try messages[next...].map { try $0.chat(names: names) }

        if let index = kept.firstIndex(where: {
            $0.system == system && $0.tools == tools && next == $0.messages.count + 1
                && messages.starts(with: $0.messages) && $0.reply.matches(messages[next - 1])
        }) {
            return (kept.remove(at: index).session, input)
        }

        let history = try messages[..<next].map { try $0.chat(names: names) }
        let nearest = kept.enumerated()
            .filter { $0.element.system == system && $0.element.tools == tools }
            .max { shared($0.element, messages) < shared($1.element, messages) }
        guard let nearest else {
            let session = ChatSession(
                container, instructions: system, history: history, tools: tools?.compactMap(\.specification))
            return (session, input)
        }

        let session = await nearest.element.session.fork(history: history)
        if shared(nearest.element, messages) == nearest.element.messages.count { kept.remove(at: nearest.offset) }
        return (session, input)
    }

    private func shared(_ conversation: Conversation, _ messages: [ReplyRequest.Message]) -> Int {
        zip(conversation.messages, messages).prefix { $0 == $1 }.count
    }

    private func checkLength(_ request: ReplyRequest) throws {
        let calls = request.messages.flatMap { $0.toolCalls ?? [] }.map(\.function.arguments)
        let tools = try request.tools.map { String(decoding: try JSONEncoder().encode($0), as: UTF8.self) } ?? ""
        let text = (request.messages.map(\.text) + calls + [tools]).joined(separator: "\n")
        guard text.utf8.count > context else { return }

        let tokens = tokenizer.encode(text: text, addSpecialTokens: false).count
        guard tokens < context else { throw ReplyError.tooLong(tokens: tokens, limit: context) }
    }

    private func note(_ info: GenerateCompletionInfo) {
        let gigabytes = { (bytes: Int) in (Double(bytes) / 1_073_741_824).formatted(.number.precision(.fractionLength(1))) }
        report(
            "read \(info.promptTokenCount) and reused \(info.cachedPromptTokenCount) tokens in "
                + "\(info.promptTime.formatted(.number.precision(.fractionLength(1)))) s, wrote \(info.generationTokenCount) in "
                + "\(info.generateTime.formatted(.number.precision(.fractionLength(1)))) s, "
                + "keeping \(kept.count) other chats, using \(gigabytes(Memory.activeMemory)) GB, at most \(gigabytes(Memory.peakMemory)) GB")
    }
}

private extension ReplyRequest.Call {
    init(refused call: RejectedToolCall) {
        let unknown = call.reason == .undeclaredTool ? call.toolName : nil
        self.init(
            id: "call_\(UUID().uuidString.lowercased())",
            function: .init(name: unknown ?? "unreadable_tool_call", arguments: "{}"))
    }

    init(_ call: ToolCall) {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        let arguments = (try? encoder.encode(call.function.arguments)).map { String(decoding: $0, as: UTF8.self) }
        self.init(
            id: call.id ?? "call_\(UUID().uuidString.lowercased())",
            function: .init(name: call.function.name, arguments: arguments ?? "{}"))
    }
}

private extension JSONValue {
    var specification: ToolSpec? { sendable as? ToolSpec }

    var sendable: any Sendable {
        switch self {
        case .null: NSNull()
        case .bool(let value): value
        case .int(let value): value
        case .double(let value): value
        case .string(let value): value
        case .array(let values): values.map(\.sendable)
        case .object(let values): values.mapValues(\.sendable)
        }
    }
}
