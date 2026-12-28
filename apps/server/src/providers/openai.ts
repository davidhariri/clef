import { createHash, randomBytes } from "node:crypto";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { HttpError } from "../http/index.ts";
import type { Subscription } from "./credentials.ts";

const issuer = "https://auth.openai.com";
const resource = "https://api.openai.com/v1";
const permission = "chatgpt.tokens.use.direct";
const registration = "dynamic_agent_client";
const oauth = `${issuer}/api/accounts/oauth`;

function random() {
  return randomBytes(32).toString("base64url");
}

export function signIn(host: string, port: number) {
  const verifier = random();
  const nonce = random();
  const state = random();
  const redirect = `http://127.0.0.1:${port}/auth/callback`;
  const query = new URLSearchParams({
    client_id: registration,
    agent_name_hint: "Homeward",
    ext_agent_host_id: `urn:uuid:${host}`,
    response_type: "code",
    redirect_uri: redirect,
    scope: `openid profile email offline_access resource.invoke ${permission}`,
    resource,
    nonce,
    state,
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  });

  return {
    url: `${issuer}/api/accounts/authorize?${query}`,
    state,
    expires: Date.now() + 300_000,
    async complete(code: string, clientId: string): Promise<Subscription> {
      if (clientId === registration) throw new HttpError(400, "invalid_client", "Sign in again");
      const tokens = await exchange(
        new URLSearchParams({
          grant_type: "authorization_code",
          client_id: clientId,
          code,
          code_verifier: verifier,
          redirect_uri: redirect,
          resource,
        }),
      );
      const identity = await verifyIdentity(tokens.id_token, clientId, nonce);
      const session = {
        clientId,
        refresh: tokens.refresh_token,
      };

      try {
        const models = await accountModels(tokens.access_token, AbortSignal.timeout(10_000));
        if (!models.length) throw new HttpError(422, "no_models", "No compatible ChatGPT models");
        return {
          type: "oauth",
          ...session,
          ...identity,
          access: tokens.access_token,
          expires: Date.now() + tokens.expires_in * 1000,
          scopes: tokens.scope.split(/\s+/),
          models,
        };
      } catch (error) {
        await revoke(session);
        throw error;
      }
    },
  };
}

async function exchange(body: URLSearchParams) {
  const response = await fetch(`${oauth}/token`, {
    method: "POST",
    body,
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error("OpenAI exchange failed");
  const tokens = await response.json();
  if (typeof tokens.scope !== "string" || !tokens.scope.split(/\s+/).includes(permission)) {
    throw new HttpError(403, "plan_required", "Allow Homeward to use your ChatGPT plan");
  }
  if (
    tokens.token_type?.toLowerCase() !== "bearer" ||
    typeof tokens.id_token !== "string" ||
    typeof tokens.access_token !== "string" ||
    !tokens.access_token ||
    typeof tokens.refresh_token !== "string" ||
    !tokens.refresh_token ||
    !Number.isSafeInteger(tokens.expires_in) ||
    tokens.expires_in < 1
  )
    throw new Error("Incomplete OpenAI exchange");

  return tokens;
}

async function verifyIdentity(token: string, clientId: string, nonce: string) {
  const { createRemoteJWKSet, jwtVerify } = await import("jose");
  const keys = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));
  const { payload } = await jwtVerify(token, keys, {
    algorithms: [
      "RS256",
    ],
    issuer,
    audience: clientId,
    requiredClaims: [
      "exp",
      "sub",
      "nonce",
    ],
  });
  if (
    payload.nonce !== nonce ||
    !payload.sub ||
    (payload.azp !== undefined && payload.azp !== clientId)
  ) {
    throw new Error("Invalid OpenAI identity");
  }

  return {
    subject: payload.sub,
    email: typeof payload.email === "string" ? payload.email : undefined,
  };
}

export async function accountModels(access: string, signal: AbortSignal) {
  const response = await fetch(`${resource}/models`, {
    headers: {
      authorization: `Bearer ${access}`,
    },
    redirect: "error",
    signal,
  });
  if (!response.ok) throw new Error("OpenAI catalog unavailable");
  const { models } = await response.json();
  if (!Array.isArray(models)) throw new Error("Invalid OpenAI catalog");

  const supported = new Set(
    openaiProvider()
      .getModels()
      .map((model) => model.id),
  );
  const choices: Subscription["models"] = [];
  for (const item of models) {
    if (item?.visibility !== "list" || !supported.delete(item.slug)) continue;
    choices.push({
      id: item.slug,
      name: typeof item.display_name === "string" ? item.display_name : item.slug,
    });
  }
  return choices;
}

export async function revoke(session: Pick<Subscription, "clientId" | "refresh">) {
  const body = new URLSearchParams({
    token: session.refresh,
    token_type_hint: "refresh_token",
    client_id: session.clientId,
  });
  for (const delay of [
    0,
    500,
  ]) {
    if (delay) await Bun.sleep(delay);
    const response = await fetch(`${oauth}/revoke`, {
      method: "POST",
      body,
      redirect: "error",
      signal: AbortSignal.timeout(4000),
    }).catch(() => undefined);
    if (response && response.status < 500) return response.status === 200;
  }
  return false;
}
