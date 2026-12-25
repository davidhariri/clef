import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { createModels, createProvider } from "@earendil-works/pi-ai/models";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { measureModelTiming } from "./model-timing.ts";

export function selectModel(selection: string) {
  const models = createModels();
  const local = selection.startsWith("ollama/");
  const modelId = local ? selection.slice("ollama/".length) : selection;
  const provider = local ? ollamaProvider(modelId) : openaiProvider();

  models.setProvider(measureModelTiming(provider));

  if (!modelId || !models.getModel(provider.id, modelId)) {
    throw new Error("Unknown CLEF_MODEL");
  }

  return {
    models,
    model: {
      provider: provider.id,
      modelId,
    },
  };
}

function ollamaProvider(modelId: string) {
  const host = process.env.CLEF_OLLAMA_HOST ?? "127.0.0.1";

  if (host !== "127.0.0.1" && host !== "host.docker.internal") {
    throw new Error("Ollama must run on the local host");
  }

  return createProvider({
    id: "ollama",
    api: openAICompletionsApi(),
    auth: {
      apiKey: {
        name: "Ollama",
        resolve: async () => ({
          auth: {
            apiKey: "ollama",
          },
        }),
      },
    },
    models: [
      {
        id: modelId,
        name: modelId,
        provider: "ollama",
        api: "openai-completions",
        baseUrl: `http://${host}:11434/v1`,
        contextWindow: 32768,
        maxTokens: 4096,
        input: [
          "text",
        ],
        reasoning: true,
        thinkingLevelMap: {
          off: "none",
        },
        compat: {
          supportsDeveloperRole: false,
          supportsMidConvoSystemMessages: modelId.split(":")[0] === "qwen3.5",
          supportsStore: false,
          maxTokensField: "max_tokens",
        },
        cost: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
        },
      },
    ],
  });
}
