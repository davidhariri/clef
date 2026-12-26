import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type RunningServer, startServer } from "../../../apps/server/src/index.ts";
import { mockOllama } from "./fixtures/ollama.ts";

const http = globalThis.fetch;
const token = randomUUID();
const interval = 15 * 60_000;
const prompt = "Check the workspace";
const calls: string[] = [];
const responses: object[] = [];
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
  responses.length = 0;
  alerts.length = 0;
  hold = undefined;
  globalThis.fetch = mockOllama(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (new URL(request.url).pathname === "/v1/notifications") {
      alerts.push(request);
      return new Response(null, {
        status: 204,
      });
    }
    const body = await request.text();
    calls.push(body);
    await hold;
    const event = {
      choices: [
        modelResponse(body),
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

function modelResponse(body: string) {
  const next = responses.shift();
  return typeof next === "function" ? next(JSON.parse(body)) : (next ?? answer("Checked"));
}

function answer(content: string, finish_reason = "stop") {
  return {
    index: 0,
    delta: {
      role: "assistant",
      content,
    },
    finish_reason,
  };
}

function tool(name: string, ...args: object[]) {
  return {
    index: 0,
    delta: {
      role: "assistant",
      tool_calls: args.map((args, index) => ({
        index,
        id: randomUUID(),
        type: "function",
        function: {
          name,
          arguments: JSON.stringify(args),
        },
      })),
    },
    finish_reason: "tool_calls",
  };
}

function call(index: number) {
  return JSON.parse(calls.at(index) ?? "null");
}

async function finished() {
  for (let attempt = 0; attempt < 200; attempt++) {
    const result = await (await request(chat)).json();
    if (result.status === "idle" && !result.helpers) return result.messages.at(-1);
    await Bun.sleep(10);
  }
  throw new Error("No completed reply");
}

async function send(text: string, key: string = randomUUID()) {
  expect(
    (
      await request(
        `${chat}/messages`,
        "POST",
        {
          text,
        },
        key,
      )
    ).status,
  ).toBe(202);
  return finished();
}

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

const daily = {
  prompt: "Prepare the morning brief",
  intervalMinutes: 1440,
  dailyTime: "07:15",
};
const timeZone = "America/New_York";

test("daily routines require paired clock and zone; retries cannot change either", async () => {
  for (const body of [
    daily,
    {
      prompt,
      intervalMinutes: 1440,
      timeZone,
    },
    {
      ...daily,
      timeZone,
      intervalMinutes: 60,
    },
    ...[
      "7:15",
      "24:00",
      "07:60",
      "12:00:00",
      715,
    ].map((dailyTime) => ({
      ...daily,
      timeZone,
      dailyTime,
    })),
    ...[
      "",
      null,
      "Unknown/Zone",
      "+05:30",
      "UTC+8",
    ].map((timeZone) => ({
      ...daily,
      timeZone,
    })),
  ])
    expect((await request(path, "POST", body)).status).toBe(400);

  const key = randomUUID();
  const create = (change: object) =>
    request(
      path,
      "POST",
      {
        ...daily,
        timeZone,
        ...change,
      },
      key,
    );
  expect((await create({})).status).toBe(200);
  expect((await create({})).status).toBe(200);
  expect(
    (
      await create({
        timeZone: "UTC",
      })
    ).status,
  ).toBe(409);
  expect(
    (
      await create({
        dailyTime: "07:30",
      })
    ).status,
  ).toBe(409);
  expect(
    (
      await request(`${path}/${key}`, "PATCH", {
        enabled: true,
        timeZone: "UTC",
      })
    ).status,
  ).toBe(400);
  expect(await list()).toEqual([
    {
      id: key,
      ...daily,
      timeZone,
      nextAt: null,
    },
  ]);
  expect(calls).toHaveLength(0);
});

for (const [dailyTime, before, first, second] of [
  [
    "07:15",
    "2027-03-13T12:00Z",
    "2027-03-13T12:15Z",
    "2027-03-14T11:15Z",
  ],
  [
    "02:30",
    "2027-03-14T05:30Z",
    "2027-03-14T07:30Z",
    "2027-03-15T06:30Z",
  ],
  [
    "01:30",
    "2027-11-07T04:00Z",
    "2027-11-07T05:30Z",
    "2027-11-08T06:30Z",
  ],
]) {
  test(`daily ${dailyTime} observes DST without drift or double runs`, async () => {
    const key = randomUUID();
    setSystemTime(Date.parse(before));
    expect(
      (
        await request(
          path,
          "POST",
          {
            ...daily,
            dailyTime,
            timeZone,
          },
          key,
        )
      ).status,
    ).toBe(200);
    expect(await enable(key)).toBe(Date.parse(first));
    await restart(Date.parse(first) + 10_000);
    const done = await status(key, "done");
    expect(done.nextAt).toBe(Date.parse(second));
    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toContain(timeZone);
  });
}

test("a direct draft is paused, reviewable after restart, and binds local time only on confirmed activation", async () => {
  setSystemTime(Date.parse("2027-03-13T12:00Z"));
  const script = "touch checked-by-user";
  const key = randomUUID();
  const text = "Schedule my daily brief at 07:15 local time";
  responses.push(
    tool("draft_routine", {
      ...daily,
      script,
    }),
    answer("Tap Review Routine to enable it."),
  );
  const final = await send(text, key);
  const [item] = await list();
  expect(item).toEqual({
    ...daily,
    id: expect.any(String),
    script,
    nextAt: null,
  });
  expect(final).toMatchObject({
    role: "assistant",
    state: "complete",
    routineId: item.id,
  });
  expect(calls).toHaveLength(2);
  expect(
    call(0)
      .tools.slice(-3)
      .map(
        (tool: {
          function: {
            name: string;
          };
        }) => tool.function.name,
      ),
  ).toEqual([
    "list_routines",
    "draft_routine",
    "send_message",
  ]);
  expect(call(1).tools).toEqual(call(0).tools);
  expect(call(1).messages.slice(0, call(0).messages.length)).toEqual(call(0).messages);
  expect(call(1).messages.at(-1).content).toContain("Review Routine");
  expect(calls[1]).not.toContain(script);

  await restart(Date.now());
  expect(await send(text, key)).toEqual(final);
  expect(calls).toHaveLength(2);
  const nerd = await (await request(`${chat}?nerd=1&tools=paired`)).json();
  expect(nerd.messages).toContainEqual(final);
  expect(JSON.stringify(nerd)).not.toContain(script);
  const activate = (options: object) =>
    request(`${path}/${item.id}`, "PATCH", {
      enabled: true,
      ...options,
    });
  expect(
    (
      await activate({
        timeZone,
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await activate({
        confirmScript: true,
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await activate({
        confirmScript: true,
        timeZone: "bad",
      })
    ).status,
  ).toBe(400);
  expect(await list()).toEqual([
    item,
  ]);
  expect(
    (
      await activate({
        confirmScript: true,
        timeZone,
      })
    ).status,
  ).toBe(200);
  const nextAt = Date.parse("2027-03-13T12:15Z");
  await restart(Date.now());
  expect(await list()).toEqual([
    {
      ...item,
      timeZone,
      nextAt,
    },
  ]);
  expect(existsSync(join(workspace, "checked-by-user"))).toBe(false);
  expect(
    (
      await request(`${path}/${item.id}`, "PATCH", {
        enabled: false,
      })
    ).status,
  ).toBe(200);
  expect(await enable(item.id)).toBe(nextAt);

  responses.push(tool("list_routines", {}));
  expect(await send("What's scheduled?")).not.toHaveProperty("routineId");
  expect(JSON.parse(call(-1).messages.at(-1).content)).toEqual([
    {
      ...daily,
      timeZone: "local",
      hasPreflight: true,
      enabled: true,
      nextAt: new Date(nextAt).toISOString(),
      status: "not run",
    },
  ]);
  expect(calls.join("")).not.toContain(timeZone);
  expect(calls.join("")).not.toContain(script);
  expect(calls).toHaveLength(4);
});

test("list_routines sees only this agent's bounded legacy and daily summaries, no scripts or delivery data", async () => {
  const installation = randomUUID();
  const long = "p".repeat(4096);
  const key = await create("echo private-script; exit 1");
  expect(
    (
      await request(
        `${path}/${key}`,
        "PATCH",
        {
          enabled: true,
          confirmScript: true,
        },
        randomUUID(),
        installation,
      )
    ).status,
  ).toBe(200);
  const agent = await (
    await request("/v1/conversations", "POST", {
      title: "Other",
    })
  ).json();
  const other = `/v1/conversations/${agent.id}/routines`;
  expect(
    (
      await request(other, "POST", {
        prompt: "Foreign prompt",
        intervalMinutes: 60,
      })
    ).status,
  ).toBe(200);
  await restart((await list())[0].nextAt + 1);
  const skipped = await status(key, "skip");
  responses.push(
    tool("draft_routine", {
      ...daily,
      prompt: long,
      timeZone,
    }),
    tool("list_routines", {}),
  );
  const result = await send("Prepare a routine at 07:15 in New York, then list mine.");
  expect(calls).toHaveLength(3);
  expect(result.routineId).toBe((await list())[1].id);
  const items = JSON.parse(call(-1).messages.at(-1).content);
  expect(items).toHaveLength(2);
  expect(items[0]).toEqual({
    prompt,
    intervalMinutes: 15,
    enabled: true,
    hasPreflight: true,
    status: "skip",
    lastAt: new Date(skipped.lastAt).toISOString(),
    nextAt: new Date(skipped.nextAt).toISOString(),
  });
  expect(items[1]).toEqual({
    ...daily,
    prompt: `${long.slice(0, 256)}…`,
    timeZone,
    enabled: false,
    hasPreflight: false,
    status: "not run",
    nextAt: null,
  });
  expect(calls.join("")).not.toMatch(/Foreign prompt|private-script/);
  expect(calls.join("")).not.toContain(installation);
  expect(await (await request(other)).json()).toMatchObject({
    routines: [
      {
        prompt: "Foreign prompt",
      },
    ],
  });
});

test("parallel calls, retries and repeated prompts never duplicate or replace a routine", async () => {
  const args = {
    prompt,
    intervalMinutes: 60,
  };
  responses.push(tool("draft_routine", args, args), tool("draft_routine", daily));
  const final = await send("Draft an hourly check");
  const [item] = await list();
  expect(await list()).toEqual([
    {
      ...args,
      id: final.routineId,
      nextAt: null,
    },
  ]);
  const nextAt = await enable(item.id);
  await restart(Date.now());
  responses.push(
    tool("draft_routine", args),
    answer(
      JSON.stringify({
        routineId: item.id,
      }),
    ),
  );
  expect(await send("Try again")).not.toHaveProperty("routineId");
  expect(await list()).toEqual([
    {
      ...item,
      nextAt,
    },
  ]);
  expect(calls).toHaveLength(5);
});

test("malformed routine arguments and forged IDs cannot create, enable, or link routines", async () => {
  const forged = randomUUID();
  const invalid = [
    {
      agent: "2",
    },
    {
      id: forged,
    },
    {
      routineId: forged,
    },
    {
      enabled: true,
    },
    {
      confirmScript: true,
    },
    {
      prompt: 4,
    },
    {
      prompt: " ",
    },
    {
      script: null,
    },
    {
      script: "\0",
    },
    {
      script: "x".repeat(4097),
    },
    {
      intervalMinutes: "1440",
    },
    {
      intervalMinutes: 30,
    },
    {
      timeZone: "+06:00",
    },
    {
      dailyTime: "12:65",
    },
  ];
  responses.push(
    tool(
      "draft_routine",
      ...invalid.map((values) => ({
        ...daily,
        ...values,
      })),
    ),
    tool("list_routines", {
      agent: "2",
    }),
    answer(
      JSON.stringify({
        routineId: forged,
      }),
    ),
  );
  expect(await send("Please check")).not.toHaveProperty("routineId");
  expect(await list()).toEqual([]);
  expect(call(-1).messages.at(-1).content).toContain("takes no arguments");
  expect(calls).toHaveLength(3);
});

test("background runs cannot use direct chat tools, even via unsolicited calls", async () => {
  const key = await create();
  const due = await enable(key);
  responses.push(
    tool("draft_routine", daily),
    tool("list_routines", {}),
    tool("send_message", {
      text: "Unsolicited update",
    }),
  );
  await restart(due + 1);
  await status(key, "done");
  expect(await list()).toHaveLength(1);
  expect(calls).toHaveLength(4);
  expect(await (await request(chat)).text()).not.toContain("Unsolicited update");
  for (const payload of calls)
    expect(JSON.stringify(JSON.parse(payload).tools)).not.toMatch(
      /list_routines|draft_routine|send_message/,
    );
  expect(call(-1).messages.at(-1).content).toContain("direct requests");
  expect(await finished()).not.toHaveProperty("routineId");
});

test("greetings, helpers and both sides of a consultation have no routine tools", async () => {
  const unsolicited = tool("draft_routine", daily);
  responses.push(unsolicited, answer("Hello"));
  expect(
    (
      await request(`${chat}/greeting`, "POST", {
        utcOffsetMinutes: 0,
      })
    ).status,
  ).toBe(204);
  await finished();
  expect(calls).toHaveLength(2);

  const parallel = (request: { tools?: unknown[] }) =>
    request.tools?.length ? answer("Checking") : unsolicited;
  responses.push(
    tool("delegate", {
      tasks: [
        "Suggest a time",
      ],
    }),
    parallel,
    parallel,
    unsolicited,
    answer("Try the morning"),
  );
  await send("Ask a helper");
  expect(calls).toHaveLength(7);
  const helper = [
    call(3),
    call(4),
  ].find((request) => request.messages.at(-1)?.content === "Suggest a time");
  expect(helper).toBeDefined();
  expect(helper.tools ?? []).toEqual([]);

  const other = await (
    await request("/v1/conversations", "POST", {
      title: "Other",
    })
  ).json();
  responses.push(unsolicited, unsolicited);
  expect(
    (
      await request(`${chat}/consultations`, "POST", {
        targetId: other.id,
        text: "When?",
      })
    ).status,
  ).toBe(202);
  await finished();
  expect(calls).toHaveLength(9);
  for (const index of [
    0,
    1,
    5,
    6,
    7,
    8,
  ])
    expect(call(index).tools ?? []).toEqual([]);
  expect(await list()).toEqual([]);
  expect((await (await request(`/v1/conversations/${other.id}/routines`)).json()).routines).toEqual(
    [],
  );
});

test("only a complete answer to the same user turn gets a draft link", async () => {
  responses.push(tool("draft_routine", daily), answer("Partial", "length"));
  expect(await send("Schedule a morning brief")).not.toHaveProperty("routineId");
  expect(await send("Continue")).not.toHaveProperty("routineId");

  const ready = Promise.withResolvers<void>();
  hold = ready.promise;
  responses.push(
    tool("draft_routine", {
      prompt,
      intervalMinutes: 60,
    }),
  );
  const first = send("Draft an hourly check too");
  try {
    for (let i = 0; i < 200 && calls.length < 4; i++) await Bun.sleep(10);
    expect(calls).toHaveLength(4);
    expect(
      (
        await request(`${chat}/messages`, "POST", {
          text: "Another question",
        })
      ).status,
    ).toBe(202);
  } finally {
    ready.resolve();
  }
  expect(await first).not.toHaveProperty("routineId");
  expect(await list()).toHaveLength(2);
});
