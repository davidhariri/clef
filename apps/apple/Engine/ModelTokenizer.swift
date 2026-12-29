import Foundation
import Hub
import MLXLMCommon
import Tokenizers

struct ModelTokenizerLoader: MLXLMCommon.TokenizerLoader {
    func load(from directory: URL) async throws -> any MLXLMCommon.Tokenizer {
        let files = LanguageModelConfigurationFromHub(modelFolder: directory)
        var settings = try await files.tokenizerConfig?.dictionary() ?? [:]
        settings["clean_up_tokenization_spaces"] = settings["clean_up_tokenization_spaces"] ?? false
        if let template = settings["chat_template"]?.string() {
            settings["chat_template"] = Config(renamingReservedVariable(in: template))
        }
        return ModelTokenizer(
            source: try AutoTokenizer.from(tokenizerConfig: Config(settings), tokenizerData: try await files.tokenizerData))
    }

    private func renamingReservedVariable(in template: String) -> String {
        let tag = #/\{%(?!-?\s*(?:end)?call\b)[\s\S]*?%\}/#.wordBoundaryKind(.simple)
        let variable = #/\bcall\b/#.wordBoundaryKind(.simple)
        return template.replacing(tag) { $0.output.replacing(variable, with: "each_call") }
    }
}

private struct ModelTokenizer: MLXLMCommon.Tokenizer {
    let source: any Tokenizers.Tokenizer
    private let emptyThought: EmptyThought?

    init(source: any Tokenizers.Tokenizer) {
        self.source = source
        emptyThought = EmptyThought(source)
    }

    var bosToken: String? { source.bosToken }
    var eosToken: String? { source.eosToken }
    var unknownToken: String? { source.unknownToken }

    func encode(text: String, addSpecialTokens: Bool) -> [Int] {
        source.encode(text: text, addSpecialTokens: addSpecialTokens)
    }

    func decode(tokenIds: [Int], skipSpecialTokens: Bool) -> String {
        source.decode(tokens: tokenIds, skipSpecialTokens: skipSpecialTokens)
    }

    func convertTokenToId(_ token: String) -> Int? {
        source.convertTokenToId(token)
    }

    func convertIdToToken(_ id: Int) -> String? {
        source.convertIdToToken(id)
    }

    func applyChatTemplate(
        messages: [[String: any Sendable]],
        tools: [[String: any Sendable]]?,
        additionalContext: [String: any Sendable]?
    ) throws -> [Int] {
        let prompt = try source.applyChatTemplate(messages: messages, tools: tools, additionalContext: additionalContext)
        guard let emptyThought, additionalContext?["enable_thinking"] as? Bool == false else { return prompt }
        return emptyThought.restored(in: prompt)
    }
}

private struct EmptyThought {
    private let turn: [Int]
    private let thought: [Int]

    init?(_ tokenizer: any Tokenizers.Tokenizer) {
        guard tokenizer.convertTokenToId("<|turn>") != nil, tokenizer.convertTokenToId("<|channel>") != nil else { return nil }
        turn = tokenizer.encode(text: "<|turn>model\n", addSpecialTokens: false)
        thought = tokenizer.encode(text: "<|channel>thought\n<channel|>", addSpecialTokens: false)
    }

    func restored(in prompt: [Int]) -> [Int] {
        var result: [Int] = []
        var rest = prompt[...]
        while let token = rest.first {
            guard rest.starts(with: turn) else {
                result.append(token)
                rest = rest.dropFirst()
                continue
            }
            rest = rest.dropFirst(turn.count)
            result += turn + thought
            if rest.starts(with: thought) { rest = rest.dropFirst(thought.count) }
        }
        return result
    }
}
