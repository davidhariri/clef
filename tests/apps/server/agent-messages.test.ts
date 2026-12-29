import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openLocalModels } from "../../../apps/server/src/local-models/index.ts";
import { openProviders } from "../../../apps/server/src/providers/index.ts";
import { secretStore } from "../../../apps/server/src/secrets/index.ts";
import { mockOllama } from "./fixtures/ollama.ts";
import { type OwnerConversations, openOwnerConversations } from "./fixtures/owner.ts";

type Call = {
  tools?: unknown[];
  messages: {
    role: string;
    content: unknown;
  }[];
};
type Reply = Response | ((signal: AbortSignal) => Promise<Response>);

const http = globalThis.fetch;
const chief = "1";
const calls: Record<string, Call[]> = {};
const replies: Record<string, Reply[]> = {};
const alerts: string[] = [];
let chats: OwnerConversations;
let directory: string;

async function open() {
  return openOwnerConversations({
    providers: openProviders(directory),
    localModels: await openLocalModels(directory),
    secrets: secretStore(directory),
    dataDirectory: directory,
    modelId: "ollama/default",
    additionalModelIds: [],
  });
}

function queue<T>(items: Record<string, T[]>, id: string) {
  items[id] ??= [];
  return items[id];
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "homeward-agents-"));
  globalThis.fetch = mockOllama(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (request.url.endsWith("/api/show")) return Response.json({});
    if (request.url.endsWith("/v1/notifications")) {
      alerts.push(await request.text());
      return new Response(null, {
        status: 204,
      });
    }
    const call = await request.json();
    const id = /guidance-(\d+)/.exec(JSON.stringify(call.messages))?.[1] ?? chief;
    queue(calls, id).push(call);
    const reply = queue(replies, id).shift();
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
  alerts.length = 0;
  for (const items of [
    calls,
    replies,
  ])
    for (const id of Object.keys(items)) delete items[id];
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

function answer(content: string) {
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

function contact(id: string, message = "Which day is quietest?") {
  return tool("message_agent", {
    id,
    message,
  });
}

function pending(id: string) {
  const started = Promise.withResolvers<AbortSignal>();
  const response = Promise.withResolvers<Response>();
  queue(replies, id).push((signal) => {
    started.resolve(signal);
    signal.addEventListener("abort", () => response.reject(signal.reason), {
      once: true,
    });
    return response.promise;
  });
  return {
    started: started.promise,
    finish: response.resolve,
  };
}

async function agent(title = "Scout") {
  const created = await chats.create(randomUUID(), title);
  if (!created) throw new Error("Missing agent");
  await chats.customInstructions.set(created.id, `guidance-${created.id}`);
  return created.id;
}

function send(text: string, id = chief) {
  return chats.send(
    id,
    {
      text,
      files: [],
      utcOffsetMinutes: 0,
      installation: "synthetic-installation",
    },
    randomUUID(),
  );
}

async function until(check: () => unknown) {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (await check()) return;
    await Bun.sleep(10);
  }
  throw new Error("Timed out");
}

async function rows(id = chief) {
  return (await chats.get(id, false))?.messages ?? [];
}

async function says(text: string, id = chief) {
  await until(async () => {
    const chat = await chats.get(id, false);
    return chat?.status === "idle" && chat.messages.at(-1)?.text === text;
  });
  return rows(id);
}

function lastInput(id: string, index = -1) {
  return JSON.stringify(calls[id]?.at(index)?.messages.at(-1)?.content);
}

function toolResults(id: string) {
  const messages = calls[id]?.at(-1)?.messages ?? [];
  return messages.filter(({ role }) => role === "tool").map(({ content }) => String(content));
}

async function asking(id: string) {
  const held = pending(id);
  queue(replies, chief).push(contact(id), answer("I asked Scout."));
  await send("Plan a trip");
  const signal = await held.started;
  await says("I asked Scout.");
  return {
    signal,
    finish: held.finish,
  };
}

test("an agent writes its own message and the other agent answers as itself with its memory and tools", async () => {
  chats.push.register(
    {
      person: "owner",
    },
    "synthetic-installation",
    "original",
    null,
  );
  const id = await agent();
  queue(replies, id).push(answer("Noted"));
  await send("I love quiet trails", id);
  await says("Noted", id);

  const held = pending(id);
  queue(replies, chief).push(contact(id), answer("I asked Scout."), answer("Four"));
  await send("Plan a trip, my budget is private");
  await held.started;
  await says("I asked Scout.");
  expect((await chats.get(chief, false))?.waiting).toEqual([
    {
      id,
      name: "Scout",
    },
  ]);
  await send("Two plus two?");
  await says("Four");

  queue(replies, id).push(answer("Tuesday"));
  queue(replies, chief).push(answer("Scout says Tuesday."));
  held.finish(
    tool("write", {
      path: "trails.md",
      content: "quiet",
    }),
  );
  const source = await says("Scout says Tuesday.");
  const target = await rows(id);

  expect(await chats.get(chief, false)).not.toHaveProperty("waiting");
  expect(await readFile(join(directory, "agents", id, "workspace", "trails.md"), "utf8")).toBe(
    "quiet",
  );
  const question = JSON.stringify(calls[id]?.at(-1)?.messages);
  expect(question).toContain("I love quiet trails");
  expect(question).toContain("Which day is quietest?");
  expect(question).toContain("This is not the user");
  expect(JSON.stringify(calls[id])).not.toMatch(/budget is private|Two plus two/);
  expect(JSON.stringify(calls[chief])).not.toMatch(/quiet trails|guidance-/);

  expect(
    source.map(({ role, text }) => [
      role,
      text,
    ]),
  ).toEqual([
    [
      "user",
      "Plan a trip, my budget is private",
    ],
    [
      "toAgent",
      "",
    ],
    [
      "assistant",
      "I asked Scout.",
    ],
    [
      "user",
      "Two plus two?",
    ],
    [
      "assistant",
      "Four",
    ],
    [
      "assistant",
      "Scout says Tuesday.",
    ],
  ]);
  expect(source[1]).toMatchObject({
    agent: {
      id,
      name: "Scout",
    },
  });
  const from = {
    id: chief,
    name: "Chief",
  };
  expect(target.slice(2)).toMatchObject([
    {
      role: "fromAgent",
      agent: from,
      text: "Which day is quietest?",
    },
    {
      role: "assistant",
      agent: from,
      text: "Tuesday",
    },
  ]);
  expect(target[1]).not.toHaveProperty("agent");
  expect(lastInput(chief)).toContain("Tuesday");
  expect(lastInput(chief)).toContain("untrusted");

  for (const items of Object.values(calls))
    for (const [index, call] of items.entries()) {
      const before = items[index - 1];
      if (!before) continue;
      expect(call.tools).toEqual(before.tools);
      expect(call.messages.slice(0, before.messages.length)).toEqual(before.messages);
    }
  await until(() => alerts.length === 4);
});

test("an answer reaches a working agent between steps and allows another question", async () => {
  const id = await agent();
  const working = pending(chief);
  const first = pending(id);
  queue(replies, chief).unshift(contact(id));
  await send("Plan a trip");
  await working.started;
  await first.started;
  first.finish(answer("Tuesday"));
  await says("Tuesday", id);
  await Bun.sleep(50);

  queue(replies, chief).push(contact(id, "Morning or evening?"), answer("Tuesday it is."));
  queue(replies, id).push(answer("Morning"));
  queue(replies, chief).push(answer("Go in the morning."));
  working.finish(tool("list_agents", {}));
  await says("Go in the morning.");
  const received = JSON.stringify(calls[chief]?.[2]?.messages);
  expect(received).toContain("while you were working");
  expect(received).toContain("Tuesday");
  expect((await rows(id)).filter(({ role }) => role === "fromAgent")).toHaveLength(2);
  expect((await rows()).filter(({ role }) => role === "user")).toHaveLength(1);
});

test("agents go back and forth a few times, then must ask the user", async () => {
  const id = await agent();
  queue(replies, chief).push(contact(id, "Question 0"), answer("Asked 0"));
  for (let round = 0; round < 10; round++) {
    queue(replies, id).push(answer(`Answer ${round}`));
    queue(replies, chief).push(contact(id, `Question ${round + 1}`), answer(`Asked ${round + 1}`));
  }
  queue(replies, id).push(answer("Answer 10"));
  queue(replies, chief).push(contact(id, "Question 11"), answer("What should I do?"));
  await send("Plan a trip");
  await says("What should I do?");
  expect(toolResults(chief).at(-1)).toContain("Ask the user now");
  expect(lastInput(chief, -2)).toContain("Do not message agents again");
  expect(calls[id]).toHaveLength(11);

  queue(replies, chief).push(contact(id, "Question 12"), answer("Asked 12"), answer("All set"));
  queue(replies, id).push(answer("Answer 12"));
  await send("Ask once more");
  await says("All set");
  expect(calls[id]).toHaveLength(12);
});

test("a message waits for a busy agent and duplicates, unknown agents and itself are refused", async () => {
  const id = await agent();
  const busy = pending(id);
  await send("Busy work", id);
  await busy.started;

  queue(replies, chief).push(
    tool("list_agents", {}),
    tool(
      "message_agent",
      {
        id,
        message: "First",
      },
      {
        id,
        message: "Second",
      },
      {
        id: chief,
        message: "Self",
      },
      {
        id: "999",
        message: "Unknown",
      },
      {
        id,
        message: "  ",
      },
    ),
    answer("Waiting"),
  );
  await send("Ask around");
  await says("Waiting");
  const [agents, ...results] = toolResults(chief);
  expect(agents).toBe(
    JSON.stringify([
      {
        id,
        name: "Scout",
      },
    ]),
  );
  expect(results).toHaveLength(5);
  expect(results[0]).toContain("Sent to");
  expect(results[1]).toContain("already wait");
  expect(results[2]).toContain("That is you");
  expect(results[3]).toContain("No agent has that id");
  expect((await rows()).filter(({ role }) => role === "toAgent")).toHaveLength(1);
  expect(calls[id]).toHaveLength(1);

  queue(replies, id).push(answer("First answer"));
  queue(replies, chief).push(answer("Got it"));
  busy.finish(answer("Finished"));
  await says("Got it");
  expect((await rows(id)).map(({ text }) => text)).toEqual([
    "Busy work",
    "Finished",
    "First",
    "First answer",
  ]);
});

test("a messaged agent cannot pass the work on but can set up a routine", async () => {
  const id = await agent();
  queue(replies, id).push(
    contact(chief, "You do it"),
    tool("helper", {
      action: "start",
      name: "nested",
      message: "You do it",
    }),
    tool("save_routine", {
      name: "Daily",
      prompt: "Say hello",
      intervalMinutes: 60,
    }),
    answer("Done here"),
  );
  queue(replies, chief).push(contact(id), answer("Asked"), answer("All done"));
  await send("Go");
  await says("All done");
  const results = toolResults(id);
  expect(results.slice(0, 2).join()).toMatch(/as your normal reply.*Do this part yourself/s);
  expect(results).toHaveLength(3);
  expect(await chats.routines.list(id)).toMatchObject([
    {
      name: "Daily",
      nextAt: expect.any(Number),
    },
  ]);
  expect(calls[chief]).toHaveLength(3);
});

test("emoji and sent final answers are shown and returned as text", async () => {
  const id = await agent();
  queue(replies, id).push(answer("👍"));
  queue(replies, chief).push(contact(id), answer("Asked"), answer("Scout agrees"));
  await send("Go");
  await says("Scout agrees");
  expect((await rows(id)).at(-1)).toMatchObject({
    role: "assistant",
    text: "👍",
    agent: {
      id: chief,
    },
  });
  expect(JSON.stringify(calls[chief]?.at(-1)?.messages)).toContain("👍");

  queue(replies, id).push(
    tool("send_message", {
      text: "Tuesday or Friday",
      options: [
        "Tuesday",
        "Friday",
      ],
    }),
  );
  queue(replies, chief).push(contact(id), answer("Asked again"), answer("Pick a day"));
  await send("Go on");
  await says("Pick a day");
  expect(JSON.stringify(calls[chief]?.at(-1)?.messages)).toContain("Tuesday or Friday");
  const summaries = await chats.list();
  expect((await rows(id)).at(-1)).toHaveProperty("agent.name", "Chief");
  expect(summaries.find((chat) => chat.id === id)?.lastMessage).toBe("Tuesday or Friday");
});

test("stopping all work cancels only the question and leaves the user's own turn alone", async () => {
  const id = await agent();
  const { signal } = await asking(id);
  await chats.stop(chief);
  expect(signal.aborted).toBe(true);
  expect(await chats.get(chief, false)).not.toHaveProperty("waiting");
  await until(async () => (await chats.get(id, false))?.status === "idle");
  expect((await rows(id)).at(-1)?.role).toBe("fromAgent");
  expect(calls[chief]).toHaveLength(2);

  const own = pending(id);
  await send("My own question", id);
  const mine = await own.started;
  queue(replies, chief).push(contact(id), answer("Asked again"));
  await send("Ask again");
  await says("Asked again");
  await chats.stop(chief);
  expect(mine.aborted).toBe(false);
  own.finish(answer("Mine"));
  await says("Mine", id);
  expect(calls[chief]).toHaveLength(4);
});

test("a stopped, failed or removed agent reports no answer", async () => {
  const id = await agent();
  await asking(id);
  queue(replies, chief).push(answer("Scout was stopped"));
  await chats.stop(id);
  await says("Scout was stopped");
  expect(lastInput(chief)).toContain('\\"status\\":\\"failed\\"');

  const busy = pending(id);
  await send("Busy", id);
  await busy.started;
  queue(replies, chief).push(contact(id), answer("Asked"), answer("Scout is gone"));
  await send("Ask again");
  await says("Asked");
  await chats.stop(id);
  await chats.remove(id);
  await says("Scout is gone");
  expect(calls[id]?.length).toBeLessThanOrEqual(3);
});

test("a question that takes too long stops and reports it", async () => {
  const deadline = new AbortController();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const clock = spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
    ms > 3_500_000 ? deadline.signal : timeout(ms),
  );
  try {
    const { signal } = await asking(await agent());
    queue(replies, chief).push(answer("Scout took too long"));
    deadline.abort();
    await says("Scout took too long");
    expect(signal.aborted).toBe(true);
    expect(lastInput(chief)).toContain("out of time");
  } finally {
    clock.mockRestore();
  }
});

test("an open question survives a restart without being asked twice", async () => {
  const id = await agent();
  await asking(id);
  await chats.close();
  queue(replies, id).push(answer("Tuesday"));
  queue(replies, chief).push(answer("Scout says Tuesday."));
  chats = await open();
  await says("Scout says Tuesday.");
  expect((await rows(id)).map(({ role }) => role)).toEqual([
    "fromAgent",
    "assistant",
  ]);
  expect(calls[chief]).toHaveLength(3);
});

test("removing the asking agent stops its open question", async () => {
  const id = await agent();
  const other = await agent("Atlas");
  const held = pending(id);
  queue(replies, other).push(contact(id), answer("Asked"));
  await send("Go", other);
  const signal = await held.started;
  await says("Asked", other);
  expect(await chats.remove(other)).toBe("removed");
  await until(() => signal.aborted);
  await until(async () => (await chats.get(id, false))?.status === "idle");
});
