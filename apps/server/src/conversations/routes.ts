import { once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError, readJson, sendEmpty, sendJson } from "../http/index.ts";
import { installationID } from "../notifications/index.ts";
import type { Conversations } from "./service.ts";
import type { ConversationSnapshot, NerdMode } from "./snapshot.ts";

const conversationPath = /^\/v1\/conversations\/([^/]+)(?:\/(messages|stop|events))?$/;
const maximumMessageCharacters = 32_000;
const heartbeatMilliseconds = 15_000;

function nerdMode(params: URLSearchParams): NerdMode {
  if (params.get("nerd") !== "1") {
    return false;
  }

  return params.get("tools") === "paired" ? "paired" : "separate";
}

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

  await handleMember(
    conversations,
    decodeId(match[1]),
    match[2],
    nerdMode(url.searchParams),
    request,
    response,
  );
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

  if (request.method === "POST") {
    const key = idempotencyKey(request);
    const body = await readJson(request);
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length) {
      throw new HttpError(400, "invalid_conversation", "Expected an empty object");
    }

    const chat = await conversations.create(key);
    if (!chat) {
      throw new HttpError(404, "not_found", "Conversation was not found");
    }

    sendJson(response, 201, chat);
    return;
  }

  throw new HttpError(405, "method_not_allowed", "Method is not allowed");
}

async function handleMember(
  conversations: Conversations,
  id: string,
  action: string | undefined,
  nerd: NerdMode,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  if (action === undefined) {
    await handleDetails(conversations, id, nerd, request, response);
    return;
  }

  if (action === "messages" && request.method === "POST") {
    const requestId = idempotencyKey(request);
    const input = userInput(await readJson(request));
    const installation = request.headers["x-clef-installation"];
    const target =
      installation === undefined
        ? input
        : {
            ...input,
            installation: installationID(installation),
          };
    const submissionId = await conversations.send(id, target, requestId);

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
    await streamConversation(conversations, id, nerd, request, response);
    return;
  }

  throw new HttpError(405, "method_not_allowed", "Method is not allowed");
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

function chatTitle(value: unknown): string {
  if (value && typeof value === "object" && "title" in value && typeof value.title === "string") {
    const title = value.title.trim();
    if (title.length > 0 && title.length <= 80 && !/[\r\n]/.test(title)) {
      return title;
    }
  }

  throw new HttpError(400, "invalid_title", "Use 1 to 80 characters on one line");
}

function userInput(value: unknown) {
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

  const utcOffsetMinutes = "utcOffsetMinutes" in value ? value.utcOffsetMinutes : 0;
  if (
    typeof utcOffsetMinutes !== "number" ||
    !Number.isInteger(utcOffsetMinutes) ||
    Math.abs(utcOffsetMinutes) > 840
  ) {
    throw new HttpError(400, "invalid_offset", "Use a UTC offset in minutes from -840 to 840");
  }

  return {
    text: value.text,
    utcOffsetMinutes,
  };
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
    await Promise.race([
      once(response, "drain"),
      once(response, "close"),
    ]);
  }
}
