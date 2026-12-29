import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type RunningServer, startServer } from "../../../apps/server/src/index.ts";
import { mockOllama } from "./fixtures/ollama.ts";

const http = globalThis.fetch;
const token = randomUUID();
const phone = randomUUID();
const mac = randomUUID();
const streams: AbortController[] = [];
const replies: Response[] = [];
const requests: {
  messages: {
    role: string;
    content: string;
  }[];
}[] = [];
let directory: string;
let server: RunningServer;

type Asked = {
  id: string;
  read: string;
  from?: string;
  to?: string;
};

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
  directory = await mkdtemp(join(tmpdir(), "homeward-devices-"));
  streams.length = 0;
  replies.length = 0;
  requests.length = 0;
  server = await start();
  globalThis.fetch = mockOllama(async (input, init) => {
    const request = new Request(input, init);
    if (new URL(request.url).port !== "11434") return http(input, init);
    if (request.url.endsWith("/api/show")) return Response.json({});
    requests.push(await request.json());
    const next = replies.shift();
    if (!next) throw new Error("Unexpected model request");
    return next;
  }, http);
});

afterEach(async () => {
  globalThis.fetch = http;
  for (const stream of streams) stream.abort();
  await server.close();
  await rm(directory, {
    recursive: true,
    force: true,
  });
});

async function call(path: string, method = "GET", body?: object, headers = {}) {
  const response = await http(new URL(`/v1/${path}`, server.url), {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "idempotency-key": randomUUID(),
      ...headers,
    },
    ...(body && {
      body: JSON.stringify(body),
    }),
  });
  const text = await response.text();
  return {
    status: response.status,
    body: text ? JSON.parse(text) : undefined,
  };
}

function allow(
  installation: string,
  capabilities: string[],
  { agent = "1", name = "Pocket", kind = "iPhone" } = {},
) {
  return call(`devices/${installation}/agents/${agent}`, "PUT", {
    name,
    kind,
    capabilities,
  });
}

function answer(installation: string, id: string, body: object) {
  return call(`devices/${installation}/requests/${id}`, "POST", body);
}

async function open(installation: string, received: (asked: Asked) => void | Promise<void>) {
  const stream = new AbortController();
  streams.push(stream);
  const response = await http(new URL(`/v1/devices/${installation}/events`, server.url), {
    headers: {
      authorization: `Bearer ${token}`,
    },
    signal: stream.signal,
  });
  expect(response.status).toBe(200);
  const read = async () => {
    let text = "";
    for await (const chunk of response.body ?? []) {
      text += Buffer.from(chunk).toString();
      const events = text.split("\n\n");
      text = events.pop() ?? "";
      for (const event of events) {
        const data = /^data: (.*)$/m.exec(event)?.[1];
        if (data) await received(JSON.parse(data));
      }
    }
  };
  void read().catch(() => undefined);
  return stream;
}

function response(delta: object, finish: string) {
  const event = JSON.stringify({
    choices: [
      {
        index: 0,
        delta: {
          role: "assistant",
          ...delta,
        },
        finish_reason: finish,
      },
    ],
  });
  return new Response(`data: ${event}\n\ndata: [DONE]\n\n`, {
    headers: {
      "content-type": "text/event-stream",
    },
  });
}

async function ask(args: object, sender?: string, agent = "1") {
  replies.push(
    response(
      {
        tool_calls: [
          {
            index: 0,
            id: randomUUID(),
            type: "function",
            function: {
              name: "use_device",
              arguments: JSON.stringify(args),
            },
          },
        ],
      },
      "tool_calls",
    ),
    response(
      {
        content: "Done",
      },
      "stop",
    ),
  );
  await call(
    `conversations/${agent}/messages`,
    "POST",
    {
      text: "Go",
    },
    sender && {
      "x-homeward-installation": sender.toUpperCase(),
    },
  );
  for (let attempt = 0; attempt < 400; attempt++) {
    const { status } = (await call(`conversations/${agent}`)).body;
    if (!replies.length && status === "idle")
      return requests.at(-1)?.messages.findLast(({ role }) => role === "tool")?.content;
    await Bun.sleep(10);
  }
  throw new Error("The agent did not finish");
}

test("reads from the device that the user writes from", async () => {
  await allow(
    mac,
    [
      "calendar",
    ],
    {
      name: "Desk",
      kind: "Mac",
    },
  );
  await allow(phone, [
    "location",
    "calendar",
  ]);
  const asked: Asked[] = [];
  const statuses: number[] = [];
  await open(mac, () => {
    throw new Error("Wrong device");
  });
  await open(phone, async (request) => {
    asked.push(request);
    const body = {
      data: {
        events: [
          {
            title: "Lunch </tool>",
          },
        ],
      },
    };
    statuses.push((await answer(mac, request.id, body)).status);
    statuses.push((await answer(phone, request.id, body)).status);
    statuses.push((await answer(phone, request.id, body)).status);
  });

  const output = await ask(
    {
      read: "calendar",
      from: "2027-03-01",
      to: "2027-03-02",
    },
    phone,
  );
  expect(output).toContain('"device":"Pocket"');
  expect(output).toContain("Lunch \\u003c/tool\\u003e");
  expect(asked).toEqual([
    {
      id: expect.any(String),
      read: "calendar",
      from: "2027-03-01",
      to: "2027-03-02",
    },
  ]);
  while (statuses.length < 3) await Bun.sleep(5);
  expect(statuses).toEqual([
    404,
    204,
    404,
  ]);

  const prompt = JSON.stringify(requests[0]);
  expect(prompt).toContain("Apple devices now: ");
  expect(prompt).toContain("Desk");
  expect(prompt).not.toContain(phone);
});

test("moves a request to a device that connects later", async () => {
  await allow(phone, [
    "location",
  ]);
  const output = ask({
    read: "location",
  });
  let first: string | undefined;
  const stream = await open(phone, ({ id }) => {
    first = id;
  });
  while (!first) await Bun.sleep(5);
  stream.abort();
  await Bun.sleep(20);
  await open(phone, ({ id }) => {
    expect(id).toBe(first as string);
    void answer(phone, id, {
      data: {
        city: "Lisbon",
      },
    });
  });
  expect(await output).toContain("Lisbon");
});

test("keeps permission with one agent and ends it at once", async () => {
  const other = (
    await call("conversations", "POST", {
      title: "Other",
    })
  ).body.id;
  await allow(phone, [
    "health",
  ]);
  await open(phone, async ({ id }) => {
    await allow(phone, []);
    await answer(phone, id, {
      data: {
        steps: 9000,
      },
    });
  });

  expect(
    await ask(
      {
        read: "health",
      },
      phone,
      other,
    ),
  ).toContain("has not let you read health");
  expect(JSON.stringify(requests)).not.toContain("Apple devices now: ");

  const late = await ask({
    read: "health",
  });
  expect(late).toContain("does not let Homeward read this");
  expect(late).not.toContain("9000");
  expect((await call(`devices/${phone}/agents/1`)).body).toEqual({
    capabilities: [],
  });
});

test("explains problems to the agent", async () => {
  await allow(phone, [
    "health",
  ]);
  await open(phone, ({ id }) => {
    void answer(phone, id, {
      error: "locked",
    });
  });
  expect(
    await ask({
      read: "health",
    }),
  ).toContain("unlock it");
  expect(
    await ask({
      read: "health",
      device: "Watch",
    }),
  ).toContain("Pocket");
  expect(
    await ask({
      read: "health",
      from: "2027-01-01",
      to: "2027-12-01",
    }),
  ).toContain("at most 92 days");
});

test("keeps permissions after a restart and forgets removed devices and agents", async () => {
  const other = (
    await call("conversations", "POST", {
      title: "Other",
    })
  ).body.id;
  await allow(phone, [
    "calendar",
  ]);
  await allow(
    phone,
    [
      "location",
      "location",
    ],
    {
      agent: other,
    },
  );
  await server.close();
  server = await start();
  expect((await call(`devices/${phone}/agents/${other}`)).body.capabilities).toEqual([
    "location",
  ]);

  await call(`conversations/${other}`, "DELETE");
  expect((await call(`devices/${phone}/agents/${other}`)).status).toBe(404);
  expect((await call(`devices/${phone}`, "DELETE")).status).toBe(204);
  expect((await call(`devices/${phone}/agents/1`)).body.capabilities).toEqual([]);
});

test("refuses bad devices", async () => {
  expect(
    (
      await allow(phone, [
        "contacts",
      ])
    ).status,
  ).toBe(400);
  expect(
    (
      await allow(phone, [], {
        name: " ",
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await allow(phone, [], {
        kind: "Fridge",
      })
    ).status,
  ).toBe(400);
  expect((await call(`devices/${phone}/events`, "POST")).status).toBe(405);
  expect((await call("devices/nope/events")).status).toBe(404);
  expect(
    (
      await http(new URL(`/v1/devices/${phone}/events`, server.url), {
        headers: {
          authorization: "Bearer wrong",
        },
      })
    ).status,
  ).toBe(401);
});
