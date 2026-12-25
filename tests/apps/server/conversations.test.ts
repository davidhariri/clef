import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  const response = await request(
    "",
    "POST",
    {
      title: "Research",
    },
    key,
  );
  expect(response.status).toBe(201);
  return response.json();
}

function message(id: string, text: string, key: string) {
  return request(
    `/${id}/messages`,
    "POST",
    {
      text,
    },
    key,
  );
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
    request(`${route}/custom-instructions`),
    request(`${route}/custom-instructions`, "PUT", {
      text: "Rejected",
    }),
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
  expect(
    (
      await request(
        "",
        "POST",
        {
          title: "Research",
        },
        key,
      )
    ).status,
  ).toBe(404);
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
  expect(
    (
      await request(`/${root.id}/custom-instructions`, "PUT", {
        text: "Original guidance",
      })
    ).status,
  ).toBe(200);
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
  expect(replacement.title).toBe("Chief");
  expect(await readFile(join(directory, "agents", root.id, "AGENTS.md"), "utf8")).toBe(
    "Original guidance",
  );
  expect(await readFile(join(directory, "agents", replacement.id, "AGENTS.md"), "utf8")).toBe("");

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
      title: chat === root ? "Chief" : "Research",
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
  const second = randomUUID().toUpperCase();
  const third = randomUUID();
  const send = (text: string, key: string) => message(created.id, text, key);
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
    expect((await send("Second", second)).status).toBe(202);
    expect((await send("Third", third)).status).toBe(202);
    expect((await request(route, "DELETE")).status).toBe(409);
    expect(await snapshot(created.id)).toMatchObject({
      status: "responding",
      messages: [
        {
          role: "user",
          requestId: key,
          text: "First",
        },
      ],
    });
  } finally {
    model.release();
  }

  const chat = await completed(created.id, 5);
  expect(chat.title).toBe("Manual title");
  expect(chat.messages.map((row: { text: string }) => row.text)).toEqual([
    "First",
    "Answer",
    "Second",
    "Third",
    "Answer",
  ]);
  expect(model.calls).toHaveLength(2);
  expect(chat.messages.map((row: { requestId?: string }) => row.requestId)).toEqual([
    key,
    undefined,
    second,
    third,
    undefined,
  ]);
  expect(model.calls.join("")).not.toContain("<%GREET_ME%>");
  expect((await list())[1].lastMessage).toBe("Answer");

  await server.close();
  await start();
  expect(await snapshot(created.id)).toEqual(chat);
  expect((await request(route, "DELETE")).status).toBe(200);
  expect((await send("First", key)).status).toBe(404);
  expect(model.calls).toHaveLength(2);
});

test("a retry after restart keeps queued input behind an unfinished answer", async () => {
  const model = holdReplies();
  await start();
  const [{ id }] = await list();
  const key = randomUUID();
  const steer = () => message(id, "Next", key);
  try {
    expect((await message(id, "First", "legacy-key")).status).toBe(202);
    const queued = await (await steer()).json();
    expect(queued).toEqual({
      submissionId: expect.any(String),
    });
    await server.close();
    await start();
    expect(await (await steer()).json()).toEqual(queued);
    const pending = await snapshot(id);
    expect(pending.messages).toHaveLength(1);
    expect(pending.messages[0]).not.toHaveProperty("requestId");
  } finally {
    model.release();
  }

  const chat = await completed(id, 4);
  expect(chat.messages).toMatchObject([
    {
      text: "First",
    },
    {
      text: "Answer",
    },
    {
      text: "Next",
      requestId: key,
    },
    {
      text: "Answer",
    },
  ]);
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
      title: "Chief",
      status: "responding",
      messages: [],
    };
    expect(await snapshot(id)).toEqual(running);
    expect(await snapshot(id, "?nerd=1&tools=paired")).toEqual(running);
    expect((await list())[0]).toMatchObject({
      title: "Chief",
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
  expect(chat.title).toBe("Chief");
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
  expect(next.title).toBe("Chief");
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
  const key = randomUUID();
  try {
    expect((await greet(id)).status).toBe(204);
    for (let attempt = 0; attempt < 100; attempt++) {
      if ((await snapshot(id)).messages[0]?.text === "Unfinished") break;
      await Bun.sleep(10);
    }
    expect((await snapshot(id)).messages[0]?.state).toBe("streaming");
    const [sent, retry] = await Promise.all([
      message(id, "Question", key),
      greet(id),
    ]);
    expect(sent.status).toBe(202);
    expect(retry.status).toBe(204);
    expect((await snapshot(id)).messages).toMatchObject([
      {
        role: "user",
        requestId: key,
        text: "Question",
      },
    ]);
  } finally {
    model.release();
  }
  const chat = await completed(id, 2);
  expect(chat.title).toBe("Research");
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

test("agent creation and rename use the same trimmed one-line UTF-16 limit", async () => {
  await start();
  const [root] = await list();
  const full = "🌐".repeat(40);
  for (const title of [
    null,
    12,
    " \t",
    "a\nb",
    "a\rb",
    "a\u2028b",
    "\ud800",
    `${full}x`,
  ]) {
    expect(
      (
        await request("", "POST", {
          title,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(`/${root.id}`, "PATCH", {
          title,
        })
      ).status,
    ).toBe(400);
  }

  for (const invalid of [
    {},
    null,
    [],
    {
      name: "Agent",
    },
    {
      title: "Agent",
      path: "other",
    },
  ]) {
    expect((await request("", "POST", invalid)).status).toBe(400);
  }
  expect(await list()).toEqual([
    root,
  ]);
  const createNamed = await request("", "POST", {
    title: ` ${full} `,
  });
  expect(createNamed.status).toBe(201);
  expect((await createNamed.json()).title).toBe(full);
  const renamed = await request(`/${root.id}`, "PATCH", {
    title: ` ${full} `,
  });
  expect((await renamed.json()).title).toBe(full);
});

test("concurrent creation retries keep one agent directory and never reset a rename or guidance", async () => {
  await start();
  const [root] = await list();
  const key = randomUUID();
  const title = "../Chief/example";
  const createNamed = () =>
    request(
      "",
      "POST",
      {
        title,
      },
      key,
    );
  const [first, second] = await Promise.all([
    createNamed(),
    createNamed(),
  ]);
  const chat = await first.json();
  expect(chat.title).toBe(title);
  expect(await second.json()).toEqual(chat);
  const agents = join(directory, "agents");
  expect((await readdir(agents)).sort()).toEqual(
    [
      root.id,
      chat.id,
    ].sort(),
  );
  const file = join(agents, chat.id, "AGENTS.md");
  expect(await readFile(file, "utf8")).toBe("");
  expect(
    (
      await request(`/${chat.id}/custom-instructions`, "PUT", {
        text: "Keep this",
      })
    ).status,
  ).toBe(200);
  const before = await lstat(file);
  const renamed = await (
    await request(`/${chat.id}`, "PATCH", {
      title: "Named agent",
    })
  ).json();
  await server.close();
  await start();
  expect(await (await createNamed()).json()).toEqual(renamed);
  expect((await lstat(file)).ino).toBe(before.ino);
  expect(await readFile(file, "utf8")).toBe("Keep this");
  expect(await list()).toEqual([
    root,
    renamed,
  ]);
});

test("unsafe folders prevent creation and last-agent deletion without consuming the creation key", async () => {
  await start();
  const [root] = await list();
  const agents = join(directory, "agents");
  const backup = join(directory, "backup");
  const outside = join(directory, "outside");
  await mkdir(outside);
  await rename(agents, backup);
  await symlink(outside, agents);
  const key = randomUUID();
  expect(
    (
      await request(
        "",
        "POST",
        {
          title: "Research",
        },
        key,
      )
    ).status,
  ).toBe(409);
  expect((await request(`/${root.id}`, "DELETE")).status).toBe(409);
  expect(await list()).toEqual([
    root,
  ]);
  expect(await readdir(outside)).toEqual([]);
  await rm(agents);
  await rename(backup, agents);
  const created = await create(key);
  expect(await list()).toEqual([
    root,
    created,
  ]);
});
