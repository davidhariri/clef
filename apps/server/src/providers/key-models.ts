import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import { HttpError } from "../http/index.ts";

export const keyProviders = [
  "anthropic",
  "google",
] as const;

export type KeyProvider = (typeof keyProviders)[number];

export type ListedModel = {
  id: string;
  name: string;
};

const catalogs = {
  anthropic: {
    provider: anthropicProvider,
    url: "https://api.anthropic.com/v1/models?limit=1000",
    headers: (key: string) => ({
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
    }),
    list: anthropicModels,
  },
  google: {
    provider: googleProvider,
    url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000",
    headers: (key: string) => ({
      "x-goog-api-key": key,
    }),
    list: googleModels,
  },
};

export function isKeyProvider(value: string): value is KeyProvider {
  return keyProviders.some((provider) => provider === value);
}

export function keyProvider(id: KeyProvider) {
  return catalogs[id].provider();
}

export async function keyModels(id: KeyProvider, key: string, signal: AbortSignal) {
  const { url, headers, list, provider } = catalogs[id];
  const response = await fetch(url, {
    headers: headers(key),
    redirect: "error",
    signal,
  }).catch(() => undefined);
  if (
    response &&
    [
      400,
      401,
      403,
    ].includes(response.status)
  )
    throw new HttpError(400, "invalid_key", "The provider did not accept this key");

  const body = response?.ok ? await response.json().catch(() => undefined) : undefined;
  const listed: ListedModel[] | undefined = body && list(body);
  if (!listed) throw new HttpError(502, "provider_error", "Could not check this key");

  const supported = new Set(
    provider()
      .getModels()
      .map((model) => model.id),
  );
  return listed.filter((model) => supported.delete(model.id));
}

function anthropicModels(body: { data?: unknown }): ListedModel[] | undefined {
  if (!Array.isArray(body.data)) return;
  return body.data.map((item) => ({
    id: String(item?.id),
    name: String(item?.display_name ?? item?.id),
  }));
}

function googleModels(body: { models?: unknown }): ListedModel[] | undefined {
  if (!Array.isArray(body.models)) return;
  return body.models
    .map((item) => ({
      id: String(item?.name).replace("models/", ""),
      name: String(item?.displayName ?? item?.name),
      methods: item?.supportedGenerationMethods,
    }))
    .filter(
      ({ id, methods }) =>
        /^gemini-(?!robotics)/.test(id) &&
        !id.endsWith("-customtools") &&
        Array.isArray(methods) &&
        methods.includes("generateContent"),
    )
    .map(({ id, name }) => ({
      id,
      name,
    }));
}
