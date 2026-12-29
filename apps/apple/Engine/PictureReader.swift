import MLX
import MLXLMCommon
import MLXScriptedLM
import MLXVLM

final class PictureReader: ForwardingLanguageModel {
    private let pictureToken: Int

    init?(_ model: any LanguageModel) {
        switch model {
        case let model as Gemma4: pictureToken = model.config.imageTokenId
        case let model as Gemma4Unified: pictureToken = model.config.imageTokenId
        default: return nil
        }
        super.init(wrapping: model)
    }

    override func prepare(
        _ input: LMInput, cache: [KVCache], state: LMOutput.State?, prefill: PrefillParameters
    ) throws -> PrepareResult {
        guard let parts = parts(of: input), let end = parts.last else {
            return try super.prepare(input, cache: cache, state: state, prefill: prefill)
        }

        for part in parts.dropLast() {
            try Task.checkCancellation()
            _ = try super.prepare(part, cache: cache, state: state, prefill: prefill)
            eval(cache)
            Memory.clearCache()
        }
        return try super.prepare(end, cache: cache, state: state, prefill: prefill)
    }

    private func parts(of input: LMInput) -> [LMInput]? {
        guard let image = input.image, input.video == nil, input.audio == nil, input.text.mask == nil,
            input.text.tokens.ndim == 2, input.text.tokens.dim(0) == 1
        else { return nil }

        let tokens = input.text.tokens.asArray(Int.self)
        let pictures = tokens.indices.split { tokens[$0] != pictureToken }.map { $0.startIndex..<$0.endIndex }
        guard pictures.count == image.pixels.dim(0) else { return nil }

        var parts: [LMInput] = []
        var read = 0
        for (index, picture) in pictures.enumerated() {
            if read < picture.lowerBound { parts.append(text(tokens[read..<picture.lowerBound])) }
            parts.append(
                LMInput(
                    text: text(tokens[picture]).text,
                    image: .init(
                        pixels: image.pixels[index..<index + 1],
                        positionIds: image.positionIds.map { $0[index..<index + 1] },
                        frames: image.frames.map { [$0[index]] })))
            read = picture.upperBound
        }
        if read < tokens.count { parts.append(text(tokens[read...])) }
        return parts
    }

    private func text(_ tokens: ArraySlice<Int>) -> LMInput {
        LMInput(tokens: MLXArray(Array(tokens)).expandedDimensions(axis: 0))
    }
}
