import { once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError, readJson, sendEmpty, sendJson } from "../http/index.ts";
import { installationID } from "../notifications/index.ts";
import { fileContent } from "./attachments.ts";
import { type AgentShape, agentShapes, type SettingsChange } from "./catalog.ts";
import { mentionInput } from "./mentions.ts";
import { messageId } from "./message-target.ts";
import type { ModelChoice } from "./model.ts";
import { imageModel } from "./openai-images.ts";
import { isReaction } from "./reactions.ts";
import { routineTimeZone } from "./routine-input.ts";
import { handleRoutineRequest } from "./routine-routes.ts";
import type { Conversations } from "./service.ts";
import type { ConversationSnapshot, NerdMode } from "./snapshot.ts";

const conversationPath =
  /^\/v1\/conversations\/([1-9]\d*)(?:\/(messages|read|greeting|stop|events|settings|images))?$/;
const attachmentPath =
  /^\/v1\/conversations\/([1-9]\d*)\/messages\/([1-9]\d*)\/attachments\/([0-3])$/;
const picturePath =
  /^\/v1\/conversations\/([1-9]\d*)\/messages\/([1-9]\d*)\/picture(?:s\/([0-4]))?$/;
const iconPath =
  /^\/v1\/conversations\/([1-9]\d*)\/messages\/([1-9]\d*)\/icons\/([a-z0-9.-]{1,253})$/;
const maximumUploadBytes = 6 * 1024 * 1024;
const reactionPath = /^\/v1\/conversations\/([1-9]\d*)\/messages\/([^/]+)\/reaction$/;
const maximumMessageCharacters = 32_000;
const heartbeatMilliseconds = 15_000;

function nerdMode(params: URLSearchParams): NerdMode {
  if (params.get("nerd") !== "1") {
    return false;
  }

  return params.get("tools") === "paired" ? "paired" : "separate";
}

async function handleReaction(
  conversations: Conversations,
  path: string,
  request: IncomingMessage,
  response: ServerResponse,
) {
  const target = reactionPath.exec(path);
  if (!target?.[1]) return false;

  response.setHeader("cache-control", "no-store");
  if (request.method !== "PUT") {
    throw new HttpError(405, "method_not_allowed", "Method is not allowed");
  }

  const installation = installationHeader(request);
  await conversations.react(
    target[1],
    messageId(target[2]),
    reaction(await readJson(request)),
    installation === undefined ? undefined : installationID(installation),
  );
  sendEmpty(response, 204);
  return true;
}

function installationHeader({ headers }: IncomingMessage) {
  return headers["x-homeward-installation"] ?? headers["x-clef-installation"];
}

export async function handleConversationRequest(
  conversations: Conversations,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<boolean> {
  const [path = "", query] = (request.url ?? "").split("?", 2);

  if (path === "/v1/conversations") {
    await handleCollection(conversations, request, response);
    return true;
  }

  if (path === "/v1/conversations/pinned") {
    await handlePinned(conversations, request, response);
    return true;
  }

  const routine = /^\/v1\/conversations\/([1-9]\d*)\/routines(?:\/([^/]+)(?:\/([^/]+))?)?$/.exec(
    path,
  );
  if (routine?.[1]) {
    await handleRoutineRequest(
      conversations.routines,
      routine[1],
      routine[2],
      routine[3],
      request,
      response,
    );
    return true;
  }

  const file = attachmentPath.exec(path);
  if (file?.[1] && file[2] && file[3]) {
    const [, id, entry, index] = file;
    await sendFile(
      () => conversations.attachment(id, Number(entry), Number(index)),
      request,
      response,
    );
    return true;
  }

  const picture = picturePath.exec(path);
  if (picture?.[1] && picture[2]) {
    const [, id, entry, link] = picture;
    await sendFile(
      () => conversations.picture(id, Number(entry), link === undefined ? undefined : Number(link)),
      request,
      response,
    );
    return true;
  }

  const icon = iconPath.exec(path);
  if (icon?.[1] && icon[2] && icon[3]) {
    const [, id, entry, host] = icon;
    await sendFile(() => conversations.icon(id, Number(entry), host), request, response);
    return true;
  }

  if (await handleReaction(conversations, path, request, response)) return true;

  const match = conversationPath.exec(path);

  if (!match?.[1]) {
    return false;
  }

  await handleMember(
    conversations,
    match[1],
    match[2],
    nerdMode(new URLSearchParams(query)),
    request,
    response,
  );
  return true;
}

async function sendFile(
  find: () => ReturnType<Conversations["attachment"]>,
  request: IncomingMessage,
  response: ServerResponse,
) {
  if (request.method !== "GET")
    throw new HttpError(405, "method_not_allowed", "Method is not allowed");

  const result = await find();
  if (!result) throw new HttpError(404, "not_found", "Attachment was not found");

  response.writeHead(200, {
    "cache-control": "private, no-store",
    "content-type": result.type,
    "content-length": result.bytes.length,
    "content-disposition": "attachment",
    "x-content-type-options": "nosniff",
  });
  response.end(result.bytes);
}

async function handleCollection(
  conversations: Conversations,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  if (request.method === "GET") {
    sendJson(response, 200, {
      conversations: await conversations.list(),
    });
    return;
  }

  if (request.method === "POST") {
    const key = idempotencyKey(request);
    const body = await readJson(request);
    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).length !== 1
    ) {
      throw new HttpError(400, "invalid_conversation", "Expected an object with a title");
    }

    const chat = await conversations.create(key, chatTitle(body));
    if (!chat) {
      throw new HttpError(404, "not_found", "Conversation was not found");
    }

    sendJson(response, 201, chat);
    return;
  }

  throw new HttpError(405, "method_not_allowed", "Method is not allowed");
}

async function handlePinned(
  conversations: Conversations,
  request: IncomingMessage,
  response: ServerResponse,
) {
  if (request.method !== "PUT") {
    throw new HttpError(405, "method_not_allowed", "Method is not allowed");
  }

  await conversations.pin(pinnedIds(await readJson(request)));
  sendEmpty(response, 204);
}

function pinnedIds(body: unknown): string[] {
  if (
    body &&
    typeof body === "object" &&
    Object.keys(body).length === 1 &&
    "ids" in body &&
    Array.isArray(body.ids) &&
    body.ids.every((id) => typeof id === "string" && /^[1-9]\d*$/.test(id)) &&
    new Set(body.ids).size === body.ids.length
  ) {
    return body.ids;
  }

  throw new HttpError(400, "invalid_pins", "Set ids to the pinned conversation IDs in order");
}

async function handleMember(
  conversations: Conversations,
  id: string,
  action: string | undefined,
  nerd: NerdMode,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  switch (action) {
    case undefined:
      return handleDetails(conversations, id, nerd, request, response);
    case "read":
      return handleRead(conversations, id, request, response);
    case "settings":
      return handleSettings(conversations, id, request, response);
    case "images":
      return handleImage(conversations, id, request, response);
  }

  if (action === "messages" && request.method === "POST") {
    await handleMessage(conversations, id, request, response);
    return;
  }

  if ((action === "stop" || action === "greeting") && request.method === "POST") {
    const found =
      action === "stop"
        ? await conversations.stop(id)
        : await conversations.greet(id, greetingOffset(await readJson(request)));
    if (!found) {
      throw new HttpError(404, "not_found", "Conversation was not found");
    }

    sendEmpty(response, 204);
    return;
  }

  if (action === "events" && request.method === "GET") {
    await streamConversation(conversations, id, nerd, request, response);
    return;
  }

  throw new HttpError(405, "method_not_allowed", "Method is not allowed");
}

async function handleRead(
  conversations: Conversations,
  id: string,
  request: IncomingMessage,
  response: ServerResponse,
) {
  if (request.method !== "PUT") {
    throw new HttpError(405, "method_not_allowed", "Method is not allowed");
  }

  const body = await readJson(request);
  if (
    !body ||
    typeof body !== "object" ||
    Object.keys(body).length !== 1 ||
    !("messageId" in body)
  ) {
    throw new HttpError(400, "invalid_read", "Set messageId to the last message that was read");
  }

  if (!(await conversations.read(id, Number(messageId(body.messageId))))) {
    throw new HttpError(404, "not_found", "Conversation was not found");
  }

  sendEmpty(response, 204);
}

async function handleMessage(
  conversations: Conversations,
  id: string,
  request: IncomingMessage,
  response: ServerResponse,
) {
  const requestId = idempotencyKey(request);
  const body = await readJson(request, maximumUploadBytes);
  const input = userInput(body, installationHeader(request));
  const submissionId = await conversations.send(id, input, requestId);

  if (submissionId === undefined) {
    throw new HttpError(404, "not_found", "Conversation was not found");
  }

  sendJson(response, 202, {
    submissionId,
  });
}

function sendJPEG(response: ServerResponse, bytes: Buffer) {
  response.writeHead(200, {
    "content-type": "image/jpeg",
    "content-length": bytes.length,
    "x-content-type-options": "nosniff",
  });
  response.end(bytes);
}

async function handleImage(
  conversations: Conversations,
  id: string,
  request: IncomingMessage,
  response: ServerResponse,
) {
  if (request.method !== "POST")
    throw new HttpError(405, "method_not_allowed", "Method is not allowed");

  const controller = new AbortController();
  response.once("close", () => controller.abort());
  response.setHeader("cache-control", "private, no-store");
  const key = idempotencyKey(request).toLowerCase();
  const body = await readJson(request, 16_384);
  if (
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(key) ||
    !body ||
    typeof body !== "object" ||
    Object.keys(body).length !== 3 ||
    !("confirmCost" in body && body.confirmCost === true) ||
    !("model" in body && body.model === imageModel.id) ||
    !(
      "prompt" in body &&
      typeof body.prompt === "string" &&
      body.prompt.trim() &&
      body.prompt.length <= 2000
    )
  )
    throw new HttpError(400, "invalid_image", "Confirm the image cost and supply a prompt");

  const bytes = await conversations.generateImage(id, key, body.prompt.trim(), controller.signal);
  sendJPEG(response, bytes);
}

async function handleDetails(
  conversations: Conversations,
  id: string,
  nerd: NerdMode,
  request: IncomingMessage,
  response: ServerResponse,
) {
  if (request.method === "DELETE") {
    const result = await conversations.remove(id);
    if (result === "missing") {
      throw new HttpError(404, "not_found", "Conversation was not found");
    }

    if (result === "busy") {
      throw new HttpError(409, "conversation_busy", "Wait for the reply before deleting this chat");
    }

    sendJson(response, 200, {
      conversations: await conversations.list(),
    });
    return;
  }

  if (request.method !== "GET" && request.method !== "PATCH") {
    throw new HttpError(405, "method_not_allowed", "Method is not allowed");
  }

  const chat =
    request.method === "GET"
      ? await conversations.get(id, nerd)
      : await conversations.rename(id, chatTitle(await readJson(request)));

  if (!chat) {
    throw new HttpError(404, "not_found", "Conversation was not found");
  }

  sendJson(response, 200, chat);
}

async function handleSettings(
  conversations: Conversations,
  id: string,
  request: IncomingMessage,
  response: ServerResponse,
) {
  response.setHeader("cache-control", "no-store");
  if (request.method !== "GET" && request.method !== "PATCH") {
    throw new HttpError(405, "method_not_allowed", "Method is not allowed");
  }

  const change = request.method === "PATCH" ? settingsChange(await readJson(request)) : undefined;
  sendJson(response, 200, await conversations.settings(id, change));
}

const settingsFields = new Set([
  "tint",
  "shape",
  "provider",
  "model",
  "thinkingLevel",
]);

function isTint(value: unknown): value is number | null {
  return (
    value === null ||
    (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 0xffffff)
  );
}

function isShape(value: unknown): value is AgentShape {
  return agentShapes.some((shape) => shape === value);
}

function modelSelection(body: object): ModelChoice | null | undefined {
  if (!("provider" in body || "model" in body)) return;
  if (!("provider" in body && "model" in body)) return null;

  const { provider, model } = body;
  return typeof provider === "string" && typeof model === "string"
    ? {
        provider,
        model,
      }
    : null;
}

function settingsChange(body: unknown): SettingsChange {
  const invalid = new HttpError(
    400,
    "invalid_settings",
    "Set tint, shape, thinking level, or a provider and model pair",
  );
  if (!body || typeof body !== "object" || Array.isArray(body)) throw invalid;

  const change: SettingsChange = {};
  const keys = Object.keys(body);
  if (!keys.length || keys.some((key) => !settingsFields.has(key))) throw invalid;

  if ("tint" in body) {
    if (!isTint(body.tint)) throw invalid;
    change.tint = body.tint;
  }

  if ("shape" in body) {
    if (!isShape(body.shape)) throw invalid;
    change.shape = body.shape;
  }

  if ("thinkingLevel" in body) {
    if (typeof body.thinkingLevel !== "string") throw invalid;
    change.thinkingLevel = body.thinkingLevel;
  }

  const selection = modelSelection(body);
  if (selection === null) throw invalid;
  if (selection) change.selection = selection;

  return change;
}

function idempotencyKey(request: IncomingMessage): string {
  const value = request.headers["idempotency-key"];

  if (typeof value !== "string" || value.length === 0 || value.length > 200) {
    throw new HttpError(
      400,
      "invalid_idempotency_key",
      "Idempotency-Key must contain between 1 and 200 characters",
    );
  }

  return value;
}

function chatTitle(value: unknown): string {
  if (value && typeof value === "object" && "title" in value && typeof value.title === "string") {
    const title = value.title.trim();
    if (
      title.length > 0 &&
      title.length <= 80 &&
      !/[\r\n\u0085\u2028\u2029\uD800-\uDFFF]/u.test(title)
    ) {
      return title;
    }
  }

  throw new HttpError(400, "invalid_title", "Use 1 to 80 characters on one line");
}

function reaction(body: unknown) {
  if (
    !body ||
    typeof body !== "object" ||
    Object.keys(body).length !== 1 ||
    !("reaction" in body) ||
    (body.reaction !== null && !isReaction(body.reaction))
  ) {
    throw new HttpError(400, "invalid_reaction", "Set reaction to one emoji or null");
  }

  return body.reaction;
}

function userInput(value: unknown, installation: unknown) {
  if (
    typeof value !== "object" ||
    value === null ||
    !("text" in value) ||
    typeof value.text !== "string" ||
    value.text.length > maximumMessageCharacters
  ) {
    throw new HttpError(
      400,
      "invalid_message",
      `Message text must contain between 1 and ${maximumMessageCharacters} characters`,
    );
  }

  const mentions = mentionInput(value, value.text);
  const files = fileContent("attachments" in value ? value.attachments : undefined);
  if (!files.length && !value.text.trim()) {
    throw new HttpError(400, "invalid_message", "Write a message or attach a file");
  }

  return {
    files,
    ...mentions,
    ...(installation === undefined
      ? {}
      : {
          installation: installationID(installation),
        }),
    text: value.text,
    ...("replyTo" in value
      ? {
          replyTo: messageId(value.replyTo),
        }
      : {}),
    utcOffsetMinutes: "utcOffsetMinutes" in value ? offset(value.utcOffsetMinutes) : 0,
    ...("timeZone" in value && {
      timeZone: routineTimeZone(value.timeZone),
    }),
  };
}

function greetingOffset(body: unknown) {
  if (
    !body ||
    typeof body !== "object" ||
    !("utcOffsetMinutes" in body) ||
    Object.keys(body).length !== 1
  ) {
    throw new HttpError(400, "invalid_greeting", "Set utcOffsetMinutes");
  }

  return offset(body.utcOffsetMinutes);
}

function offset(utcOffsetMinutes: unknown) {
  if (
    typeof utcOffsetMinutes !== "number" ||
    !Number.isInteger(utcOffsetMinutes) ||
    Math.abs(utcOffsetMinutes) > 840
  ) {
    throw new HttpError(400, "invalid_offset", "Use a UTC offset in minutes from -840 to 840");
  }

  return utcOffsetMinutes;
}

async function streamConversation(
  conversations: Conversations,
  id: string,
  nerd: NerdMode,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  if (!conversations.has(id)) {
    throw new HttpError(404, "not_found", "Conversation was not found");
  }

  response.writeHead(200, {
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "content-type": "text/event-stream; charset=utf-8",
    "x-accel-buffering": "no",
  });
  response.flushHeaders();

  let release: (() => void) | undefined;
  let closed = false;
  const heartbeat = setInterval(() => {
    if (!response.writableNeedDrain && !response.writableEnded) {
      response.write(": keepalive\n\n");
    }
  }, heartbeatMilliseconds);
  const close = () => {
    if (closed) {
      return;
    }

    closed = true;
    clearInterval(heartbeat);
    release?.();
  };

  const end = () => {
    if (!closed) {
      close();
      response.end();
    }
  };

  request.once("close", close);
  response.once("close", close);
  const subscription = await conversations.subscribe(
    id,
    nerd,
    async (snapshot) => {
      if (!closed) {
        await writeSnapshot(response, snapshot);
      }
    },
    end,
  );

  if (!subscription) {
    end();
  } else if (closed) {
    subscription();
  } else {
    release = subscription;
  }
}

async function writeSnapshot(
  response: ServerResponse,
  snapshot: ConversationSnapshot,
): Promise<void> {
  const accepted = response.write(`event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`);

  if (!accepted) {
    const pending = new AbortController();
    const options = {
      signal: pending.signal,
    };
    try {
      await Promise.race([
        once(response, "drain", options),
        once(response, "close", options),
      ]);
    } finally {
      pending.abort();
    }
  }
}
