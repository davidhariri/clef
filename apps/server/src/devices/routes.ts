import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError, readJson, sendEmpty, sendJson } from "../http/index.ts";
import type { Viewer } from "../people/index.ts";
import { type Answer, type DeviceManager, failures } from "./manager.ts";
import { type Capability, capabilities, type Device, deviceKinds } from "./store.ts";

const uuid = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const path = new RegExp(
  `^/v1/devices/(${uuid})(?:/agents/([1-9]\\d*)|/(events)|/requests/(${uuid}))$`,
);
const heartbeatMilliseconds = 15_000;

function record(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new HttpError(400, "invalid_device", "Check the device");
  return value as Record<string, unknown>;
}

function methodNotAllowed() {
  return new HttpError(405, "method_not_allowed", "Method is not allowed");
}

function oneOf<Value extends string>(values: readonly Value[], value: unknown): value is Value {
  return values.some((item) => item === value);
}

function deviceInput(installation: string, value: unknown) {
  const { name, kind, capabilities: allowed } = record(value);
  const title = typeof name === "string" ? name.trim() : "";
  if (!title || title.length > 100 || /\p{Cc}/u.test(title) || !oneOf(deviceKinds, kind))
    throw new HttpError(400, "invalid_device", "Expected a device name and kind");
  if (!Array.isArray(allowed) || !allowed.every((item) => oneOf(capabilities, item)))
    throw new HttpError(400, "invalid_capability", "Expected a list of known capabilities");

  return {
    device: {
      installation,
      name: title,
      kind,
    } satisfies Device,
    allowed: [
      ...new Set(allowed as Capability[]),
    ],
  };
}

function answerInput(value: unknown): Answer {
  const { data, error } = record(value);
  if (oneOf(failures, error))
    return {
      error,
    };
  return {
    data: record(data),
  };
}

async function handleAgent(
  devices: DeviceManager,
  viewer: Viewer,
  installation: string,
  agent: string,
  request: IncomingMessage,
  response: ServerResponse,
) {
  viewer.require("manage", agent);

  if (request.method === "PUT") {
    const { device, allowed } = deviceInput(installation, await readJson(request));
    devices.allow(
      {
        person: viewer.person.id,
        device: viewer.device,
      },
      device,
      agent,
      allowed,
    );
  } else if (request.method !== "GET") {
    throw methodNotAllowed();
  }

  sendJson(response, 200, {
    capabilities: devices.belongsTo(installation, viewer.person.id)
      ? devices.allowed(installation, agent)
      : [],
  });
}

function streamRequests(
  devices: DeviceManager,
  installation: string,
  request: IncomingMessage,
  response: ServerResponse,
) {
  if (request.method !== "GET") throw methodNotAllowed();

  response.writeHead(200, {
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "content-type": "text/event-stream; charset=utf-8",
    "x-accel-buffering": "no",
  });
  response.flushHeaders();

  const heartbeat = setInterval(() => {
    if (!response.writableNeedDrain) response.write(": keepalive\n\n");
  }, heartbeatMilliseconds);
  const release = devices.listen(installation, {
    send(asked) {
      response.write(`event: request\ndata: ${JSON.stringify(asked)}\n\n`);
    },
    end() {
      clearInterval(heartbeat);
      response.end();
    },
  });
  response.once("close", () => {
    clearInterval(heartbeat);
    release();
  });
}

export async function handleDeviceRequest(
  devices: DeviceManager,
  viewer: Viewer,
  request: IncomingMessage,
  response: ServerResponse,
) {
  const route = path.exec(request.url ?? "");
  const installation = route?.[1];
  if (!route || !installation) return false;

  const [, , agent, events, asked] = route;
  if (!agent && !devices.belongsTo(installation, viewer.person.id))
    throw new HttpError(404, "not_found", "Device was not found");

  if (events) {
    streamRequests(devices, installation, request, response);
    return true;
  }

  response.setHeader("cache-control", "no-store");
  if (agent) {
    await handleAgent(devices, viewer, installation, agent, request, response);
    return true;
  }

  if (request.method !== "POST") throw methodNotAllowed();
  if (!asked || !devices.answer(installation, asked, answerInput(await readJson(request))))
    throw new HttpError(404, "not_found", "This request has ended");
  sendEmpty(response, 204);
  return true;
}
