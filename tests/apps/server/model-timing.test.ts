import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as childProcess from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConversationSnapshot } from "../../../apps/server/src/conversations/index.ts";
import { type RunningServer, startServer } from "../../../apps/server/src/index.ts";
import { mockOllama } from "./fixtures/ollama.ts";

const http = globalThis.fetch;
const token = randomUUID();
const paired = "?nerd=1&tools=paired";
let server: RunningServer;
let directory: string;
let chat: string;
let now = 0;
let clock: ReturnType<typeof spyOn>;
let wallClock: ReturnType<typeof spyOn>;

function start() {
  return startServer({
    dataDirectory: directory,
    host: "127.0.0.1",
    port: 0,
    modelId: "ollama/example",
    token,
  });
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "homeward-rate-"));
  now = 0;
  const origin = Date.now();
  wallClock = spyOn(Date, "now").mockImplementation(() => origin + now);
  server = await start();
  const { conversations } = await (await request("/v1/conversations")).json();
  chat = `/v1/conversations/${conversations[0].id}`;
  clock = spyOn(performance, "now").mockImplementation(() => now);
});

afterEach(async () => {
  await server.close();
  globalThis.fetch = http;
  clock.mockRestore();
  wallClock.mockRestore();
  await rm(directory, {
    recursive: true,
    force: true,
  });
});

function request(
  path: string,
  body?: unknown,
  method = "POST",
  headers: Record<string, string> = {},
) {
  return http(new URL(path, server.url), {
    method: body ? method : "GET",
    headers: {
      authorization: `Bearer ${token}`,
      "idempotency-key": randomUUID(),
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function chunk(time: number, delta: object = {}) {
  return {
    time,
    delta,
  };
}

function content(time: number, content: string) {
  return chunk(time, {
    content,
  });
}

type Chunk = ReturnType<typeof chunk>;

function response(chunks: Chunk[], output?: number, finish = "stop", cached = 0, reasoning = 0) {
  const stream = new ReadableStream({
    async start(controller) {
      for (const [index, { time, delta }] of chunks.entries()) {
        now = time;
        const final = index === chunks.length - 1;
        const usage =
          final && output !== undefined
            ? {
                prompt_tokens: 100,
                completion_tokens: output,
                prompt_tokens_details: {
                  cached_tokens: cached,
                },
                completion_tokens_details: {
                  reasoning_tokens: reasoning,
                },
              }
            : undefined;
        const event = {
          choices: [
            {
              index: 0,
              delta,
              finish_reason: final ? finish : null,
            },
          ],
          usage,
        };
        controller.enqueue(Buffer.from(`data: ${JSON.stringify(event)}\n\n`));
        await Bun.sleep(0);
      }
      controller.enqueue(Buffer.from("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
    },
  });
}

async function events(query: string, done: (snapshot: ConversationSnapshot) => boolean) {
  const stream = (await request(`${chat}/events${query}`)).body;
  if (!stream) {
    throw new Error("Missing event stream");
  }

  const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "";
  try {
    while (true) {
      const { value } = await reader.read();
      if (!value) {
        throw new Error("Unexpected end of stream");
      }

      const lines = (pending + value).split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        if (line.startsWith("data:")) {
          const snapshot: ConversationSnapshot = JSON.parse(line.slice(5));
          if (done(snapshot)) return snapshot;
        }
      }
    }
  } finally {
    await reader.cancel();
  }
}

function tool(time: number, args: string) {
  return chunk(time, {
    tool_calls: [
      {
        index: 0,
        id: "call",
        type: "function",
        function: {
          name: "codemode",
          arguments: args,
        },
      },
    ],
  });
}

async function send() {
  const result = await request(`${chat}/messages`, {
    text: "Question",
  });
  expect(result.status).toBe(202);
  return events(paired, (snapshot) => snapshot.status === "idle" && snapshot.messages.length >= 2);
}

async function expectHiddenTarget(id: string) {
  const reply = await request(`${chat}/messages`, {
    text: "Follow-up",
    replyTo: id,
  });
  expect(reply.status).toBe(404);
  const react = await request(
    `${chat}/messages/${id}/reaction`,
    {
      reaction: "👋",
    },
    "PUT",
  );
  expect(react.status).toBe(404);
}

test("Nerd Mode measures each tool and answer stream independently and replays rates after restart", async () => {
  const requests: string[] = [];
  await request(
    "/v1/conversations/1/settings",
    {
      internet: true,
    },
    "PATCH",
  );
  globalThis.fetch = mockOllama(async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(await new Request(input, init).text());
    if (requests.length === 1) {
      const calls = [
        tool(1, ""),
        tool(5000, '{"code":"'),
        tool(5500, 'return 1"}'),
        chunk(6000),
      ];
      return response(calls, 11, "tool_calls", 80);
    }

    const thinking = chunk(15000, {
      reasoning_content: "Plan",
    });
    const answer = [
      thinking,
      content(16000, "Answer"),
      chunk(17000),
    ];
    return response(answer, 26, "stop", 50, 4);
  }, http);

  const snapshot = await send();
  expect(requests).toHaveLength(2);
  expect(requests[1]).not.toContain("clef.outputRate");
  expect(requests[1]).not.toContain("tokensPerSecond");
  expect(requests[1]).not.toContain("turnLatencyMs");
  expect(snapshot.messages.map((message) => message.role)).toEqual([
    "user",
    "toolCall",
    "usage",
    "cacheBreak",
    "thinking",
    "assistant",
    "usage",
  ]);
  expect(snapshot.messages[1]).toMatchObject({
    state: "complete",
  });
  const usage = snapshot.messages.filter((message) => message.role === "usage");
  expect(usage[0]).not.toHaveProperty("turnLatencyMs");
  expect(usage).toMatchObject([
    {
      input: 100,
      output: 11,
      cached: 80,
      tokensPerSecond: 10,
    },
    {
      input: 100,
      output: 26,
      cached: 50,
      tokensPerSecond: 12.5,
      turnLatencyMs: 17000,
    },
  ]);
  expect(snapshot.messages[3]).toMatchObject({
    previous: 80,
    cached: 50,
  });
  expect(JSON.stringify(snapshot)).not.toContain("diagnostics");
  expect(await (await request(chat + paired)).json()).toEqual(snapshot);

  await server.close();
  server = await start();
  expect(await events(paired, () => true)).toEqual(snapshot);

  const separate = await events("?nerd=1", () => true);
  expect(separate.messages.some((message) => message.role === "toolResult")).toBe(true);
  expect(separate.messages.filter((message) => message.role === "usage")).toEqual(usage);
  expect(await (await request(`${chat}?nerd=1`)).json()).toEqual(separate);

  const toolResult = separate.messages.find((row) => row.role === "toolResult");
  await expectHiddenTarget(toolResult.id);
  await expectHiddenTarget(snapshot.messages[1].id.split(":")[0]);

  const normal = await events("", () => true);
  expect(normal.messages.map((message) => message.role)).toEqual([
    "user",
    "assistant",
  ]);
  expect(JSON.stringify(normal)).not.toContain("tokensPerSecond");
  expect(JSON.stringify(normal)).not.toContain("turnLatencyMs");
});

const text = [
  content(1000, "A"),
  content(1500, "B"),
  chunk(2000),
];
const single = [
  content(1000, "AB"),
  chunk(2000),
];
const buffered = [
  content(1000, "A"),
  content(1000, "B"),
  chunk(2000),
];

function holdToolResult() {
  const spawn = childProcess.spawn;
  const ready = Promise.withResolvers<() => void>();
  const spy = spyOn(childProcess, "spawn").mockImplementation(((
    file: string,
    args: string[],
    options: childProcess.SpawnOptions,
  ) => {
    const child = spawn(file, args, options);
    const on = child.on.bind(child);
    child.on = (event: string, listener: (...values: unknown[]) => void) =>
      on(
        event,
        event === "close"
          ? (...values: unknown[]) => ready.resolve(() => listener(...values))
          : listener,
      );
    return child;
  }) as typeof spawn);
  return {
    ready: ready.promise,
    restore: () => spy.mockRestore(),
  };
}

async function postMessage(text: string, key: string, installation: string) {
  const result = await request(
    `${chat}/messages`,
    {
      text,
    },
    "POST",
    {
      "idempotency-key": key,
      "x-homeward-installation": installation,
    },
  );
  expect(result.status).toBe(202);
  return (await result.json()).submissionId;
}

test("one tool round places all steers before the next request and times the answer from placement", async () => {
  const requests: string[] = [];
  const notices: string[] = [];
  const delivered = Promise.withResolvers<void>();
  await request(
    "/v1/conversations/1/settings",
    {
      internet: true,
    },
    "PATCH",
  );
  globalThis.fetch = mockOllama(async (input: RequestInfo | URL, init?: RequestInit) => {
    const outgoing = new Request(input, init);
    if (new URL(outgoing.url).pathname === "/v1/notifications") {
      notices.push(outgoing.headers.get("authorization") ?? "");
      if (notices.length === 2) delivered.resolve();
      return new Response(null, {
        status: 204,
      });
    }

    requests.push(await outgoing.text());
    if (requests.length === 1) {
      return response(
        [
          tool(100, '{"code":"return 1"}'),
        ],
        1,
        "tool_calls",
      );
    }
    return response(text, 4);
  }, http);

  const first = randomUUID();
  const second = randomUUID().toUpperCase();
  const third = randomUUID();
  const original = randomUUID();
  const steering = randomUUID();
  const phone = "a".repeat(86);
  const tablet = "b".repeat(86);
  await request(
    "/v1/notifications",
    {
      installation: original,
      handle: phone,
    },
    "PUT",
  );
  await request(
    "/v1/notifications",
    {
      installation: steering,
      handle: tablet,
    },
    "PUT",
  );

  const held = holdToolResult();
  const placing = (view: ConversationSnapshot) =>
    view.messages.filter((row) => row.role === "user").length > 1;
  const ordinary = events("", placing);
  const nerd = events("?nerd=1", placing);
  let queued: string;
  let release: (() => void) | undefined;
  try {
    await postMessage("First", first, original);
    release = await held.ready;
    queued = await postMessage("Second", second, steering);
    expect(await postMessage("Second", second, steering)).toEqual(queued);
    await postMessage("First", third, steering);
    expect(notices).toEqual([]);
    expect(requests).toHaveLength(1);
    const pending = await (await request(chat)).json();
    expect(pending.messages).toMatchObject([
      {
        text: "First",
        requestId: first,
      },
    ]);
    now = 500;
  } finally {
    held.restore();
    release?.();
  }

  const placed = await ordinary;
  const separate = await nerd;
  expect(placed.status).toBe("responding");
  expect(placed.messages).toMatchObject([
    {
      text: "First",
      requestId: first,
    },
    {
      text: "Second",
      requestId: second,
    },
    {
      text: "First",
      requestId: third,
    },
  ]);
  expect(separate.messages.map((row) => row.role)).toEqual([
    "user",
    "toolCall",
    "usage",
    "toolResult",
    "user",
    "user",
  ]);
  expect(separate.messages.filter((row) => row.role === "user")).toEqual(placed.messages);

  const completed = await events(paired, (view) => view.status === "idle");
  expect(completed.messages.at(-1)).toMatchObject({
    role: "usage",
    turnLatencyMs: 1500,
  });
  expect(placed.messages.map((row) => row.role === "user" && row.delivery)).toEqual([
    "seen",
    "delivered",
    "delivered",
  ]);
  const seen = placed.messages.map((row) => ({
    ...row,
    delivery: "seen",
  }));
  expect(completed.messages.filter((row) => row.role === "user")).toEqual(seen);
  const diagnostics = completed.messages.filter((row) => row.role !== "user");
  expect(JSON.stringify(diagnostics)).not.toContain("requestId");

  expect(requests).toHaveLength(2);
  const next = JSON.parse(requests[1]).messages;
  expect(next.at(-3)).toMatchObject({
    role: "tool",
    content: "1",
  });
  expect(next.at(-2).content[1].text).toBe("Second");
  expect(next.at(-1).content[1].text).toBe("First");
  for (const key of [
    first,
    second,
    third,
  ]) {
    expect(requests.join("")).not.toContain(key);
  }

  await delivered.promise;
  expect(notices.sort()).toEqual([
    `Bearer ${phone}`,
    `Bearer ${tablet}`,
  ]);

  await server.close();
  server = await start();
  expect(await postMessage("Second", second, steering)).toEqual(queued);
  expect(await (await request(chat + paired)).json()).toEqual(completed);
  expect(await events(paired, () => true)).toEqual(completed);
  expect((await (await request(chat)).json()).messages.slice(0, 3)).toEqual(seen);
  expect(requests).toHaveLength(2);
  expect(notices).toHaveLength(2);
});

test("one emoji reacts to the last user, retains Nerd usage and stays in model history after a durable clear", async () => {
  const requests: string[] = [];
  globalThis.fetch = mockOllama(async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(await new Request(input, init).text());
    const answer = requests.length === 1 ? "👩🏽‍💻" : "👍👍";
    return response(
      [
        content(1000, answer),
        chunk(2000),
      ],
      1,
    );
  }, http);
  const view = await send();
  expect(view.messages).toMatchObject([
    {
      role: "user",
      delivery: "seen",
      reaction: "👩🏽‍💻",
    },
    {
      role: "usage",
      output: 1,
      turnLatencyMs: 2000,
    },
  ]);
  const [user, usage] = view.messages;
  expect((await events("", () => true)).messages).toEqual([
    user,
  ]);
  await expectHiddenTarget(usage.id.split(":")[0]);
  const list = await (await request("/v1/conversations")).json();
  expect(list.conversations[0].lastMessage).toBe("Question");
  const url = `${chat}/messages/${user.id}/reaction`;
  expect(
    (
      await request(
        url,
        {
          reaction: "👀",
        },
        "PUT",
      )
    ).status,
  ).toBe(204);
  expect((await events(paired, () => true)).messages[0].reaction).toBe("👀");
  await server.close();
  server = await start();
  expect((await events("", () => true)).messages[0].reaction).toBe("👀");
  expect(
    (
      await request(
        url,
        {
          reaction: null,
        },
        "PUT",
      )
    ).status,
  ).toBe(204);
  await server.close();
  server = await start();
  const cleared = await events(paired, () => true);
  expect(cleared.messages[0]).not.toHaveProperty("reaction");
  expect(cleared.messages[1]).toEqual(usage);

  const next = await send();
  expect(next.messages[3]).toMatchObject({
    role: "assistant",
    text: "👍👍",
  });
  expect(JSON.parse(requests[1]).messages.at(-2)).toMatchObject({
    role: "assistant",
    content: "👩🏽‍💻",
  });
  expect(requests[1]).not.toContain("👀");
});

test("an emoji greeting is a visible assistant message, never a reaction to the hidden control", async () => {
  globalThis.fetch = mockOllama(
    async () =>
      response(
        [
          content(100, "👋"),
        ],
        1,
      ),
    http,
  );
  await request(`${chat}/greeting`, {
    utcOffsetMinutes: 0,
  });
  const result = await events("", (view) => view.status === "idle");
  expect(result.messages).toMatchObject([
    {
      role: "assistant",
      text: "👋",
    },
  ]);
  expect(
    (
      await request(
        `${chat}/messages/${result.messages[0].id}/reaction`,
        {
          reaction: "👋",
        },
        "PUT",
      )
    ).status,
  ).toBe(204);
});

test("seen reaches ordinary and Nerd events before any response and survives an interrupted request", async () => {
  const release = Promise.withResolvers<void>();
  globalThis.fetch = mockOllama(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { signal } = new Request(input, init);
    signal.throwIfAborted();
    signal.addEventListener("abort", () => release.resolve(), {
      once: true,
    });
    await release.promise;
    signal.throwIfAborted();
    return response(text, 3);
  }, http);
  const seen = (view: ConversationSnapshot) =>
    view.messages.some((row) => row.role === "user" && row.delivery === "seen");
  const normal = events("", seen);
  const nerd = events(paired, seen);
  try {
    await request(`${chat}/messages`, {
      text: "Question",
    });
    const received = await normal;
    expect(received.status).toBe("responding");
    expect(received.messages).toMatchObject([
      {
        text: "Question",
        delivery: "seen",
      },
    ]);
    expect(await nerd).toEqual(received);
    expect((await request(`${chat}/stop`, {})).status).toBe(204);
  } finally {
    release.resolve();
  }
  await server.close();
  server = await start();
  expect((await events(paired, () => true)).messages[0].delivery).toBe("seen");
});

test("a text stream counts tokens after the first delta through completion, including a length stop", async () => {
  globalThis.fetch = mockOllama(async () => response(text, 4, "length"), http);
  const { messages } = await send();
  expect(messages.at(-1)).toMatchObject({
    role: "usage",
    output: 4,
    tokensPerSecond: 3,
    turnLatencyMs: 2000,
  });
});

const unreliable = {
  "single chunk": () => response(single, 3),
  "single token": () => response(text, 1),
  "no output tokens": () => response(text, 0),
  "hidden reasoning": () => response(text, 10, "stop", 0, 8),
  "buffered deltas": () => response(buffered, 3),
  "failed response": () => response(text, 3, "content_filter"),
};

for (const [name, reply] of Object.entries(unreliable)) {
  test(`omits an unreliable output rate: ${name}`, async () => {
    globalThis.fetch = mockOllama(async () => reply(), http);
    const { messages } = await send();
    const usage = messages.find((message) => message.role === "usage");
    expect(usage).toBeDefined();
    expect(usage).not.toHaveProperty("tokensPerSecond");
    if (name === "failed response") {
      expect(usage).not.toHaveProperty("turnLatencyMs");
    } else {
      expect(usage).toHaveProperty("turnLatencyMs", 2000);
    }
  });
}

test("each turn starts at its own user message and ignores a reversed clock", async () => {
  globalThis.fetch = mockOllama(async () => response(text, 4), http);
  await send();
  now = 1900;
  await request(`${chat}/messages`, {
    text: "Next",
  });
  const second = await events(paired, (s) => s.status === "idle" && s.messages.length === 6);
  expect(second.messages.at(-1)).toHaveProperty("turnLatencyMs", 100);

  now = 3000;
  await request(`${chat}/messages`, {
    text: "Last",
  });
  const last = await events(paired, (s) => s.status === "idle" && s.messages.length === 9);
  expect(last.messages.at(-1)).not.toHaveProperty("turnLatencyMs");
});

test("a model without usage does not gain a usage row", async () => {
  globalThis.fetch = mockOllama(async () => response(text), http);
  const { messages } = await send();
  expect(messages.map((message) => message.role)).toEqual([
    "user",
    "assistant",
  ]);
});

test("a greeting starts a timed turn and blocks unsolicited tool calls even with Internet access on", async () => {
  const requests: string[] = [];
  const local = new Date(Date.now() - 210 * 60_000).toISOString().slice(0, 19).replace("T", " ");
  await request(
    "/v1/conversations/1/settings",
    {
      internet: true,
    },
    "PATCH",
  );
  globalThis.fetch = mockOllama(async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(await new Request(input, init).text());
    if (requests.length === 1) {
      return response(
        [
          tool(10, '{"code":"return 1"}'),
        ],
        1,
        "tool_calls",
      );
    }
    return response(text, 4);
  }, http);
  expect(
    (
      await request(`${chat}/greeting`, {
        utcOffsetMinutes: -210,
      })
    ).status,
  ).toBe(204);
  const snapshot = await events(paired, (s) => s.status === "idle" && s.messages.length === 4);
  expect(snapshot.messages).toMatchObject([
    {
      role: "toolCall",
      state: "error",
      result: expect.stringContaining("blocked"),
    },
    {
      role: "usage",
      output: 1,
    },
    {
      role: "assistant",
      text: "AB",
    },
    {
      role: "usage",
      input: 100,
      output: 4,
      tokensPerSecond: 3,
      turnLatencyMs: 2000,
    },
  ]);
  expect(JSON.stringify(snapshot)).not.toContain("<%GREET_ME%>");
  expect(requests).toHaveLength(2);
  expect(requests[0]).toContain(`${local} UTC-03:30`);
  for (const request of requests) expect(JSON.parse(request).tools ?? []).toEqual([]);
  expect(
    (
      await request(`${chat}/messages`, {
        text: "Question",
      })
    ).status,
  ).toBe(202);
  const next = await events(paired, (s) => s.status === "idle" && s.messages.length === 7);
  expect(next.title).toBe("Chief");
  expect(
    JSON.parse(requests[2]).tools.map(
      (tool: {
        function: {
          name: string;
        };
      }) => tool.function.name,
    ),
  ).toEqual([
    "read",
    "write",
    "edit",
    "bash",
    "codemode",
    "use_connection",
    "manage_connections",
    "use_device",
    "helper",
    "list_agents",
    "message_agent",
    "list_routines",
    "save_routine",
    "control_routine",
    "send_message",
  ]);
});
