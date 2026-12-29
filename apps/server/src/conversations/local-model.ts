import { type AssistantMessageEvent, lazyStream, type Provider } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { createProvider } from "@earendil-works/pi-ai/models";
import type { LocalModel, LocalModels } from "../local-models/index.ts";
import { compactionPolicy } from "./ollama-context.ts";

function describe({ id, name, contextWindow, input }: LocalModel) {
  return {
    id,
    name,
    provider: "local",
    api: "openai-completions" as const,
    baseUrl: "http://127.0.0.1/v1",
    contextWindow,
    maxTokens: Math.min(4096, compactionPolicy(contextWindow).reserveTokens),
    input,
    reasoning: true,
    thinkingLevelMap: {
      off: "none",
      minimal: null,
      low: null,
      medium: "medium",
      high: null,
    },
    compat: {
      supportsDeveloperRole: false,
      supportsMidConvoSystemMessages: false,
      supportsStore: false,
      maxTokensField: "max_tokens" as const,
    },
    cost: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    },
  };
}

async function* releasing(events: AsyncIterable<AssistantMessageEvent>, release: () => void) {
  try {
    yield* events;
  } finally {
    release();
  }
}

export function localModelProvider(models: LocalModels) {
  const provider: Provider = createProvider({
    id: "local",
    api: openAICompletionsApi(),
    auth: {
      apiKey: {
        name: "This Mac",
        resolve: async () => ({
          auth: {
            apiKey: "local",
          },
        }),
      },
    },
    models: [],
  });
  const available = () => models.installed.map(describe);

  return {
    modelOverrides: Object.fromEntries(
      models.known.map(({ id, contextWindow }) => [
        `local/${id}`,
        compactionPolicy(contextWindow),
      ]),
    ),
    provider: {
      ...provider,
      getModels: available,
      getAllModels: available,
      streamSimple(model, context, options) {
        return lazyStream(
          model,
          async () => {
            const { address, release } = await models.use(model.id);
            const events = provider.streamSimple(
              {
                ...model,
                baseUrl: address.baseUrl,
              },
              context,
              {
                ...options,
                apiKey: address.token,
              },
            );
            return releasing(events, release);
          },
          undefined,
          options?.signal,
        );
      },
    } satisfies Provider,
  };
}
