import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, defineDoc, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { type RunningServer, startServer } from "../../../apps/server/src/index.ts";

const path = "/v1/conversations";
const token = randomUUID();
const http = globalThis.fetch;
const greeting = {
  id: expect.any(String),
  role: "assistant",
  state: "complete",
  text: "Hi! How can I help?",
};
let directory: string;
let server: RunningServer;

async function start() {
  server = await startServer({
    dataDirectory: directory,
    host: "127.0.0.1",
    modelId: "ollama/example",
    port: 0,
    token,
  });
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "clef-chats-"));
});

afterEach(async () => {
  await server?.close();
  globalThis.fetch = http;
  await rm(directory, {
    recursive: true,
    force: true,
  });
});

function request(route = "", method = "GET", body?: unknown, key: string = randomUUID()) {
  return http(new URL(`${path}${route}`, server.url), {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "idempotency-key": key,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(3000),
  });
}

async function list() {
  const response = await request();
  expect(response.status).toBe(200);
  return (await response.json()).conversations;
}

async function create(key: string = randomUUID()) {
  const response = await request("", "POST", {}, key);
  expect(response.status).toBe(201);
  return response.json();
}

async function snapshot(id: string, query = "") {
  const response = await request(`/${id}${query}`);
  expect(response.status).toBe(200);
  return response.json();
}

async function stream(id: string, query = "") {
  const response = await request(`/${id}/events${query}`);
  expect(response.status).toBe(200);
  if (!response.body) {
    throw new Error("Missing event stream");
  }

  const reader = response.body.getReader();
  const event = new TextDecoder().decode((await reader.read()).value);
  expect(event).toBe(`event: snapshot\ndata: ${JSON.stringify(await snapshot(id, query))}\n\n`);
  return reader;
}

async function expectMissing(id: string) {
  const route = `/${id}`;
  for (const response of await Promise.all([
    request(route),
    request(route, "DELETE"),
    request(route, "PATCH", {
      title: "Unavailable",
    }),
    request(`${route}/messages`, "POST", {
      text: "Unavailable",
    }),
    request(`${route}/stop`, "POST"),
    request(`${route}/events`),
  ])) {
    expect(response.status).toBe(404);
    expect((await response.json()).error).toBe("not_found");
  }
}

test("deletion requires authentication, closes only the removed streams and rejects retries after restart", async () => {
  await start();
  const [root] = await list();
  const key = randomUUID();
  const created = await create(key);
  expect(await create(key)).toEqual(created);
  const route = `/${created.id}`;
  const unauthorized = await http(new URL(path + route, server.url), {
    method: "DELETE",
  });
  expect(unauthorized.status).toBe(401);
  await expectMissing("unknown");
  expect(await list()).toEqual([
    root,
    created,
  ]);

  const original = await stream(root.id);
  const regular = await stream(created.id);
  const nerd = await stream(created.id, "?nerd=1&tools=paired");
  const response = await request(route, "DELETE");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    conversations: [
      root,
    ],
  });
  expect((await regular.read()).done).toBe(true);
  expect((await nerd.read()).done).toBe(true);
  expect(
    (
      await request(`/${root.id}`, "PATCH", {
        title: "Kept",
      })
    ).status,
  ).toBe(200);
  expect(new TextDecoder().decode((await original.read()).value)).toContain("Kept");
  await original.cancel();
  await expectMissing(created.id);

  await server.close();
  await start();
  await expectMissing(created.id);
  expect((await request("", "POST", {}, key)).status).toBe(404);
  expect(await list()).toEqual([
    {
      ...root,
      title: "Kept",
    },
  ]);
  expect((await create()).id).not.toBe(created.id);
});

test("concurrent last-chat deletes replace root once and never restore an earlier chat", async () => {
  await start();
  const [root] = await list();
  const remove = (id: string) => request(`/${id}`, "DELETE");
  const results = await Promise.all([
    remove(root.id),
    remove(root.id),
  ]);
  expect(results.map((response) => response.status).sort()).toEqual([
    200,
    404,
  ]);
  const chats = await list();
  expect(chats).toHaveLength(1);
  expect(await results.find((response) => response.ok)?.json()).toEqual({
    conversations: chats,
  });
  const [replacement] = chats;
  expect(replacement.id).not.toBe(root.id);
  expect((await snapshot(replacement.id)).messages).toEqual([
    greeting,
  ]);

  const extra = await create();
  const deleted = await Promise.all([
    remove(extra.id),
    remove(replacement.id),
  ]);
  for (const response of deleted) {
    expect(response.status).toBe(200);
    expect((await response.json()).conversations).toHaveLength(1);
  }

  const remaining = await list();
  await server.close();
  await start();
  expect(await list()).toEqual(remaining);
  expect(remaining).toHaveLength(1);
  for (const chat of [
    root,
    replacement,
    extra,
  ]) {
    expect(remaining[0].id).not.toBe(chat.id);
    await expectMissing(chat.id);
  }
});

function holdReplies() {
  const calls: string[] = [];
  const release = Promise.withResolvers<void>();
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(await new Request(input, init).text());
    await release.promise;
    const event = JSON.stringify({
      id: "example",
      object: "chat.completion.chunk",
      created: 100,
      model: "example",
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            content: "Answer",
          },
          finish_reason: "stop",
        },
      ],
    });
    return new Response(`data: ${event}\n\ndata: [DONE]\n\n`, {
      headers: {
        "content-type": "text/event-stream",
      },
    });
  }, http);
  return {
    calls,
    release: release.resolve,
  };
}

async function completed(id: string, count: number) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const chat = await snapshot(id);
    if (chat.status === "idle" && chat.messages.length === count) {
      return chat;
    }
    await Bun.sleep(10);
  }

  throw new Error("No completed reply");
}

test("greetings are stable display-only bubbles and pending replies prevent deletion", async () => {
  const model = holdReplies();
  await start();
  const [root] = await list();
  const created = await create();
  for (const chat of [
    root,
    created,
  ]) {
    expect(chat).toEqual({
      id: chat.id,
      title: "New Chat",
      activity: Number(chat.id),
      lastMessage: "",
      status: "idle",
    });
    const initial = await snapshot(chat.id);
    expect(initial).toEqual({
      id: chat.id,
      title: chat.title,
      status: "idle",
      messages: [
        greeting,
      ],
    });
    expect(await snapshot(chat.id, "?nerd=1&tools=paired")).toEqual(initial);
  }
  expect(model.calls).toHaveLength(0);

  const first = (await snapshot(created.id)).messages[0];
  const route = `/${created.id}`;
  const key = randomUUID();
  const send = (text: string, requestId: string) =>
    request(
      `${route}/messages`,
      "POST",
      {
        text,
      },
      requestId,
    );
  try {
    expect(
      (
        await request(route, "PATCH", {
          title: "Manual title",
        })
      ).status,
    ).toBe(200);
    const sent = await send("First", key);
    expect(sent.status).toBe(202);
    expect(await (await send("First", key)).json()).toEqual(await sent.json());
    expect((await request(route, "DELETE")).status).toBe(409);
    expect((await send("Second", randomUUID())).status).toBe(202);
    expect((await request(route, "DELETE")).status).toBe(409);
    expect((await snapshot(created.id)).status).toBe("responding");
  } finally {
    model.release();
  }

  const chat = await completed(created.id, 5);
  expect(chat.title).toBe("Manual title");
  expect(chat.messages[0]).toEqual(first);
  expect(chat.messages.map((row: { text: string }) => row.text)).toEqual([
    greeting.text,
    "First",
    "Answer",
    "Second",
    "Answer",
  ]);
  expect(model.calls).toHaveLength(2);
  expect(model.calls.join("")).not.toContain(greeting.text);
  expect((await list())[1].lastMessage).toBe("Answer");

  await server.close();
  await start();
  expect(await snapshot(created.id)).toEqual(chat);
  expect((await request(route, "DELETE")).status).toBe(200);
  expect((await send("First", key)).status).toBe(404);
  expect(model.calls).toHaveLength(2);
});

test("a send racing deletion either owns the chat or is rejected", async () => {
  const model = holdReplies();
  await start();
  try {
    const [root] = await list();
    const [sent, removed] = await Promise.all([
      request(`/${root.id}/messages`, "POST", {
        text: "Question",
      }),
      request(`/${root.id}`, "DELETE"),
    ]);
    if (removed.ok) {
      expect(sent.status).toBe(404);
      expect(model.calls).toHaveLength(0);
    } else {
      expect(sent.status).toBe(202);
      expect(removed.status).toBe(409);
    }
  } finally {
    model.release();
  }
});

async function legacyRoot(history: boolean, catalog: boolean) {
  const storage = await openNodeSqliteStorage(join(directory, "conversations.sqlite"));
  const harness = await Harness.open(
    storage,
    {
      models: createModels(),
      registry: createRegistry(),
    },
    context,
  );
  try {
    const root = await harness.root(context);
    if (history) {
      await root.reset("Earlier question", context);
    }
    if (catalog) {
      const previous = defineDoc({
        kind: "clef.chats",
        version: 1,
        scope: "session",
        initial: () => ({
          chats: [
            {
              id: root.id,
              key: "",
              title: "Saved title",
            },
          ],
        }),
      });
      await harness.commit(async (tx) => {
        await tx.doc(previous);
      }, context);
    }
  } finally {
    await harness.close(context);
  }
}

test("upgrading an empty root keeps its saved title and adds one greeting", async () => {
  await legacyRoot(false, true);
  await start();
  const [root] = await list();
  expect(root.title).toBe("Saved title");
  expect((await snapshot(root.id)).messages).toEqual([
    greeting,
  ]);
});

for (const catalog of [
  false,
  true,
]) {
  test(`existing history with catalog=${catalog} stays unchanged`, async () => {
    await legacyRoot(true, catalog);
    await start();
    const [root] = await list();
    expect(root.title).toBe(catalog ? "Saved title" : "Earlier question");
    const chat = await snapshot(root.id);
    expect(chat.messages).toEqual([
      {
        id: expect.any(String),
        role: "user",
        state: "complete",
        text: "Earlier question",
      },
    ]);
    await server.close();
    await start();
    expect(await snapshot(root.id)).toEqual(chat);
  });
}
