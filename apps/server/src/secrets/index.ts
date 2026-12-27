import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError, readJson, sendJson } from "../http/index.ts";
import type { SecretStore } from "./store.ts";

export { type SecretStore, secretStore } from "./store.ts";

function invalid() {
  return new HttpError(400, "invalid_secret", "Check the collection, name and value");
}

function label(input: unknown) {
  if (typeof input !== "string" || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(input)) {
    throw invalid();
  }

  const text = input.normalize().trim();
  if (!text || Array.from(text).length > 64) throw invalid();
  return text;
}

export function secretLabels(body: unknown) {
  if (!body || typeof body !== "object" || !("collection" in body) || !("name" in body))
    throw invalid();
  return {
    collection: label(body.collection),
    name: label(body.name),
  };
}

function secret(body: unknown, hasAgent: (id: string) => boolean, id?: string) {
  if (!body || typeof body !== "object" || !("value" in body)) throw invalid();
  const { value } = body;
  if (typeof value !== "string" || !value.trim() || value.includes("\0") || /\p{Cs}/u.test(value))
    throw invalid();
  if (Buffer.byteLength(value) > 4096) {
    throw new HttpError(413, "secret_too_large", "Use at most 4096 UTF-8 bytes");
  }

  const fields = Object.keys(body).length;
  if (id && fields === 1)
    return {
      id,
      value,
    };
  if (id || fields !== ("requestedBy" in body ? 4 : 3)) throw invalid();
  const labels = secretLabels(body);
  if (!("requestedBy" in body))
    return {
      ...labels,
      value,
    };
  const { requestedBy } = body;
  if (typeof requestedBy !== "string" || !/^[1-9]\d*$/.test(requestedBy) || !hasAgent(requestedBy))
    throw invalid();
  return {
    ...labels,
    value,
    requestedBy,
  };
}

async function operation(
  store: SecretStore["manage"],
  request: IncomingMessage,
  hasAgent: (id: string) => boolean,
  id?: string,
) {
  if (!id && request.method === "GET") return store();
  if (id && request.method === "DELETE")
    return store({
      id,
    });
  if (request.method !== (id ? "PUT" : "POST")) {
    throw new HttpError(405, "method_not_allowed", "Method is not allowed");
  }

  return store(secret(await readJson(request, 32_768), hasAgent, id));
}

export async function handleSecretRequest(
  store: SecretStore,
  hasAgent: (id: string) => boolean,
  request: IncomingMessage,
  response: ServerResponse,
) {
  const route = /^\/v1\/secrets(?:\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}))?$/.exec(
    request.url ?? "",
  );
  if (!route) return false;

  response.setHeader("cache-control", "no-store");
  sendJson(response, 200, {
    secrets: await operation(store.manage, request, hasAgent, route[1]),
  });
  return true;
}
