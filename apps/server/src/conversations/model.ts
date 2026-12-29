import type { Api, Message, Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import {
  createModels,
  createProvider,
  getSupportedThinkingLevels,
  type Models,
  type Provider,
} from "@earendil-works/pi-ai/models";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { defineExtension, GenerationTask, hook, type ModelRef } from "@earendil-works/pi-durable";
import type { LocalModels } from "../local-models/index.ts";
import { keyProvider, keyProviders, type Providers } from "../providers/index.ts";
import { localModelProvider } from "./local-model.ts";
import { measureModelTiming } from "./model-timing.ts";
import { ollamaContext } from "./ollama-context.ts";
import { generateImages, imageModel } from "./openai-images.ts";

export type ModelChoice = {
  provider: string;
  model: string;
  displayName?: string;
  thinkingLevels?: ModelThinkingLevel[];
  supportsTools?: false;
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
      throw new Error("Invalid Ollama model in HOMEWARD_MODEL or HOMEWARD_MODELS");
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

export function selectModels(
  selection: string,
  additional: readonly string[],
  providers: Providers,
  localModels: LocalModels,
) {
  const { credentials, subscription } = providers;
  const models = createModels({
    credentials,
  });
  const choices = Array.from(
    new Set([
      selection,
      ...additional.filter((id) => id !== imageModel.id),
    ]),
    choice,
  );
  const local = choices.filter(({ provider }) => provider === "ollama");
  const cloud = choices.filter(({ provider }) => provider === "openai");
  const ollama = local.length ? ollamaContext(ollamaProvider(local)) : undefined;

  if (ollama) {
    models.setProvider(measureModelTiming(ollama.provider));
  }

  const installed = localModelProvider(localModels);
  models.setProvider(measureModelTiming(installed.provider));

  for (const id of keyProviders)
    models.setProvider(
      measureModelTiming(listedProvider(keyProvider(id), () => providers.keyModels(id))),
    );

  if (subscription) {
    models.setProvider(measureModelTiming(subscriptionProvider(providers)));
  } else if (cloud.length) {
    const provider = openaiProvider();
    const approved = provider
      .getModels()
      .filter(({ id }) => cloud.some(({ model }) => model === id));
    if (approved.length !== cloud.length) {
      throw new Error("Unknown OpenAI model in HOMEWARD_MODEL or HOMEWARD_MODELS");
    }
    if (!process.env.OPENAI_API_KEY?.trim()) {
      throw new Error("OPENAI_API_KEY is required for OpenAI models");
    }

    const images = additional.includes(imageModel.id);
    models.setProvider(
      measureModelTiming({
        ...provider,
        getModels: () => approved,
        getAllModels: () =>
          images
            ? [
                ...approved,
                imageModel,
              ]
            : approved,
        ...(images && {
          imageApis: [
            imageModel.api,
          ],
          generateImages,
        }),
      }),
    );
  }

  function startingModel(): ModelRef {
    const selected = modelRef(choice(selection));
    if (models.getModel(selected.provider, selected.modelId)) return selected;

    const [plan] = models.getModels("openai");
    const keyed = keyProviders.flatMap((id) => models.getModels(id));
    const first =
      plan ??
      keyed.find(({ id }) => /sonnet|flash/.test(id)) ??
      keyed[0] ??
      models.getModels("local")[0];
    return first
      ? {
          provider: first.provider,
          modelId: first.id,
        }
      : selected;
  }

  async function choicesWithOptions() {
    const configured = subscription ? local : choices;
    const [options] = await Promise.all([
      Promise.all(configured.map((entry) => modelOptions(models, entry))),
      providers.refreshModels(models),
    ]);

    const signedIn = subscription ? models.getModels("openai") : [];
    const keyed = keyProviders.flatMap((id) => models.getModels(id));
    const account = [
      ...models.getModels("local"),
      ...signedIn,
      ...keyed,
    ].map(({ provider, id, name }) =>
      modelOptions(models, {
        provider,
        model: id,
        displayName: name,
      }),
    );
    return [
      ...options,
      ...(await Promise.all(account)),
    ];
  }

  return {
    models,
    choices: choicesWithOptions,
    startingModel,
    compaction: {
      modelOverrides: Object.assign(ollama?.modelOverrides ?? {}, installed.modelOverrides),
    },
    async prepare(model: ModelRef | undefined, signal?: AbortSignal) {
      if (model?.provider === "ollama") await ollama?.prepare(model.modelId, signal);
    },
  };
}

const cacheHeaders = new WeakMap<
  Message,
  {
    session_id: string;
  }
>();

export function temporaryChatGPTSessionHeaders(sessionFor: (id: string) => string | undefined) {
  return defineExtension({
    name: "chatgpt-cache",
    hooks: [
      hook(GenerationTask, {
        beforeRequest({ messages }, { conversationId }) {
          const tail = messages.at(-1);
          const session = sessionFor(String(conversationId));
          if (tail && session)
            cacheHeaders.set(tail, {
              session_id: session,
            });
          return undefined;
        },
      }),
    ],
  });
}

function listed<Item extends Model<Api>>(
  catalog: readonly Item[],
  entries: () => Providers["models"],
) {
  return () =>
    entries().flatMap(({ id, name }) => {
      const model = catalog.find((entry) => entry.id === id);
      return model
        ? [
            {
              ...model,
              name,
            },
          ]
        : [];
    });
}

function listedProvider(provider: Provider, entries: () => Providers["models"]): Provider {
  const available = listed(provider.getModels(), entries);
  return {
    ...provider,
    auth: {
      apiKey: {
        name: provider.name,
        resolve: async ({ credential }) =>
          credential?.key
            ? {
                auth: {
                  apiKey: credential.key,
                },
              }
            : undefined,
      },
    },
    getModels: available,
    getAllModels: available,
  };
}

function subscriptionProvider(providers: Providers): ReturnType<typeof openaiProvider> {
  const provider = openaiProvider();
  if (!provider.auth.oauth) throw new Error("Missing ChatGPT provider");
  const available = listed(provider.getModels(), () => providers.models);

  return {
    ...provider,
    auth: {
      oauth: provider.auth.oauth,
    },
    getModels: available,
    getAllModels: available,
    streamSimple(model, context, options) {
      const tail = context.messages.at(-1);

      return provider.streamSimple(model, context, {
        ...options,
        headers: {
          ...options?.headers,
          ...(options?.sessionId && {
            session_id: options.sessionId,
          }),
          ...(tail && cacheHeaders.get(tail)),
        },
        onPayload: subscriptionPayload,
      });
    },
  };
}

function subscriptionPayload(payload: unknown) {
  if (
    !payload ||
    typeof payload !== "object" ||
    !("input" in payload) ||
    !Array.isArray(payload.input)
  )
    return;
  const input = payload.input.map((item) =>
    item.role === "system"
      ? {
          ...item,
          role: "developer",
        }
      : item,
  );
  if ("tools" in payload && Array.isArray(payload.tools) && payload.tools.length) {
    input.unshift({
      type: "additional_tools",
      role: "developer",
      tools: payload.tools,
    });
    return {
      ...payload,
      input,
      tools: undefined,
    };
  }
  return {
    ...payload,
    input,
  };
}

export async function modelOptions(models: Models, choice: ModelChoice): Promise<ModelChoice> {
  const model = models.getModel(choice.provider, choice.model);
  if (!model?.reasoning) return choice;

  const supported = getSupportedThinkingLevels(model);
  const options =
    choice.provider === "ollama"
      ? await ollamaOptions(model.baseUrl, model.id, supported)
      : {
          thinkingLevels: supported,
        };
  const { thinkingLevels } = options;
  return {
    ...choice,
    ...("supportsTools" in options &&
      options.supportsTools === false && {
        supportsTools: false,
      }),
    ...(thinkingLevels.some((level) => level !== "off") && {
      thinkingLevels,
    }),
  };
}

async function ollamaOptions(
  baseUrl: string,
  model: string,
  supported: ModelThinkingLevel[],
): Promise<{
  thinkingLevels: ModelThinkingLevel[];
  supportsTools?: false;
}> {
  const unknown = {
    thinkingLevels: [],
  };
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
    if (!response.ok) return unknown;

    const { thinking, capabilities } = await response.json();
    const values: unknown[] = Array.isArray(thinking?.values) ? thinking.values : [];
    const available = new Set(
      values.map((value) => {
        if (value === false) return "off";
        if (value === true) return "medium";
        return value;
      }),
    );
    const noTools =
      Array.isArray(capabilities) &&
      capabilities.includes("completion") &&
      !capabilities.includes("tools");
    return {
      thinkingLevels: supported.filter((level) => available.has(level)),
      ...(noTools && {
        supportsTools: false,
      }),
    };
  } catch {
    return unknown;
  }
}

function ollamaProvider(choices: ModelChoice[]) {
  const host = process.env.HOMEWARD_OLLAMA_HOST ?? "127.0.0.1";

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
      contextWindow: 0,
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
