import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError, readJson, sendJson } from "../http/index.ts";
import { installationID } from "../notifications/index.ts";
import { routineIdPattern, routineInput, routineTimeZone } from "./routine-input.ts";
import type { Conversations } from "./service.ts";

function toggle(id: string, body: unknown, installation: string | string[] | undefined) {
  if (
    !body ||
    typeof body !== "object" ||
    Object.keys(body).some(
      (name) =>
        name !== "enabled" && name !== "confirmScript" && name !== "script" && name !== "timeZone",
    ) ||
    !("enabled" in body) ||
    typeof body.enabled !== "boolean" ||
    ("confirmScript" in body && body.confirmScript !== true) ||
    ("script" in body && typeof body.script !== "string")
  ) {
    throw new HttpError(400, "invalid_routine", "Set enabled to true or false");
  }
  return {
    id,
    enabled: body.enabled,
    ...("timeZone" in body && {
      timeZone: routineTimeZone(body.timeZone),
    }),
    ...(installation !== undefined && {
      installation: installationID(installation),
    }),
    ...("script" in body &&
      typeof body.script === "string" && {
        script: body.script,
      }),
    confirmScript: "confirmScript" in body,
  };
}

async function change(request: IncomingMessage, id?: string) {
  if (!id && request.method === "GET") return;
  if (!id && request.method === "POST") {
    const key = request.headers["idempotency-key"];
    if (typeof key !== "string" || !routineIdPattern.test(key)) {
      throw new HttpError(400, "invalid_idempotency_key", "Use a UUID for Idempotency-Key");
    }
    return {
      id: key.toLowerCase(),
      ...routineInput(await readJson(request), "http"),
    };
  }
  if (id && routineIdPattern.test(id)) {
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

function test(request: IncomingMessage, id: string | undefined, action: string) {
  if (!id || !routineIdPattern.test(id) || action !== "test" || request.method !== "POST")
    throw new HttpError(405, "method_not_allowed", "Method is not allowed");
  return {
    id: id.toLowerCase(),
    test: true as const,
  };
}

export async function handleRoutineRequest(
  routines: Conversations["routines"],
  agent: string,
  id: string | undefined,
  action: string | undefined,
  request: IncomingMessage,
  response: ServerResponse,
) {
  response.setHeader("cache-control", "no-store");
  sendJson(response, 200, {
    routines: await routines.list(
      agent,
      action ? test(request, id, action) : await change(request, id),
    ),
  });
}
