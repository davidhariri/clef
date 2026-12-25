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

function greet(id: string, utcOffsetMinutes = 345) {
  return request(`/${id}/greeting`, "POST", {
    utcOffsetMinutes,
  });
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
    greet(id),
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
  expect(await snapshot(replacement.id)).toMatchObject({
    messages: [],
    canGreet: true,
  });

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

function holdReplies(partial = false) {
  const calls: string[] = [];
  const release = Promise.withResolvers<void>();
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    calls.push(await request.text());
    request.signal.throwIfAborted();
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
    const stream = new ReadableStream({
      async start(controller) {
        if (partial && calls.length === 1) {
          const chunk = {
            choices: [
              {
                index: 0,
                delta: {
                  content: "Unfinished",
                },
                finish_reason: null,
              },
            ],
          };
          controller.enqueue(Buffer.from(`data: ${JSON.stringify(chunk)}\n\n`));
        }
        request.signal.addEventListener("abort", () => controller.error(request.signal.reason), {
          once: true,
        });
        await release.promise;
        if (request.signal.aborted) return;
        controller.enqueue(Buffer.from(`data: ${event}\n\ndata: [DONE]\n\n`));
        controller.close();
      },
    });
    return new Response(stream, {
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

test("new chats wait for input and pending replies prevent deletion", async () => {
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
      messages: [],
      canGreet: true,
    });
    expect(await snapshot(chat.id, "?nerd=1&tools=paired")).toEqual(initial);
  }
  expect(model.calls).toHaveLength(0);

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
    expect((await greet(created.id)).status).toBe(204);
    expect((await send("Second", randomUUID())).status).toBe(202);
    expect((await request(route, "DELETE")).status).toBe(409);
    expect((await snapshot(created.id)).status).toBe("responding");
  } finally {
    model.release();
  }

  const chat = await completed(created.id, 4);
  expect(chat.title).toBe("Manual title");
  expect(chat.messages.map((row: { text: string }) => row.text)).toEqual([
    "First",
    "Answer",
    "Second",
    "Answer",
  ]);
  expect(model.calls).toHaveLength(2);
  expect(model.calls.join("")).not.toContain("<%GREET_ME%>");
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

test("an empty root without a previous greeting keeps its saved title", async () => {
  const model = holdReplies();
  model.release();
  await legacyRoot(false, true);
  await start();
  const [root] = await list();
  expect(root.title).toBe("Saved title");
  expect((await snapshot(root.id)).canGreet).toBe(true);
  expect((await greet(root.id)).status).toBe(204);
  expect((await completed(root.id, 1)).title).toBe(root.title);
  await request(`/${root.id}/messages`, "POST", {
    text: "First",
  });
  expect((await completed(root.id, 3)).title).toBe(root.title);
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
    expect((await greet(root.id)).status).toBe(204);
    const chat = await snapshot(root.id);
    expect(chat.canGreet).toBeUndefined();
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

test("greeting requires authentication and only accepts a device UTC offset", async () => {
  const model = holdReplies();
  model.release();
  await start();
  const [root] = await list();
  const route = `/${root.id}/greeting`;
  expect(
    (
      await http(new URL(path + route, server.url), {
        method: "POST",
      })
    ).status,
  ).toBe(401);
  expect((await request(route)).status).toBe(405);
  const invalid = [
    "0",
    1.5,
    841,
    -841,
  ].map((utcOffsetMinutes) => ({
    utcOffsetMinutes,
  }));
  for (const body of [
    null,
    {},
    {
      utcOffsetMinutes: 0,
      text: "Injected",
    },
    ...invalid,
  ]) {
    expect((await request(route, "POST", body)).status).toBe(400);
  }
  expect(model.calls).toHaveLength(0);
  expect((await snapshot(root.id)).canGreet).toBe(true);
});

test("only the greeting control input is hidden, even during generation, retries and restarts", async () => {
  const model = holdReplies();
  await start();
  const [root] = await list();
  const { id } = root;
  try {
    const responses = await Promise.all([
      greet(id),
      greet(id),
      greet(id),
    ]);
    for (const response of responses) expect(response.status).toBe(204);
    expect((await request(`/${id}`, "DELETE")).status).toBe(409);
    const running = {
      id,
      title: "New Chat",
      status: "responding",
      messages: [],
    };
    expect(await snapshot(id)).toEqual(running);
    expect(await snapshot(id, "?nerd=1&tools=paired")).toEqual(running);
    expect((await list())[0]).toMatchObject({
      title: "New Chat",
      lastMessage: "",
      status: "responding",
    });
  } finally {
    model.release();
  }

  const chat = await completed(id, 1);
  expect(chat.messages[0]).toMatchObject({
    role: "assistant",
    text: "Answer",
    state: "complete",
  });
  expect(chat.title).toBe("New Chat");
  expect((await list())[0].lastMessage).toBe("Answer");
  await server.close();
  await start();
  expect((await greet(id, -840)).status).toBe(204);
  expect(await snapshot(id)).toEqual(chat);
  expect(model.calls).toHaveLength(1);
  const [system, control] = JSON.parse(model.calls[0]).messages;
  expect(system.role).toBe("system");
  expect(system.content).toContain("<%GREET_ME%>");
  expect(system.content).toContain("Do not use tools");
  expect(control).toEqual({
    role: "user",
    content: [
      {
        type: "text",
        text: expect.stringMatching(
          /^\[Sent: \w+, \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC\+05:45\]\n\n$/,
        ),
      },
      {
        type: "text",
        text: "<%GREET_ME%>",
      },
    ],
  });

  await request(`/${id}/messages`, "POST", {
    text: "<%GREET_ME%>",
    utcOffsetMinutes: -210,
  });
  const next = await completed(id, 3);
  expect(next.title).toBe("<%GREET_ME%>");
  expect(next.messages[1]).toMatchObject({
    role: "user",
    text: "<%GREET_ME%>",
  });
  expect((await snapshot(id, "?nerd=1")).messages).toEqual(next.messages);
  const history = JSON.parse(model.calls[1]).messages;
  expect(history[0].content).not.toContain("<%GREET_ME%>");
  expect(history[1]).toEqual(control);
  expect(history[2]).toMatchObject({
    role: "assistant",
    content: "Answer",
  });
  expect(history[3].content[0].text).toContain("UTC-03:30");
  expect(history[3].content[1].text).toBe("<%GREET_ME%>");
  expect(model.calls).toHaveLength(2);
});

test("a real message wins over an unfinished greeting and never gets stuck behind it", async () => {
  const model = holdReplies(true);
  await start();
  const { id } = await create();
  try {
    expect((await greet(id)).status).toBe(204);
    for (let attempt = 0; attempt < 100; attempt++) {
      if ((await snapshot(id)).messages[0]?.text === "Unfinished") break;
      await Bun.sleep(10);
    }
    expect((await snapshot(id)).messages[0]?.state).toBe("streaming");
    const [sent, retry] = await Promise.all([
      request(`/${id}/messages`, "POST", {
        text: "Question",
      }),
      greet(id),
    ]);
    expect(sent.status).toBe(202);
    expect(retry.status).toBe(204);
    expect((await snapshot(id)).messages).toMatchObject([
      {
        role: "user",
        text: "Question",
      },
    ]);
  } finally {
    model.release();
  }
  const chat = await completed(id, 2);
  expect(chat.title).toBe("Question");
  expect(chat.messages[1].text).toBe("Answer");
});

test("an interrupted greeting is not eligible again even when the visible chat is empty", async () => {
  const model = holdReplies();
  await start();
  const [root] = await list();
  try {
    expect((await greet(root.id)).status).toBe(204);
    expect((await request(`/${root.id}/stop`, "POST")).status).toBe(204);
  } finally {
    model.release();
  }

  const count = model.calls.length;
  await server.close();
  await start();
  expect((await greet(root.id)).status).toBe(204);
  const chat = await snapshot(root.id);
  expect(chat.messages).toEqual([]);
  expect(chat.status).toBe("idle");
  expect(chat.canGreet).toBeUndefined();
  expect(model.calls).toHaveLength(count);
});
