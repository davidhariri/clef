import { HttpError } from "../http/index.ts";
import type { Endpoint } from "./manager.ts";

const maximumName = 40;
const maximumUrl = 2048;
const maximumReason = 80;
const maximumHeaders = 5;
const localHosts = new Set([
  "localhost",
  "127.0.0.1",
  "[::1]",
  "host.docker.internal",
]);
const reservedHeaders = /^(?:accept|connection|content-.*|cookie|host|mcp-.*|transfer-encoding)$/i;

export type ConnectionOffer = {
  name: string;
  url: string;
  reason?: string;
  signIn?: true;
};

function line(value: unknown, limit: number) {
  if (typeof value !== "string" || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(value))
    return;
  const text = value.normalize().trim();
  return text && Array.from(text).length <= limit ? text : undefined;
}

export function connectionUrl(value: unknown) {
  if (typeof value !== "string" || value.length > maximumUrl) return;
  const url = URL.parse(value.trim());
  if (!url || url.username || url.password || url.hash) return;
  if (url.protocol !== "https:" && !(url.protocol === "http:" && localHosts.has(url.hostname)))
    return;
  return url.href;
}

export function connectionSite(url: string) {
  return new URL(url).hostname.replace(/^(?:mcp|api|www)\.(?=[^.]+\.)/, "");
}

export function connectionName(value: unknown) {
  const name = line(value, maximumName);
  if (!name) throw new HttpError(400, "invalid_connection", "Give a name of up to 40 characters");
  return name;
}

function connectionHeaders(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const entries = Object.entries(value);
  const valid = entries.every(
    ([name, template]) =>
      /^[a-z0-9-]{1,64}$/i.test(name) &&
      !reservedHeaders.test(name) &&
      typeof template === "string" &&
      template.length <= 200 &&
      /\$\{?\w+\}?/.test(template) &&
      !/[^\x20-\x7e]/.test(template),
  );
  return valid && entries.length <= maximumHeaders
    ? (Object.fromEntries(entries) as Record<string, string>)
    : undefined;
}

export function connectionEndpoint(url: unknown, headers?: unknown): Endpoint {
  const address = connectionUrl(url);
  if (!address)
    throw new HttpError(400, "invalid_connection", "Give the HTTPS address of a remote MCP server");
  if (headers === undefined)
    return {
      url: address,
    };

  const templates = connectionHeaders(headers);
  if (!templates)
    throw new HttpError(
      400,
      "invalid_connection",
      'Each header must name a secret variable, never its value, such as {"Authorization":"Bearer $GITHUB_TOKEN"}',
    );
  return {
    url: address,
    headers: templates,
  };
}

export function connectionOffer(value: unknown): ConnectionOffer | undefined {
  if (!value || typeof value !== "object") return;
  const { name, url, reason, signIn, ...others } = value as Record<string, unknown>;
  const label = line(name, maximumName);
  const address = connectionUrl(url);
  const why = reason === undefined ? undefined : line(reason, maximumReason);
  if (Object.keys(others).length || !label || !address) return;
  if (reason !== undefined && !why) return;
  if (signIn !== undefined && typeof signIn !== "boolean") return;
  return {
    name: label,
    url: address,
    ...(why && {
      reason: why,
    }),
    ...(signIn && {
      signIn,
    }),
  };
}
