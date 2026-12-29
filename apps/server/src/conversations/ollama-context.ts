import { lazyStream, type Provider } from "@earendil-works/pi-ai";
import type { CompactionPolicy } from "@earendil-works/pi-durable";

const unavailable =
  "Could not read Ollama's active context limit. Check that Ollama is running, then try again.";
const minimumContext = 16384;
const tooSmall =
  "Ollama's context length is too small for agents. Set it to 32k or more in Ollama's settings, then try again.";

function canonicalName(model: string) {
  return model.slice(model.lastIndexOf("/") + 1).includes(":") ? model : `${model}:latest`;
}

async function runningContext(baseUrl: string, model: string, signal: AbortSignal) {
  const response = await fetch(new URL("/api/ps", baseUrl), {
    redirect: "error",
    signal: AbortSignal.any([
      signal,
      AbortSignal.timeout(3000),
    ]),
  });
  if (!response.ok) throw new Error(unavailable);

  const body: unknown = await response.json();
  if (!body || typeof body !== "object" || !("models" in body) || !Array.isArray(body.models)) {
    throw new Error(unavailable);
  }

  for (const item of body.models) {
    const limit = contextFor(item, model);
    if (limit !== undefined) return limit;
  }
  return undefined;
}

function contextFor(item: unknown, model: string) {
  if (!item || typeof item !== "object") return;
  const name = "name" in item ? item.name : "model" in item ? item.model : undefined;
  if (typeof name !== "string" || canonicalName(name) !== canonicalName(model)) return;

  const limit = "context_length" in item ? item.context_length : undefined;
  if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit <= 0) {
    throw new Error(unavailable);
  }
  return limit;
}

async function discoverContext(baseUrl: string, model: string, signal: AbortSignal) {
  const active = await runningContext(baseUrl, model, signal);
  if (active !== undefined) return active;

  const response = await fetch(new URL("/api/generate", baseUrl), {
    method: "POST",
    headers: {
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model,
      stream: false,
    }),
    redirect: "error",
    signal,
  });
  if (!response.ok) throw new Error(unavailable);
  await response.arrayBuffer();

  const loaded = await runningContext(baseUrl, model, signal);
  if (loaded === undefined) throw new Error(unavailable);
  return loaded;
}

export function compactionPolicy(contextWindow: number): CompactionPolicy {
  return {
    enabled: true,
    reserveTokens: Math.min(16384, Math.floor(contextWindow / 8)),
    keepRecentTokens: Math.min(20000, Math.floor(contextWindow / 4)),
    backgroundTokens: Math.min(32768, Math.floor(contextWindow / 8)),
  };
}

export function ollamaContext(provider: Provider) {
  const modelOverrides: Record<string, CompactionPolicy> = {};
  const pending = new Map<string, Promise<void>>();
  const attempted = new Set<string>();
  const failures = new Map<string, string>();

  async function refresh(id: string, signal?: AbortSignal) {
    const model = provider.getModels().find((item) => item.id === id);
    if (!model) return;
    attempted.add(id);

    const timeout = AbortSignal.timeout(120000);
    const requestSignal = signal
      ? AbortSignal.any([
          signal,
          timeout,
        ])
      : timeout;
    try {
      const limit = await discoverContext(model.baseUrl, id, requestSignal);
      if (limit < minimumContext) throw new Error(tooSmall);

      model.contextWindow = limit;
      const compaction = compactionPolicy(limit);
      model.maxTokens = Math.min(4096, compaction.reserveTokens);
      modelOverrides[`ollama/${id}`] = compaction;
      failures.delete(id);
    } catch (error) {
      failures.set(
        id,
        error instanceof Error && error.message === tooSmall ? tooSmall : unavailable,
      );
      model.contextWindow = 0;
      delete modelOverrides[`ollama/${id}`];
    }
  }

  async function prepare(id: string, signal?: AbortSignal) {
    const existing = pending.get(id);
    if (existing !== undefined) return existing;

    const request = refresh(id, signal).finally(() => pending.delete(id));
    pending.set(id, request);
    await request;
  }

  return {
    modelOverrides,
    prepare,
    provider: {
      ...provider,
      streamSimple(model, context, options) {
        return lazyStream(
          model,
          async () => {
            if (!attempted.has(model.id) || pending.has(model.id))
              await prepare(model.id, options?.signal);
            const current = provider.getModels().find((item) => item.id === model.id);
            if (!current || current.contextWindow <= 0)
              throw new Error(failures.get(model.id) ?? unavailable);
            return provider.streamSimple(
              {
                ...model,
                contextWindow: current.contextWindow,
                maxTokens: current.maxTokens,
              },
              context,
              options,
            );
          },
          undefined,
          options?.signal,
        );
      },
    } satisfies Provider,
  };
}
