import Foundation
import Hub
import MLXLMCommon
import Tokenizers

struct ModelTokenizerLoader: MLXLMCommon.TokenizerLoader {
    func load(from directory: URL) async throws -> any MLXLMCommon.Tokenizer {
        let files = LanguageModelConfigurationFromHub(modelFolder: directory)
        var settings = try await files.tokenizerConfig?.dictionary() ?? [:]
        settings["clean_up_tokenization_spaces"] = settings["clean_up_tokenization_spaces"] ?? false
        return ModelTokenizer(
            source: try AutoTokenizer.from(tokenizerConfig: Config(settings), tokenizerData: try await files.tokenizerData))
    }
}

private struct ModelTokenizer: MLXLMCommon.Tokenizer {
    let source: any Tokenizers.Tokenizer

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
        try source.applyChatTemplate(messages: messages, tools: tools, additionalContext: additionalContext)
    }
}
