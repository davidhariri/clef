import { setTimeout as sleep } from "node:timers/promises";
import type { AuthorizationServerMetadata, OAuthTokens } from "@earendil-works/pi-mcp/oauth";
import { connectionUrl } from "./input.ts";

export type DeviceApproval = {
  url: string;
  tokens: Promise<OAuthTokens>;
};

type Client = {
  id: string;
  scope: string | undefined;
  resource: string | undefined;
};

const grant = "urn:ietf:params:oauth:grant-type:device_code";
const requestTimeout = 10_000;
const defaultInterval = 5;
const maximumLifetime = 15 * 60;

function deviceEndpoint(metadata: AuthorizationServerMetadata) {
  return connectionUrl(metadata.device_authorization_endpoint);
}

export function supportsDeviceApproval(metadata: AuthorizationServerMetadata) {
  return Boolean(deviceEndpoint(metadata) && metadata.grant_types_supported?.includes(grant));
}

async function post(url: string, fields: Record<string, string | undefined>, signal: AbortSignal) {
  const body = new URLSearchParams();
  for (const [name, value] of Object.entries(fields)) if (value) body.set(name, value);

  const response = await fetch(url, {
    method: "POST",
    headers: {
      accept: "application/json",
    },
    body,
    redirect: "error",
    signal: AbortSignal.any([
      signal,
      AbortSignal.timeout(requestTimeout),
    ]),
  });
  return (await response.json()) as Record<string, unknown>;
}

function seconds(value: unknown, otherwise: number) {
  return typeof value === "number" && value > 0 ? value : otherwise;
}

function tokensIn(answer: Record<string, unknown>): OAuthTokens | undefined {
  const { access_token, token_type, expires_in, refresh_token, scope } = answer;
  if (typeof access_token !== "string" || !access_token || typeof token_type !== "string") return;
  return {
    access_token,
    token_type,
    ...(typeof expires_in === "number" && {
      expires_in,
    }),
    ...(typeof refresh_token === "string" && {
      refresh_token,
    }),
    ...(typeof scope === "string" && {
      scope,
    }),
  };
}

export async function startDeviceApproval(
  metadata: AuthorizationServerMetadata,
  { id, scope, resource }: Client,
  signal: AbortSignal,
): Promise<DeviceApproval | undefined> {
  const endpoint = deviceEndpoint(metadata);
  const tokenEndpoint = connectionUrl(metadata.token_endpoint);
  if (!endpoint || !tokenEndpoint) return;

  const started = await post(
    endpoint,
    {
      client_id: id,
      scope,
      resource,
    },
    signal,
  );
  const url = connectionUrl(started.verification_uri_complete);
  const code = started.device_code;
  if (!url || typeof code !== "string") return;

  const lifetime = Math.min(seconds(started.expires_in, maximumLifetime), maximumLifetime);
  const expires = Date.now() + lifetime * 1000;

  async function approved(endpoint: string, deviceCode: string) {
    let interval = seconds(started.interval, defaultInterval);
    while (Date.now() < expires) {
      await sleep(interval * 1000, undefined, {
        signal,
      });
      const answer = await post(
        endpoint,
        {
          grant_type: grant,
          device_code: deviceCode,
          client_id: id,
          resource,
        },
        signal,
      ).catch((): Record<string, unknown> => ({}));
      signal.throwIfAborted();

      const tokens = tokensIn(answer);
      if (tokens) return tokens;
      if (answer.error === "slow_down") interval += 5;
      else if (answer.error && answer.error !== "authorization_pending")
        throw new Error("The service did not approve the sign-in");
    }
    throw new Error("The sign-in expired");
  }

  return {
    url,
    tokens: approved(tokenEndpoint, code),
  };
}
