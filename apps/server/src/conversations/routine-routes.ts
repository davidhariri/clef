import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError, readJson, sendJson } from "../http/index.ts";
import { installationID } from "../notifications/index.ts";
import type { RoutineDraft } from "./routine-state.ts";
import type { Conversations } from "./service.ts";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const fields = new Set([
  "prompt",
  "intervalMinutes",
  "script",
]);

function text(value: unknown) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > 4096 ||
    value.includes("\0") ||
    /[\uD800-\uDFFF]/u.test(value)
  ) {
    throw new HttpError(
      400,
      "invalid_routine",
      "Use 1 to 4096 characters for the prompt and optional script",
    );
  }
  return value;
}

function draft(key: unknown, body: unknown): RoutineDraft {
  if (typeof key !== "string" || !uuid.test(key)) {
    throw new HttpError(400, "invalid_idempotency_key", "Use a UUID for Idempotency-Key");
  }
  if (
    !body ||
    typeof body !== "object" ||
    Object.keys(body).some((name) => !fields.has(name)) ||
    !("prompt" in body) ||
    !("intervalMinutes" in body)
  ) {
    throw new HttpError(
      400,
      "invalid_routine",
      "Set a prompt, intervalMinutes and optional script",
    );
  }

  const { intervalMinutes } = body;
  if (
    typeof intervalMinutes !== "number" ||
    !Number.isInteger(intervalMinutes) ||
    intervalMinutes < 15 ||
    intervalMinutes > 10080
  ) {
    throw new HttpError(400, "invalid_interval", "Use 15 to 10080 whole minutes");
  }

  return {
    id: key.toLowerCase(),
    prompt: text(body.prompt).trim(),
    intervalMinutes,
    ...("script" in body
      ? {
          script: text(body.script),
        }
      : {}),
  };
}

function toggle(id: string, body: unknown, installation: string | string[] | undefined) {
  if (
    !body ||
    typeof body !== "object" ||
    Object.keys(body).some((name) => name !== "enabled" && name !== "confirmScript") ||
    !("enabled" in body) ||
    typeof body.enabled !== "boolean" ||
    ("confirmScript" in body && body.confirmScript !== true)
  ) {
    throw new HttpError(400, "invalid_routine", "Set enabled to true or false");
  }
  return {
    id,
    enabled: body.enabled,
    ...(installation !== undefined && {
      installation: installationID(installation),
    }),
    confirmScript: "confirmScript" in body,
  };
}

async function change(request: IncomingMessage, id?: string) {
  if (!id && request.method === "GET") return;
  if (!id && request.method === "POST")
    return draft(request.headers["idempotency-key"], await readJson(request));
  if (id && uuid.test(id)) {
    if (request.method === "PATCH")
      return toggle(
        id.toLowerCase(),
        await readJson(request),
        request.headers["x-clef-installation"],
      );
    if (request.method === "DELETE")
      return {
        id: id.toLowerCase(),
      };
  }
  throw new HttpError(405, "method_not_allowed", "Method is not allowed");
}

export async function handleRoutineRequest(
  routines: Conversations["routines"],
  agent: string,
  id: string | undefined,
  request: IncomingMessage,
  response: ServerResponse,
) {
  response.setHeader("cache-control", "no-store");
  sendJson(response, 200, {
    routines: await routines.list(agent, await change(request, id)),
  });
}
