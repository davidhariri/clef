import { once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError, readJson, sendEmpty, sendJson } from "../http/index.ts";
import type { Conversations } from "./service.ts";
import type { ConversationSnapshot } from "./snapshot.ts";

const conversationPath = /^\/v1\/conversations\/([^/]+)(?:\/(messages|stop|events))?$/;
const maximumMessageCharacters = 32_000;
const heartbeatMilliseconds = 15_000;

export async function handleConversationRequest(
  conversations: Conversations,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<boolean> {
  const url = new URL(request.url ?? "/", "http://localhost");

  if (url.pathname === "/v1/conversations") {
    await handleCollection(conversations, request, response);
    return true;
  }

  const match = conversationPath.exec(url.pathname);

  if (match === null) {
    return false;
  }

  await handleMember(conversations, decodeId(match[1]), match[2], request, response);
  return true;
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

  throw new HttpError(405, "method_not_allowed", "Method is not allowed");
}

async function handleMember(
  conversations: Conversations,
  id: string,
  action: string | undefined,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  if (action === undefined && request.method === "GET") {
    const snapshot = await conversations.get(id);

    if (snapshot === undefined) {
      throw new HttpError(404, "not_found", "Conversation was not found");
    }

    sendJson(response, 200, snapshot);
    return;
  }

  if (action === "messages" && request.method === "POST") {
    const requestId = idempotencyKey(request);
    const text = messageText(await readJson(request));
    const submissionId = await conversations.send(id, text, requestId);

    if (submissionId === undefined) {
      throw new HttpError(404, "not_found", "Conversation was not found");
    }

    sendJson(response, 202, {
      submissionId,
    });
    return;
  }

  if (action === "stop" && request.method === "POST") {
    if (!(await conversations.stop(id))) {
      throw new HttpError(404, "not_found", "Conversation was not found");
    }

    sendEmpty(response, 204);
    return;
  }

  if (action === "events" && request.method === "GET") {
    await streamConversation(conversations, id, request, response);
    return;
  }

  throw new HttpError(405, "method_not_allowed", "Method is not allowed");
}

function decodeId(value: string | undefined): string {
  if (value === undefined) {
    throw new HttpError(404, "not_found", "Conversation was not found");
  }

  try {
    return decodeURIComponent(value);
  } catch {
    throw new HttpError(400, "invalid_path", "Conversation ID is invalid");
  }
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

function messageText(value: unknown): string {
  if (
    typeof value !== "object" ||
    value === null ||
    !("text" in value) ||
    typeof value.text !== "string" ||
    value.text.trim().length === 0 ||
    value.text.length > maximumMessageCharacters
  ) {
    throw new HttpError(
      400,
      "invalid_message",
      `Message text must contain between 1 and ${maximumMessageCharacters} characters`,
    );
  }

  return value.text;
}

async function streamConversation(
  conversations: Conversations,
  id: string,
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

  request.once("close", close);
  response.once("close", close);
  const subscription = await conversations.subscribe(id, async (snapshot) => {
    if (!closed) {
      await writeSnapshot(response, snapshot);
    }
  });

  if (closed) {
    subscription?.();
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
    await Promise.race([
      once(response, "drain"),
      once(response, "close"),
    ]);
  }
}
