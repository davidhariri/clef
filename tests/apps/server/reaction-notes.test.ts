import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type RunningServer, startServer } from "../../../apps/server/src/index.ts";
import { mockOllama } from "./fixtures/ollama.ts";

const http = globalThis.fetch;
const token = randomUUID();
const installation = randomUUID();
const settled = 1900;
const calls: {
  tools: unknown;
  messages: {
    role: string;
    content: unknown;
  }[];
}[] = [];
const replies: (string | object)[] = [];
const alerts: string[] = [];
let directory: string;
let server: RunningServer;
let chat: string;
let hold: Promise<void> | undefined;

function delta(reply: string | object) {
  return typeof reply === "string"
    ? {
        content: reply,
      }
    : {
        tool_calls: [
          {
            index: 0,
            id: randomUUID(),
            type: "function",
            function: reply,
          },
        ],
      };
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "clef-reactions-"));
  calls.length = 0;
  replies.length = 0;
  alerts.length = 0;
  hold = undefined;
  globalThis.fetch = mockOllama(async (input: RequestInfo | URL, init?: RequestInit) => {
    const sent = new Request(input, init);
    if (new URL(sent.url).pathname === "/v1/notifications") {
      alerts.push(await sent.text());
      return new Response(null, {
        status: 204,
      });
    }

    calls.push(await sent.json());
    const reply = replies.shift() ?? "Fine";
    await hold;
    const event = {
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            ...delta(reply),
          },
          finish_reason: typeof reply === "string" ? "stop" : "tool_calls",
        },
      ],
    };
    return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, {
      headers: {
        "content-type": "text/event-stream",
      },
    });
  }, http);
  server = await startServer({
    dataDirectory: directory,
    host: "127.0.0.1",
    port: 0,
    modelId: "ollama/example",
    token,
  });
  const { conversations } = await (await request("/v1/conversations")).json();
  chat = `/v1/conversations/${conversations[0].id}`;
  await request("/v1/notifications", "PUT", {
    installation,
    handle: "a".repeat(86),
  });
});

afterEach(async () => {
  await server.close();
  globalThis.fetch = http;
  await rm(directory, {
    recursive: true,
    force: true,
  });
});

function request(route: string, method = "GET", body?: unknown) {
  return http(new URL(route, server.url), {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "idempotency-key": randomUUID(),
      "x-clef-installation": installation,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(3000),
  });
}

async function view() {
  return (await request(chat)).json();
}

async function until(ready: () => boolean | Promise<boolean>) {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (await ready()) return;
    await Bun.sleep(10);
  }
  throw new Error("Timed out");
}

async function ask(text: string, reply: string) {
  replies.push(reply);
  const { messages } = await view();
  expect(
    (
      await request(`${chat}/messages`, "POST", {
        text,
      })
    ).status,
  ).toBe(202);
  await until(async () => {
    const next = await view();
    return next.status === "idle" && next.messages.length >= messages.length + 2;
  });
  await until(() => alerts.length === 1);
  alerts.length = 0;
  return (await view()).messages.at(-1).id as string;
}

async function react(id: string, reaction: string | null) {
  const result = await request(`${chat}/messages/${id}/reaction`, "PUT", {
    reaction,
  });
  expect(result.status).toBe(204);
}

function lastInput() {
  return JSON.stringify(calls.at(-1)?.messages.findLast(({ role }) => role === "user"));
}

test("a reaction reaches the agent, and its answer arrives as a message with an alert", async () => {
  const id = await ask("Plan the trip", "Shall I look up <ferries>?");
  replies.push("Two sailings left.");
  await react(id, "👍");
  await until(async () => (await view()).messages.length === 3);

  expect(lastInput()).toContain("The user reacted with 👍 to your message");
  expect(lastInput()).toContain("Shall I look up");
  expect(lastInput()).not.toContain("<ferries>");
  const { messages } = await view();
  expect(messages[1].reaction).toBe("👍");
  expect(messages[2]).toMatchObject({
    role: "assistant",
    text: "Two sailings left.",
  });
  await until(() => alerts.length === 1);
  expect(calls[1]?.tools).toEqual(calls[0]?.tools);
  expect(calls[1]?.messages.slice(0, calls[0]?.messages.length)).toEqual(calls[0]?.messages);
});

test("an emoji answer to a reaction stays hidden and shows no typing or alert", async () => {
  const id = await ask("Hello", "Hi there");
  const release = Promise.withResolvers<void>();
  hold = release.promise;
  replies.push("🙂");
  await react(id, "❤️");
  await until(() => calls.length === 2);
  const during = await view();
  expect(during.status).toBe("idle");
  expect(during.messages).toHaveLength(2);

  release.resolve();
  await Bun.sleep(300);
  const after = await view();
  expect(after.messages).toHaveLength(2);
  expect(after.messages[1]).toMatchObject({
    text: "Hi there",
    reaction: "❤️",
  });
  const { conversations } = await (await request("/v1/conversations")).json();
  expect(conversations[0]).toMatchObject({
    lastMessage: "Hi there",
    status: "idle",
  });
  expect(alerts).toEqual([]);
});

test("only the settled reaction is passed on, once the agent is free", async () => {
  const id = await ask("Hello", "Hi there");
  await react(id, "👍");
  await react(id, null);
  await Bun.sleep(settled);
  expect(calls).toHaveLength(1);

  const release = Promise.withResolvers<void>();
  hold = release.promise;
  replies.push("Working on it", "🙂");
  await request(`${chat}/messages`, "POST", {
    text: "Look this up",
  });
  await until(() => calls.length === 2);
  await react(id, "👍");
  await react(id, "🎉");
  await Bun.sleep(settled);
  expect(calls).toHaveLength(2);
  release.resolve();
  await until(() => calls.length === 3);
  expect(lastInput()).toContain("reacted with 🎉");
  expect(JSON.stringify(calls)).not.toContain("reacted with 👍");
});

test("a reaction is not approval for a change that needs a direct request", async () => {
  const id = await ask("Hello", "Shall I set up a routine?");
  replies.push(
    {
      name: "save_routine",
      arguments: JSON.stringify({
        name: "Harbour check",
        prompt: "Check the harbour",
        intervalMinutes: 60,
      }),
    },
    "Please say yes in a message.",
  );
  await react(id, "👍");
  await until(async () => (await view()).messages.length === 3);
  expect(JSON.stringify(calls.at(-1))).toContain("Only available for direct requests");
  expect((await (await request(`${chat}/routines`)).json()).routines).toEqual([]);
});
