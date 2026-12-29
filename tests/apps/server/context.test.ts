import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConversationSnapshot } from "../../../apps/server/src/conversations/index.ts";
import { type RunningServer, startServer } from "../../../apps/server/src/index.ts";

const http = globalThis.fetch;
const token = randomUUID();
let directory: string;
let server: RunningServer;
let chat: string;
let limit: unknown;
let loaded: boolean;
let available: boolean;
let inputTokens: number;
let cached: number;
let paths: string[];
let prompts: {
  messages: unknown[];
  tools?: unknown;
}[];
let summaries: number;
let long: number;
let partial: string[];
let summary: ReturnType<typeof Promise.withResolvers<void>>;

function reply(text: string, input = inputTokens, reuse = cached) {
  const event = {
    choices: [
      {
        index: 0,
        delta: {
          role: "assistant",
          content: text,
        },
        finish_reason: "stop",
      },
    ],
    usage: {
      prompt_tokens: input,
      completion_tokens: 10,
      prompt_tokens_details: {
        cached_tokens: reuse,
      },
    },
  };
  return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, {
    headers: {
      "content-type": "text/event-stream",
    },
  });
}

let partialReply: () => Response;

async function start() {
  server = await startServer({
    dataDirectory: directory,
    host: "127.0.0.1",
    port: 0,
    modelId: "ollama/example",
    token,
  });
  const { conversations } = await (await request("/v1/conversations")).json();
  chat = `/v1/conversations/${conversations[0].id}`;
}

function runningModels() {
  return available
    ? Response.json({
        models: loaded
          ? [
              {
                name: "example:latest",
                context_length: limit,
              },
            ]
          : [],
      })
    : new Response(null, {
        status: 503,
      });
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "homeward-context-"));
  limit = 262144;
  loaded = true;
  available = true;
  inputTokens = 26000;
  cached = 25000;
  paths = [];
  prompts = [];
  summaries = 0;
  long = 1;
  partial = [];
  partialReply = () => reply(`Summary ${partial.length}`, 500, 0);
  summary = Promise.withResolvers<void>();
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = new Request(input, init);
    const path = new URL(call.url).pathname;
    paths.push(path);
    if (path === "/api/ps") return runningModels();
    if (path === "/api/generate") {
      expect(await call.json()).toEqual({
        model: "example",
        stream: false,
      });
      loaded = true;
      return Response.json({
        done: true,
      });
    }
    if (path === "/api/show")
      return Response.json({
        model_info: {
          "example.context_length": 1048576,
        },
      });
    expect(path).toBe("/v1/chat/completions");
    const body = await call.json();
    if (JSON.stringify(body.messages[0]).includes("context summarization assistant")) {
      summaries++;
      await summary.promise;
      return reply("The user is researching an example. Continue their work.", 500, 0);
    }
    if (JSON.stringify(body.messages[0]).includes("one part at a time")) {
      partial.push(JSON.stringify(body.messages[1]));
      return partialReply();
    }
    prompts.push(body);
    return reply("Answer ".repeat(prompts.length <= long ? 6000 : 1));
  }, http);
  await start();
});

afterEach(async () => {
  summary.resolve();
  await server.close();
  globalThis.fetch = http;
  await rm(directory, {
    recursive: true,
    force: true,
  });
});

function request(path: string, body?: unknown) {
  return http(new URL(path, server.url), {
    method: body ? "POST" : "GET",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "idempotency-key": randomUUID(),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(3000),
  });
}

async function until(done: (snapshot: ConversationSnapshot) => boolean, nerd = true) {
  const response = await request(`${chat}/events${nerd ? "?nerd=1" : ""}`);
  if (!response.body) throw new Error("Missing events");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "";
  try {
    while (true) {
      const { value, done: ended } = await reader.read();
      if (ended) throw new Error("Events ended");
      const lines = (pending + value).split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const snapshot: ConversationSnapshot = JSON.parse(line.slice(5));
        if (done(snapshot)) return snapshot;
      }
    }
  } finally {
    await reader.cancel();
  }
}

async function send(text: string) {
  expect(
    (
      await request(`${chat}/messages`, {
        text,
      })
    ).status,
  ).toBe(202);
  return until(
    (snapshot) =>
      snapshot.status === "idle" && snapshot.messages.some((item) => item.role === "assistant"),
  );
}

test("the active Ollama context replaces the old 32K assumption without changing the reusable prefix", async () => {
  await send("First question");
  const result = await send("Follow-up");
  expect(summaries).toBe(0);
  expect(prompts).toHaveLength(2);
  expect(prompts[1]?.messages.slice(0, prompts[0]?.messages.length)).toEqual(prompts[0]?.messages);
  expect(prompts[1]?.tools).toEqual(prompts[0]?.tools);
  expect(result.messages.some((item) => item.role === "compaction")).toBe(false);
  expect(paths.filter((path) => path === "/api/ps")).toHaveLength(2);
});

test("an unloaded model is preloaded and its serving context is read before the first request", async () => {
  loaded = false;
  await send("Hello");
  expect(paths).toEqual([
    "/api/ps",
    "/api/generate",
    "/api/ps",
    "/v1/chat/completions",
  ]);
});

test.each([
  undefined,
  0,
  -1,
  "262144",
  1.5,
])("missing or invalid context %s never falls back to a guessed limit", async (value) => {
  limit = value;
  const result = await send("Hello");
  expect(prompts).toHaveLength(0);
  expect(
    result.messages.some(
      (item) =>
        item.role === "assistant" &&
        item.state === "error" &&
        item.error?.includes("context limit"),
    ),
  ).toBe(true);
  expect(summaries).toBe(0);
});

test("a context too small for the instructions is explained and works once it is raised", async () => {
  limit = 4096;
  const result = await send("Hello");
  expect(prompts).toHaveLength(0);
  expect(summaries).toBe(0);
  expect(result.messages.findLast((item) => item.role === "assistant")?.error).toContain(
    "context length is too small",
  );

  limit = 32768;
  await send("Try again");
  expect(prompts).toHaveLength(1);
});

test("an unavailable Ollama fails visibly and a later message retries discovery", async () => {
  available = false;
  const result = await send("Hello");
  expect(result.messages.some((item) => item.state === "error")).toBe(true);
  expect(prompts).toHaveLength(0);
  available = true;
  await send("Try again");
  expect(prompts).toHaveLength(1);
});

test("Pi compacts in the background, exposes progress only in Nerd Mode, and applies the summary at a safe boundary", async () => {
  limit = 32768;
  await send("First question");
  const result = await send("Follow-up");
  expect(prompts).toHaveLength(2);
  expect(summaries).toBe(1);
  expect(result.messages.find((item) => item.role === "compaction")?.text).toContain("background");
  const ordinary: ConversationSnapshot = await (await request(chat)).json();
  expect(ordinary.messages.some((item) => item.role === "compaction")).toBe(false);
  expect(prompts[1]?.messages.slice(0, prompts[0]?.messages.length)).toEqual(prompts[0]?.messages);
  summary.resolve();
  const complete = await until((snapshot) =>
    snapshot.messages.some((item) => item.role === "compaction" && item.state === "complete"),
  );
  expect(
    complete.messages.some((item) => item.role === "compaction" && item.state === "streaming"),
  ).toBe(false);
  inputTokens = 2000;
  cached = 500;
  const next = await send("Continue");
  expect(JSON.stringify(prompts[2])).toContain("The user is researching an example");
  expect(summaries).toBe(1);
  expect(next.messages.some((item) => item.role === "cacheBreak")).toBe(true);
});

test("a context change is discovered before compaction after a server restart", async () => {
  await send("First question");
  await server.close();
  limit = 32768;
  await start();
  await send("Follow-up");
  expect(summaries).toBe(1);
  expect(prompts).toHaveLength(2);
});

test("Nerd Mode distinguishes a reply that must wait for the blocking threshold", async () => {
  limit = 32768;
  inputTokens = 29000;
  await send("First question");
  const pending = send("Follow-up");
  const active = await until((snapshot) =>
    snapshot.messages.some((item) => item.role === "compaction"),
  );
  expect(active.status).toBe("responding");
  expect(active.messages.find((item) => item.role === "compaction")?.text).toContain(
    "before replying",
  );
  expect(prompts).toHaveLength(1);
  summary.resolve();
  await pending;
  expect(prompts).toHaveLength(2);
});

async function longChat() {
  long = 6;
  inputTokens = 60_000;
  for (let turn = 1; turn <= long; turn++) await send(`Question ${turn}`);
  await server.close();
  limit = 32768;
  await start();
  inputTokens = 2000;
}

test("a chat that is longer than a smaller context is summarized in parts", async () => {
  await longChat();
  await send("Follow-up");

  expect(summaries).toBe(0);
  expect(partial.length).toBeGreaterThan(3);
  expect(Math.max(...partial.map((part) => part.length))).toBeLessThan(32768 * 2);
  expect(partial[0]?.includes("Question 1")).toBe(true);
  expect(partial[1]?.includes("Summary 1")).toBe(true);
  expect(JSON.stringify(prompts[long]).includes(`Summary ${partial.length}`)).toBe(true);
  expect(JSON.stringify(prompts[long]).length).toBeLessThan(32768 * 2);
});

test("a failed part falls back to one summary", async () => {
  await longChat();
  partialReply = () =>
    new Response(null, {
      status: 400,
    });
  summary.resolve();
  await send("Follow-up");
  expect(partial).toHaveLength(1);
  expect(summaries).toBe(1);
  expect(prompts).toHaveLength(long + 1);
});
