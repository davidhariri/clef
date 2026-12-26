import type { IncomingMessage, ServerResponse } from "node:http";
import type { Models } from "@earendil-works/pi-ai/models";
import { HttpError, readJson, sendJson } from "../http/index.ts";
import { openCredentials } from "./credentials.ts";
import { accountModels, revoke, signIn } from "./openai.ts";

const path = "/v1/providers/openai";
const catalogLifetime = 5 * 60_000;

function invalid() {
  return new HttpError(400, "invalid_sign_in", "Sign in again");
}

function conflict() {
  return new HttpError(409, "provider_conflict", "Check the OpenAI connection in Settings");
}

function port(body: unknown) {
  if (!body || typeof body !== "object" || !("port" in body)) throw invalid();
  const { port } = body;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1024 || port > 65535)
    throw invalid();
  return port;
}

function callback(body: unknown) {
  if (
    !body ||
    typeof body !== "object" ||
    !("state" in body) ||
    !("code" in body) ||
    !("clientId" in body)
  )
    throw invalid();
  const { state, code, clientId } = body;
  if (
    typeof state !== "string" ||
    typeof code !== "string" ||
    !code ||
    typeof clientId !== "string" ||
    !clientId.trim()
  )
    throw invalid();
  return {
    state,
    code,
    clientId,
  };
}

export function openProviders(directory: string, key?: string) {
  const managed = Boolean(process.env.OPENAI_API_KEY?.trim());
  const store = !managed && key ? openCredentials(directory, key) : undefined;
  let pending: ReturnType<typeof signIn> | undefined;
  let connecting = false;
  let checkAfter = 0;
  let checking: Promise<void> | undefined;

  async function refresh(registry: Models) {
    const signal = AbortSignal.timeout(1500);
    const auth = await registry.getAuth("openai", {
      signal,
    });
    const access = auth?.auth.apiKey;
    if (!access || store?.session?.access !== access) return;

    const models = await accountModels(access, signal);
    await store.updateModels(access, models);
    checkAfter = Date.now() + catalogLifetime;
  }

  function status() {
    if (!store)
      return {
        status: managed ? "serverManaged" : "unavailable",
      };

    const session = store.session;
    return session
      ? {
          status: "connected",
          email: session.email,
        }
      : {
          status: "disconnected",
        };
  }

  async function complete(body: unknown) {
    const { state, code, clientId } = callback(body);
    if (!store || store.session || connecting) throw conflict();
    const attempt = pending;
    if (!attempt || attempt.state !== state || attempt.expires <= Date.now()) throw invalid();
    pending = undefined;
    connecting = true;

    try {
      store.connect(await attempt.complete(code, clientId));
      checkAfter = Date.now() + catalogLifetime;
      return status();
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(502, "provider_error", "Could not connect to OpenAI");
    } finally {
      connecting = false;
    }
  }

  async function request(req: IncomingMessage) {
    if (req.method === "GET" && req.url === path) return status();
    if (!store || connecting) throw conflict();
    if (req.method !== "DELETE" || req.url !== path) return authorize(req);

    pending = undefined;
    const session = await store.disconnect();
    return {
      status: "disconnected",
      revoked: session ? await revoke(session) : true,
    };
  }

  async function authorize(req: IncomingMessage) {
    if (req.method !== "POST" || req.url === path)
      throw new HttpError(405, "method_not_allowed", "Method is not allowed");
    const body = await readJson(req, 16_384);
    if (req.url === `${path}/callback`) return complete(body);
    if (!store || store.session || connecting) throw conflict();
    pending = signIn(store.host, port(body));
    return {
      url: pending.url,
    };
  }

  return {
    credentials: store?.credentials,
    get models() {
      return store?.session?.models ?? [];
    },
    async refreshModels(registry: Models) {
      if (!store?.session || Date.now() < checkAfter) return;

      checking ??= refresh(registry)
        .catch(() => {
          checkAfter = Date.now() + 30_000;
        })
        .finally(() => {
          checking = undefined;
        });
      await checking;
    },
    async close() {
      await checking;
      await store?.close();
    },
    async handle(req: IncomingMessage, response: ServerResponse) {
      if (req.url !== path && req.url !== `${path}/sign-in` && req.url !== `${path}/callback`)
        return false;
      response.setHeader("cache-control", "no-store");
      sendJson(response, 200, await request(req));
      return true;
    },
  };
}

export type Providers = ReturnType<typeof openProviders>;
