import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError, readJson, sendJson } from "../http/index.ts";
import type { Right, Viewer } from "../people/index.ts";
import { type SecretStore, secretChanged } from "./store.ts";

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

function secret(body: unknown, viewer: Viewer, id?: string) {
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
  if (id || fields !== 4 || !("agent" in body)) throw invalid();
  return {
    ...secretLabels(body),
    agent: allowed(viewer, "manage", body.agent),
    value,
  };
}

function allowed(viewer: Viewer, right: Right, agent: unknown) {
  if (typeof agent !== "string")
    throw new HttpError(404, "not_found", "Conversation was not found");
  viewer.require(right, agent);
  return agent;
}

function requireSecret(store: SecretStore, viewer: Viewer, id: string) {
  const agent = store.agentOf(id);
  if (!agent || !viewer.can("chat", agent)) throw secretChanged();
  viewer.require("manage", agent);
}

async function operation(
  store: SecretStore,
  request: IncomingMessage,
  viewer: Viewer,
  id: string | undefined,
  agent: string | undefined,
) {
  if (!id && request.method === "GET") return store.list(allowed(viewer, "chat", agent));
  if (id && request.method === "DELETE") {
    requireSecret(store, viewer, id);
    return store.change({
      id,
    });
  }
  if (request.method !== (id ? "PUT" : "POST")) {
    throw new HttpError(405, "method_not_allowed", "Method is not allowed");
  }

  const change = secret(await readJson(request, 32_768), viewer, id);
  if (id) requireSecret(store, viewer, id);
  return store.change(change);
}

export async function handleSecretRequest(
  store: SecretStore,
  viewer: Viewer,
  request: IncomingMessage,
  response: ServerResponse,
) {
  const route =
    /^\/v1\/secrets(?:\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})|\?agent=([1-9]\d*))?$/.exec(
      request.url ?? "",
    );
  if (!route) return false;

  response.setHeader("cache-control", "no-store");
  sendJson(response, 200, {
    secrets: await operation(store, request, viewer, route[1], route[2]),
  });
  return true;
}
