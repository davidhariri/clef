import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Conversations,
  openConversations,
} from "../../../apps/server/src/conversations/index.ts";
import { openProviders } from "../../../apps/server/src/providers/index.ts";

const http = globalThis.fetch;
const calls: {
  model: string;
  tools?: unknown[];
  max_tokens: number;
  messages: {
    role: string;
    content: string;
  }[];
}[] = [];
const replies: (Response | ((signal: AbortSignal) => Promise<Response>))[] = [];
let chats: Conversations;
let directory: string;

function open(modelId = "ollama/default") {
  return openConversations({
    providers: openProviders(directory),
    dataDirectory: directory,
    modelId,
    additionalModelIds: [
      "ollama/selected",
    ],
  });
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "clef-helpers-"));
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (request.url.endsWith("/api/show")) return Response.json({});
    calls.push(await request.json());
    const reply = replies.shift();
    if (!reply)
      return new Response("Unexpected request", {
        status: 400,
      });
    return typeof reply === "function" ? reply(request.signal) : reply;
  }, http);
  chats = await open();
});

afterEach(async () => {
  await chats.close();
  globalThis.fetch = http;
  calls.length = 0;
  replies.length = 0;
  await rm(directory, {
    recursive: true,
    force: true,
  });
});

function reply(delta: object, finish_reason = "stop") {
  const event = JSON.stringify({
    choices: [
      {
        index: 0,
        delta,
        finish_reason,
      },
    ],
  });
  return new Response(`data: ${event}\n\ndata: [DONE]\n\n`, {
    headers: {
      "content-type": "text/event-stream",
    },
  });
}

function answer(content = "Done") {
  return reply({
    content,
  });
}

function tool(name: string, ...args: object[]) {
  return reply(
    {
      tool_calls: args.map((input, index) => ({
        index,
        id: randomUUID(),
        type: "function",
        function: {
          name,
          arguments: JSON.stringify(input),
        },
      })),
    },
    "tool_calls",
  );
}

function delegate(...tasks: string[]) {
  return tool(
    "delegate",
    ...tasks.map((task) => ({
      task,
    })),
  );
}

function send(text = "Review this plan.", key: string = randomUUID()) {
  return chats.send(
    "1",
    {
      text,
      files: [],
      utcOffsetMinutes: 0,
    },
    key,
  );
}

async function completed() {
  for (let attempt = 0; attempt < 200; attempt++) {
    const chat = await chats.get("1", "paired");
    if (chat?.status === "idle") return chat.messages;
    await Bun.sleep(10);
  }
  throw new Error("No completed reply");
}

test("delegate shares only a focused task, keeps the selected model and returns only the answer", async () => {
  const task = "Compare a staged rollout with an immediate cutover.";
  await chats.settings("1", {
    selection: {
      provider: "ollama",
      model: "selected",
    },
  });
  await chats.customInstructions.set("1", "Private instructions");
  await chats.web.set(true);
  replies.push(
    answer("Private history"),
    delegate(task),
    reply({
      reasoning_content: "Private thinking",
      content: "Stage the rollout.",
    }),
    answer(),
  );
  await send("Earlier conversation");
  await completed();
  await send();
  const messages = await completed();
  expect(calls).toHaveLength(4);
  const [first, parent, child, followup] = calls;
  expect(parent.tools).toEqual(first.tools);
  expect(followup.tools).toEqual(first.tools);
  expect(parent.messages.slice(0, first.messages.length)).toEqual(first.messages);
  expect(followup.messages.slice(0, parent.messages.length)).toEqual(parent.messages);
  expect(JSON.stringify(parent)).toContain("Private instructions");
  expect(JSON.stringify(parent)).toContain("Private history");
  expect(child.model).toBe("selected");
  expect(child.max_tokens).toBe(2048);
  expect(child.tools ?? []).toEqual([]);
  expect(child.messages.filter((message) => message.role === "user")).toEqual([
    {
      role: "user",
      content: task,
    },
  ]);
  expect(JSON.stringify(child)).not.toMatch(
    /Private|Chief|Internet access|Earlier conversation|Review this plan/,
  );
  expect(followup.messages.at(-1)).toMatchObject({
    role: "tool",
    content: "Stage the rollout.",
  });
  expect(JSON.stringify(followup)).not.toContain("Private thinking");
  expect(messages.find((message) => message.role === "toolCall")).toMatchObject({
    name: "delegate",
    state: "complete",
    result: "Stage the rollout.",
  });
  const normal = await chats.get("1", false);
  expect(normal?.messages.map((row) => row.text)).toEqual([
    "Earlier conversation",
    "Private history",
    "Review this plan.",
    "Done",
  ]);
  expect(await chats.list()).toHaveLength(1);
  expect(await readdir(join(directory, "agents"))).toEqual([
    "1",
  ]);
});

test("a run gets at most one helper across parallel calls and further rounds", async () => {
  replies.push(delegate("First", "Second"), answer("Independent"), delegate("Again"), answer());
  await send();
  const messages = await completed();
  const tools = messages.filter((message) => message.role === "toolCall");
  expect(tools).toHaveLength(3);
  expect(tools.filter((message) => message.state === "error")).toHaveLength(2);
  expect(calls).toHaveLength(4);
  expect(calls.filter((request) => !request.tools)).toHaveLength(1);
  replies.push(delegate("New turn"), answer("Fresh answer"), answer());
  await send();
  await completed();
  expect(calls).toHaveLength(7);
  expect(calls.at(-1)?.messages.at(-1)?.content).toBe("Fresh answer");
});

test("greetings block unsolicited delegation and invalid tasks never reach a helper", async () => {
  replies.push(delegate("Unsolicited"), answer(), delegate(" ", "a".repeat(4097)), answer());
  await chats.greet("1", 0);
  await completed();
  expect(calls).toHaveLength(2);
  for (const call of calls) expect(call.tools ?? []).toEqual([]);
  await send();
  await completed();
  expect(calls).toHaveLength(4);
  expect(calls[3].messages.at(-1)?.role).toBe("tool");
});

for (const [reason, response] of [
  [
    "recursive tool call",
    delegate("Sensitive nested task"),
  ],
  [
    "attempted write",
    tool("write", {
      path: "note.txt",
      content: "Sensitive data",
    }),
  ],
  [
    "provider error",
    new Response("Sensitive provider details", {
      status: 400,
    }),
  ],
  [
    "oversized output",
    answer("Sensitive".repeat(1024)),
  ],
  [
    "partial output",
    reply(
      {
        content: "Sensitive partial",
      },
      "length",
    ),
  ],
] as const) {
  test(`a helper's ${reason} returns a safe error and the parent can finish`, async () => {
    replies.push(delegate("Compare the plans"), response, answer());
    await send();
    const messages = await completed();
    expect(calls).toHaveLength(3);
    expect(JSON.stringify(calls[2])).not.toContain("Sensitive");
    expect(JSON.stringify(messages)).not.toContain("Sensitive");
    expect(messages.find((message) => message.role === "toolCall")).toMatchObject({
      state: "error",
      result: expect.stringContaining("Continue without it"),
    });
    expect(messages.at(-1)?.text).toBe("Done");
    expect(await readdir(join(directory, "agents"))).toEqual([
      "1",
    ]);
    expect(await readdir(join(directory, "agents", "1", "workspace"))).toEqual([]);
  });
}

function pendingRequest() {
  const started = Promise.withResolvers<AbortSignal>();
  replies.push(async (signal) => {
    started.resolve(signal);
    return new Promise<Response>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      });
    });
  });
  return started.promise;
}

async function running(key: string = randomUUID()) {
  replies.push(delegate("Weigh the alternatives"));
  const started = pendingRequest();
  await send("Check my decision", key);
  const signal = await started;
  expect((await chats.get("1", false))?.status).toBe("responding");
  expect(await chats.remove("1")).toBe("busy");
  return signal;
}

test("stop cancels a running child before the parent becomes idle", async () => {
  const signal = await running();
  await chats.stop("1");
  expect(signal.aborted).toBe(true);
  expect((await chats.get("1", false))?.status).toBe("idle");
  expect(calls).toHaveLength(2);
  replies.push(answer());
  await send("Another request");
  await completed();
  expect(calls).toHaveLength(3);
});

test("a deadline interrupts the helper and returns control to the parent", async () => {
  const deadline = new AbortController();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const clock = spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
    ms > 85_000 && ms <= 90_000 ? deadline.signal : timeout(ms),
  );
  try {
    const signal = await running();
    replies.push(answer());
    deadline.abort();
    const messages = await completed();
    expect(signal.aborted).toBe(true);
    expect(calls).toHaveLength(3);
    expect(messages.find((row) => row.role === "toolCall")?.state).toBe("error");
    expect(messages.at(-1)?.text).toBe("Done");
  } finally {
    clock.mockRestore();
  }
});

test("restart resumes an interrupted child once without duplicating the submission or listing an agent", async () => {
  const key = randomUUID();
  const signal = await running(key);
  await chats.close();
  expect(signal.aborted).toBe(true);
  replies.push(answer("Reviewed"), answer());
  chats = await open();
  await send("Check my decision", key);
  const messages = await completed();
  expect(calls).toHaveLength(4);
  expect(calls[2]).toEqual(calls[1]);
  expect(calls[3].messages.at(-1)?.content).toBe("Reviewed");
  expect(messages.filter((row) => row.role === "toolCall")).toHaveLength(1);
  expect(await chats.list()).toHaveLength(1);
});

test("two interruptions exhaust the helper budget instead of replaying indefinitely", async () => {
  await running();
  await chats.close();
  const resumed = pendingRequest();
  chats = await open();
  await resumed;
  await chats.close();
  replies.push(answer());
  chats = await open();
  const messages = await completed();
  expect(calls).toHaveLength(4);
  expect(calls[3].messages.at(-1)?.role).toBe("tool");
  expect(messages.at(-1)?.text).toBe("Done");
});

test("an expired helper is not sent again on restart", async () => {
  await running();
  await chats.close();
  const clock = spyOn(Date, "now").mockReturnValue(Date.now() + 120_000);
  try {
    replies.push(answer());
    chats = await open();
    const messages = await completed();
    expect(calls).toHaveLength(3);
    expect(calls[2].messages.at(-1)?.role).toBe("tool");
    expect(messages.at(-1)?.text).toBe("Done");
  } finally {
    clock.mockRestore();
  }
});

test("a revoked model stops both conversations on restart without fallback", async () => {
  await running();
  await chats.close();
  chats = await open("ollama/replacement");
  await completed();
  expect(calls).toHaveLength(2);
  expect(await chats.list()).toHaveLength(1);
});
