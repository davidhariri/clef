import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type RunningServer, startServer } from "../../../apps/server/src/index.ts";

const http = globalThis.fetch;
const token = randomUUID();
const interval = 15 * 60_000;
const prompt = "Check the workspace";
const calls: string[] = [];
const alerts: Request[] = [];
let directory: string;
let server: RunningServer;
let chat: string;
let path: string;
let workspace: string;
let hold: Promise<void> | undefined;

async function start(modelId = "ollama/example") {
  server = await startServer({
    dataDirectory: directory,
    host: "127.0.0.1",
    port: 0,
    modelId,
    token,
  });
}

function request(
  route: string,
  method = "GET",
  body?: unknown,
  key: string = randomUUID(),
  installation?: string,
) {
  return http(new URL(route, server.url), {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "idempotency-key": key,
      ...(installation
        ? {
            "x-clef-installation": installation,
          }
        : {}),
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(3000),
  });
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "clef-routines-"));
  calls.length = 0;
  alerts.length = 0;
  hold = undefined;
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (new URL(request.url).pathname === "/v1/notifications") {
      alerts.push(request);
      return new Response(null, {
        status: 204,
      });
    }
    calls.push(await request.text());
    await hold;
    const event = {
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            content: "Checked",
          },
          finish_reason: "stop",
        },
      ],
    };
    return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, {
      headers: {
        "content-type": "text/event-stream",
      },
    });
  }, http);
  await start();
  const { conversations } = await (await request("/v1/conversations")).json();
  chat = `/v1/conversations/${conversations[0].id}`;
  path = `${chat}/routines`;
  workspace = join(directory, "agents", conversations[0].id, "workspace");
});

afterEach(async () => {
  await server.close();
  setSystemTime();
  globalThis.fetch = http;
  await rm(directory, {
    recursive: true,
    force: true,
  });
});

async function list() {
  const result = await request(path);
  expect(result.status).toBe(200);
  return (await result.json()).routines;
}

async function create(script?: string, key: string = randomUUID()) {
  const result = await request(
    path,
    "POST",
    {
      prompt,
      intervalMinutes: 15,
      script,
    },
    key,
  );
  expect(result.status).toBe(200);
  expect(result.headers.get("cache-control")).toBe("no-store");
  return key;
}

async function enable(key: string) {
  const result = await request(`${path}/${key}`, "PATCH", {
    enabled: true,
    confirmScript: true,
  });
  expect(result.status).toBe(200);
  return (await result.json()).routines.find((item: { id: string }) => item.id === key).nextAt;
}

async function status(key: string, value: string, after = 0) {
  for (let attempt = 0; attempt < 400; attempt++) {
    const item = (await list()).find((item: { id: string }) => item.id === key);
    if (item.status === value && item.lastAt > after) return item;
    await Bun.sleep(10);
  }
  throw new Error(`Routine did not reach ${value}`);
}

async function restart(at: number, model?: string) {
  await server.close();
  setSystemTime(at);
  await start(model);
}

test("routines require authentication, explicit opt-in and script confirmation", async () => {
  expect((await http(new URL(path, server.url))).status).toBe(401);
  expect(await list()).toEqual([]);
  for (const invalid of [
    {
      intervalMinutes: 14,
    },
    {
      intervalMinutes: 10081,
    },
    {
      intervalMinutes: 30.5,
    },
    {
      prompt: " ",
    },
    {
      script: "\0",
    },
    {
      script: "x".repeat(4097),
    },
    {
      enabled: true,
    },
  ]) {
    expect(
      (
        await request(path, "POST", {
          prompt,
          intervalMinutes: 15,
          ...invalid,
        })
      ).status,
    ).toBe(400);
  }

  const key = await create("exit 0");
  await create("exit 0", key);
  expect(
    (
      await request(`${path}/${key}`, "PATCH", {
        enabled: true,
      })
    ).status,
  ).toBe(400);
  await restart(Date.now() + 3 * interval);
  expect(await list()).toEqual([
    {
      id: key,
      prompt,
      intervalMinutes: 15,
      script: "exit 0",
      nextAt: null,
    },
  ]);
  const agent = await (
    await request("/v1/conversations", "POST", {
      title: "Other",
    })
  ).json();
  const other = `/v1/conversations/${agent.id}/routines`;
  expect((await (await request(other)).json()).routines).toEqual([]);
  expect((await request(`${other}/${key}`, "DELETE")).status).toBe(404);
  expect(calls).toHaveLength(0);
});

test("one overdue run after restart, durable status and prompt, no preflight output or inherited secrets", async () => {
  const prior = process.env.CLEF_ROUTINE_TEST;
  process.env.CLEF_ROUTINE_TEST = "synthetic";
  try {
    const key = await create(
      'echo private-output; echo private-error >&2; test -z "$CLEF_ROUTINE_TEST" && printf "%s" "$HOME" > checked',
    );
    const first = await enable(key);
    expect(await enable(key)).toBe(first);
    const now = first + 30 * interval;
    await restart(now);
    const done = await status(key, "done");
    expect(done.nextAt).toBe(done.lastAt + interval);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain(`Routine: ${prompt}`);
    expect(calls[0]).not.toContain("private-");
    expect(await readFile(join(workspace, "checked"), "utf8")).toBe(join(directory, "home"));
    const { messages } = await (await request(chat)).json();
    expect(messages.map((item: { text: string }) => item.text)).toEqual([
      `Routine: ${prompt}`,
      "Checked",
    ]);

    await restart(now + 1000);
    expect(await list()).toEqual([
      done,
    ]);
    expect(calls).toHaveLength(1);
    setSystemTime(done.nextAt + 1);
    await enable(key);
    await status(key, "done", done.lastAt);
    expect(calls).toHaveLength(2);
    const [initial, repeated] = calls.map((payload) => JSON.parse(payload));
    expect(repeated.tools).toEqual(initial.tools);
    expect(repeated.messages.slice(0, initial.messages.length)).toEqual(initial.messages);
  } finally {
    if (prior === undefined) delete process.env.CLEF_ROUTINE_TEST;
    else process.env.CLEF_ROUTINE_TEST = prior;
  }
});

test("only the device enabling a routine gets its reply alerts, including after restart", async () => {
  const first = randomUUID();
  const other = randomUUID();
  const key = await create();
  const route = `${path}/${key}`;
  const turnOn = (device: string) =>
    request(
      route,
      "PATCH",
      {
        enabled: true,
      },
      randomUUID(),
      device,
    );

  for (const [installation, handle] of [
    [
      first,
      "a".repeat(86),
    ],
    [
      other,
      "b".repeat(86),
    ],
  ]) {
    expect(
      (
        await request("/v1/notifications", "PUT", {
          installation,
          handle,
        })
      ).status,
    ).toBe(204);
  }
  expect((await turnOn("invalid")).status).toBe(400);
  expect((await turnOn(first)).status).toBe(200);
  expect((await turnOn(other)).status).toBe(200);
  const [item] = await list();
  expect(JSON.stringify(item)).not.toContain(first);
  await restart(item.nextAt + 1);
  await status(key, "done");
  expect(alerts).toHaveLength(1);
  expect(alerts[0]?.headers.get("authorization")).toBe(`Bearer ${"a".repeat(86)}`);
  expect(await alerts[0]?.json()).toEqual({
    conversationId: chat.split("/").at(-1),
  });
  expect(calls.join("")).not.toContain(first);
  expect(JSON.stringify(await list())).not.toContain(first);

  expect(
    (
      await request(route, "PATCH", {
        enabled: false,
      })
    ).status,
  ).toBe(200);
  await restart((await enable(key)) + 1);
  await status(key, "done", item.nextAt + 1);
  expect(calls).toHaveLength(2);
  expect(alerts).toHaveLength(1);
});

test("skip, script failure, excess output and timeout suppress submission", async () => {
  const keys = [];
  let due = 0;
  for (const script of [
    "exit 1",
    "exit 2",
    "printf '%20000s' x",
    "sleep 20",
  ]) {
    const key = await create(script);
    keys.push(key);
    due = await enable(key);
  }
  await restart(due + 100);
  await status(keys[0], "skip");
  await status(keys[1], "scriptError");
  await status(keys[2], "outputLimit");
  await status(keys[3], "timeout");
  expect(calls).toHaveLength(0);
}, 8000);

test("the timer wakes without a client, and shutdown interrupts a script without replaying it", async () => {
  const key = await create("touch started; sleep 20");
  const due = await enable(key);
  await restart(due - 250);
  await Bun.sleep(20);
  expect(existsSync(join(workspace, "started"))).toBe(false);
  setSystemTime(due + 1);
  for (let i = 0; i < 100 && !existsSync(join(workspace, "started")); i++) await Bun.sleep(10);
  expect(existsSync(join(workspace, "started"))).toBe(true);

  await restart(due + 1000);
  expect((await list())[0].status).toBe("interrupted");
  expect(calls).toHaveLength(0);
});

test("busy chat and unavailable model skip the script and never queue a turn", async () => {
  const key = await create("touch unexpected");
  const due = await enable(key);
  const release = Promise.withResolvers<void>();
  hold = release.promise;
  try {
    expect(
      (
        await request(`${chat}/messages`, "POST", {
          text: "Manual",
        })
      ).status,
    ).toBe(202);
    setSystemTime(due + 1);
    await enable(key);
    await status(key, "busy");
  } finally {
    release.resolve();
  }
  while ((await (await request(chat)).json()).status !== "idle") await Bun.sleep(10);
  await restart(due + 2 * interval, "ollama/other");
  await status(key, "unavailable");
  expect(existsSync(join(workspace, "unexpected"))).toBe(false);
  expect(calls).toHaveLength(1);
});

test("pause cancels a preflight, delete survives restart and removing an agent cancels its routines", async () => {
  const key = await create("sleep 20");
  const due = await enable(key);
  await restart(due + 1);
  await status(key, "checking");
  expect(
    (
      await request(`${path}/${key}`, "PATCH", {
        enabled: false,
      })
    ).status,
  ).toBe(200);
  expect((await status(key, "interrupted")).nextAt).toBeNull();
  await enable(key);
  expect((await request(`${path}/${key}`, "DELETE")).status).toBe(200);
  expect(
    (
      await request(
        path,
        "POST",
        {
          prompt,
          intervalMinutes: 15,
        },
        key,
      )
    ).status,
  ).toBe(409);
  await restart(due + 3 * interval);
  expect(await list()).toEqual([]);
  await enable(await create());
  expect((await request(chat, "DELETE")).status).toBe(200);
  await restart(due + 5 * interval);
  expect((await request(path)).status).toBe(404);
  expect(calls).toHaveLength(0);
});
