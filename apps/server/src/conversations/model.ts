import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import {
  createModels,
  createProvider,
  getSupportedThinkingLevels,
  type Models,
} from "@earendil-works/pi-ai/models";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import type { ModelRef } from "@earendil-works/pi-durable";
import { measureModelTiming } from "./model-timing.ts";

export type ModelChoice = {
  provider: string;
  model: string;
  thinkingLevels?: ModelThinkingLevel[];
};

export function modelRef({ provider, model }: ModelChoice): ModelRef {
  return {
    provider,
    modelId: model,
  };
}

function choice(selection: string): ModelChoice {
  if (selection.startsWith("ollama/")) {
    const model = selection.slice("ollama/".length);
    if (!/^[a-z0-9_][a-z0-9_.-]*(?:[/:][a-z0-9_][a-z0-9_.-]*)*$/i.test(model)) {
      throw new Error("Invalid Ollama model in CLEF_MODEL or CLEF_MODELS");
    }
    return {
      provider: "ollama",
      model,
    };
  }

  return {
    provider: "openai",
    model: selection,
  };
}

export function selectModels(selection: string, additional: readonly string[]) {
  const models = createModels();
  const choices = Array.from(
    new Set([
      selection,
      ...additional,
    ]),
    choice,
  );
  const local = choices.filter(({ provider }) => provider === "ollama");
  const cloud = choices.filter(({ provider }) => provider === "openai");

  if (local.length) {
    models.setProvider(measureModelTiming(ollamaProvider(local)));
  }

  if (cloud.length) {
    const provider = openaiProvider();
    const approved = provider
      .getModels()
      .filter(({ id }) => cloud.some(({ model }) => model === id));
    if (approved.length !== cloud.length) {
      throw new Error("Unknown OpenAI model in CLEF_MODEL or CLEF_MODELS");
    }
    if (!process.env.OPENAI_API_KEY?.trim()) {
      throw new Error("OPENAI_API_KEY is required for OpenAI models");
    }

    models.setProvider(
      measureModelTiming({
        ...provider,
        getModels: () => approved,
        getAllModels: () => approved,
      }),
    );
  }

  return {
    models,
    choices,
    model: modelRef(choice(selection)),
  };
}

export async function modelOptions(models: Models, choice: ModelChoice): Promise<ModelChoice> {
  const model = models.getModel(choice.provider, choice.model);
  if (!model?.reasoning) return choice;

  const supported = getSupportedThinkingLevels(model);
  const thinkingLevels =
    choice.provider === "ollama"
      ? await ollamaLevels(model.baseUrl, model.id, supported)
      : supported;

  return thinkingLevels.some((level) => level !== "off")
    ? {
        ...choice,
        thinkingLevels,
      }
    : choice;
}

async function ollamaLevels(baseUrl: string, model: string, supported: ModelThinkingLevel[]) {
  try {
    const response = await fetch(new URL("/api/show", baseUrl), {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) return [];

    const values = (await response.json()).thinking?.values;
    if (!Array.isArray(values)) return [];

    const available = new Set(
      values.map((value) => {
        if (value === false) return "off";
        if (value === true) return "medium";
        return value;
      }),
    );
    return supported.filter((level) => available.has(level));
  } catch {
    return [];
  }
}

function ollamaProvider(choices: ModelChoice[]) {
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
    models: choices.map(({ model: modelId }) => ({
      id: modelId,
      name: modelId,
      provider: "ollama",
      api: "openai-completions",
      baseUrl: `http://${host}:11434/v1`,
      contextWindow: 32768,
      maxTokens: 4096,
      input: [
        "text",
        "image",
      ],
      reasoning: true,
      thinkingLevelMap: {
        off: "none",
        xhigh: "xhigh",
        max: "max",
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
    })),
  });
}
