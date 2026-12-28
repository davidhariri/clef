import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as childProcess from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ConversationSnapshot } from "../../../apps/server/src/conversations/index.ts";
import { type RunningServer, startServer } from "../../../apps/server/src/index.ts";
import { mockOllama } from "./fixtures/ollama.ts";
import { ico, pictures } from "./fixtures/pictures.ts";

const http = globalThis.fetch;
const token = randomUUID();
const chat = "/v1/conversations/1";
const link = {
  url: "https://example.org/routes#river",
  title: "The river trail",
  description: "An easy walk near the water.",
};
const rich = {
  options: [
    "Walk",
    "Cycle",
  ],
  links: [
    link,
  ],
};
const requests: {
  messages: {
    role: string;
    content: string;
  }[];
  tools: unknown[];
}[] = [];
const responses: (Response | Promise<Response>)[] = [];
let server: RunningServer;
let directory: string;

function start(providerKey?: string) {
  return startServer({
    dataDirectory: directory,
    providerKey,
    host: "127.0.0.1",
    port: 0,
    modelId: "ollama/example",
    token,
  });
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "homeward-rich-"));
  requests.length = 0;
  responses.length = 0;
  server = await start();
  globalThis.fetch = mockOllama(async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(await new Request(input, init).json());
    const next = responses.shift();
    if (!next) throw new Error("Unexpected model request");
    return next;
  }, http);
});

afterEach(async () => {
  globalThis.fetch = http;
  await server.close();
  await rm(directory, {
    recursive: true,
    force: true,
  });
});

function response(delta: object, finish = "stop") {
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
    usage: {
      prompt_tokens: 100,
      completion_tokens: 10,
    },
  });
  return new Response(`data: ${event}\n\ndata: [DONE]\n\n`, {
    headers: {
      "content-type": "text/event-stream",
    },
  });
}

function answer(content: string, finish = "stop") {
  return response(
    {
      content,
    },
    finish,
  );
}

function tool(args: object, name = "send_message") {
  return response(
    {
      tool_calls: [
        {
          index: 0,
          id: randomUUID(),
          type: "function",
          function: {
            name,
            arguments: JSON.stringify(args),
          },
        },
      ],
    },
    "tool_calls",
  );
}

async function send(path = chat, text = "Choose a route") {
  const result = await http(new URL(`${path}/messages`, server.url), {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "idempotency-key": randomUUID(),
    },
    body: JSON.stringify({
      text,
    }),
  });
  expect(result.status).toBe(202);
}

async function snapshot(query = "", path = chat): Promise<ConversationSnapshot> {
  return (
    await http(new URL(path + query, server.url), {
      headers: {
        authorization: `Bearer ${token}`,
      },
    })
  ).json();
}

async function completed(path = chat) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const result = await snapshot("", path);
    if (
      !responses.length &&
      result.status === "idle" &&
      result.messages.at(-1)?.role === "assistant"
    )
      return result;
    await Bun.sleep(10);
  }
  throw new Error("No completed reply");
}

test("an agent can proactively offer a private form during ordinary setup", async () => {
  await server.close();
  server = await start(randomUUID().replaceAll("-", "").repeat(2));
  const labels = {
    collection: "Weather",
    name: "API key",
  };
  responses.push(
    tool({
      text: "You can store the key privately.",
      secret: labels,
    }),
  );
  await send(chat, "Help me set up the weather service.");
  const result = await completed();

  expect(requests[0]?.tools).toContainEqual(
    expect.objectContaining({
      function: expect.objectContaining({
        name: "send_message",
        description: expect.stringMatching(/proactively/i),
      }),
    }),
  );
  expect(result.messages.at(-1)?.secretRequest).toEqual(labels);
  expect(result.messages).toHaveLength(2);
});

test("a private form shares only its save status with the requesting agent, not the value", async () => {
  const labels = {
    collection: "Work",
    name: "Example token",
  };
  const value = randomUUID();
  const key = randomUUID().replaceAll("-", "").repeat(2);
  const ask = async (path = chat, args: object = labels) => {
    responses.push(
      tool({
        text: "Use the private form.",
        secret: args,
        final: false,
      }),
      answer("Done"),
    );
    await send(path);
    const result = await completed(path);
    const nerd = await snapshot("?nerd=1&tools=paired", path);
    expect(JSON.stringify(nerd)).not.toContain(value);
    expect(JSON.stringify(requests)).not.toContain(value);
    return result.messages.at(-2);
  };

  expect(await ask()).not.toHaveProperty("secretRequest");
  await server.close();
  server = await start(key);
  expect(
    await ask(chat, {
      ...labels,
      value: "invalid",
    }),
  ).not.toHaveProperty("secretRequest");
  expect(await ask()).toMatchObject({
    secretRequest: labels,
  });
  const post = (path: string, body: object) =>
    http(new URL(path, server.url), {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "idempotency-key": randomUUID(),
      },
      body: JSON.stringify(body),
    });
  const form = {
    ...labels,
    value,
    requestedBy: "1",
  };
  expect(
    (
      await post("/v1/secrets", {
        ...form,
        requestedBy: "9999",
      })
    ).status,
  ).toBe(400);
  const saved = await post("/v1/secrets", form);
  expect(saved.status).toBe(200);
  const body = await saved.text();
  expect(body).not.toContain(value);
  expect(body).not.toContain("requestedBy");
  expect((await post("/v1/secrets", form)).status).toBe(409);
  await server.close();
  server = await start(key);
  expect((await snapshot()).messages.at(-2)).toMatchObject({
    secretRequest: labels,
  });
  expect(await ask()).not.toHaveProperty("secretRequest");
  expect(requests.at(-1)?.messages.at(-1)?.content).toContain("Saved through your form");
  const other = await (
    await post("/v1/conversations", {
      title: "Other",
    })
  ).json();
  expect(await ask(`/v1/conversations/${other.id}`)).toMatchObject({
    secretRequest: labels,
  });
  expect(requests.at(-1)?.messages.at(-1)?.content).not.toContain("Saved through your form");
});

test("cards and choices appear mid-turn, and a final message ends the turn", async () => {
  const last = Promise.withResolvers<Response>();
  const update = {
    text: "Two routes so far.",
    ...rich,
    final: false,
  };
  const finish = {
    text: "Walk or cycle?",
    options: rich.options,
  };
  responses.push(tool(update), last.promise);
  await send();
  try {
    for (let i = 0; i < 200 && requests.length < 2; i++) await Bun.sleep(10);
    const active = await snapshot();
    expect(active.status).toBe("responding");
    expect(active.messages.slice(1)).toMatchObject([
      {
        role: "assistant",
        interim: true,
        text: update.text,
        rich,
      },
    ]);
  } finally {
    last.resolve(tool(finish));
  }

  const result = await completed();
  for (let i = 0; i < 100 && (await snapshot()).messages.length < 3; i++) await Bun.sleep(10);
  const settled = await snapshot();
  expect(result.messages[0]).toEqual(settled.messages[0]);
  expect(settled.messages).toHaveLength(3);
  expect(settled.messages[2]).toMatchObject({
    role: "assistant",
    text: finish.text,
    rich: {
      options: rich.options,
    },
  });
  expect(settled.messages[2]).not.toHaveProperty("interim");
  expect(requests).toHaveLength(2);
  await server.close();
  server = await start();
  expect(await snapshot()).toEqual(settled);
  expect(JSON.stringify(await snapshot("?nerd=1&tools=paired"))).not.toContain("send_message");

  responses.push(answer("Good choice"));
  await send(chat, "Walk");
  await completed();
  expect(requests).toHaveLength(3);
  expect(requests[2]?.tools).toEqual(requests[0]?.tools);
  expect(requests[2]?.messages.slice(0, requests[1]?.messages.length)).toEqual(
    requests[1]?.messages,
  );
});

test("a message sent before a final one still gets its own answer", async () => {
  const pending = Promise.withResolvers<Response>();
  responses.push(pending.promise, answer("New answer"));
  await send();
  try {
    for (let i = 0; i < 200 && !requests.length; i++) await Bun.sleep(10);
    await send(chat, "Another question");
  } finally {
    pending.resolve(
      tool({
        text: "Walk or cycle?",
        final: true,
      }),
    );
  }
  const result = await completed();
  expect(result.messages.map((message) => message.text)).toEqual([
    "Choose a route",
    "Walk or cycle?",
    "Another question",
    "New answer",
  ]);
});

test("a final message sent beside other work does not end the turn early", async () => {
  responses.push(
    response(
      {
        tool_calls: [
          {
            text: "Finished",
            final: true,
          },
          {
            text: "Also this",
          },
        ].map((args, index) => ({
          index,
          id: randomUUID(),
          type: "function",
          function: {
            name: "send_message",
            arguments: JSON.stringify(args),
          },
        })),
      },
      "tool_calls",
    ),
    answer("Now finished"),
  );
  await send();
  const { messages } = await completed();
  expect(messages.map((message) => message.text)).toEqual([
    "Choose a route",
    "Finished",
    "Also this",
    "Now finished",
  ]);
  expect(messages[1]).toHaveProperty("interim", true);
});

test("rich replies reject unsafe or excessive input before it reaches the transcript", async () => {
  const choices = (...options: unknown[]) => ({
    options,
  });
  const card = (change: object) => ({
    links: [
      {
        ...link,
        ...change,
      },
    ],
  });
  const invalid = [
    choices("One"),
    choices("One", "One"),
    choices("One", 2),
    choices("A", "B", "C", "D", "E"),
    choices("One", "x".repeat(61)),
    choices("One", " \n"),
    choices("One", "a\u202Eb"),
    choices("One", "a\u200Bb"),
    {
      links: Array(6).fill(link),
    },
    card({
      title: "",
    }),
    card({
      description: " \u200B",
    }),
    ...[
      "javascript:alert(1)",
      "http://example.org",
      "https://127.0.0.1",
      "https://[::1]",
      "https://localhost",
      "https://a.local",
      "https://a.ts.net",
      "https://x@example.org",
      "https://example.org:8443",
      "https://example.org\\@localhost/",
      `https://example.org/${"x".repeat(2048)}`,
    ].map((url) =>
      card({
        url,
      }),
    ),
  ];
  for (const args of invalid) {
    responses.push(
      tool({
        text: "Choose",
        ...args,
      }),
      answer("Plain reply"),
    );
    await send();
    const result = await completed();
    expect(result.messages.at(-1)).not.toHaveProperty("rich");
    expect(requests.at(-1)?.messages.at(-1)?.content).toMatch(
      /\[error\] (?:options must|links must|Link 1 needs)/,
    );
    expect(JSON.stringify(result)).not.toContain('"Choose"');
  }
  expect(JSON.stringify(await snapshot("?nerd=1&tools=paired"))).not.toContain("send_message");
});

function offlineWorker() {
  const exec = childProcess.execFile;
  return spyOn(childProcess, "execFile").mockImplementation((file, args, options, callback) =>
    exec(
      file,
      [
        "--preload",
        "./tests/apps/server/fixtures/pages.ts",
        ...args,
      ],
      options,
      callback,
    ),
  );
}

async function permission(internet: boolean) {
  const response = await http(new URL("/v1/permissions", server.url), {
    method: "PATCH",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      internet,
    }),
  });
  expect(response.status).toBe(200);
}

const host = "news.example.com";

function post(path: string) {
  return http(new URL(path, server.url), {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
    },
  });
}

function read(path: string, authorization = `Bearer ${token}`) {
  return http(new URL(path, server.url), {
    headers: {
      authorization,
    },
  });
}

async function cards(...links: object[]) {
  responses.push(
    tool({
      text: "By the river",
      links,
    }),
  );
  await send();
  return (await completed()).messages.at(-1);
}

test("long or untidy card text is fitted instead of refused, and cards end the turn", async () => {
  const row = await cards(
    {
      ...link,
      title: ` River\u200B\n trail ${"🌐".repeat(60)}`,
      description: "x".repeat(400),
      imageUrl: "not an address",
    },
    link,
  );
  expect(row).not.toHaveProperty("interim");
  const [card, ...others] = row && "rich" in row && row.rich?.links ? row.rich.links : [];
  expect(others).toEqual([]);
  expect(card?.title).toStartWith("River trail 🌐");
  expect(card?.title).toEndWith("🌐…");
  expect(card?.title.length).toBeLessThanOrEqual(80);
  expect(card?.description).toBe(`${"x".repeat(159)}…`);
  expect(card).not.toHaveProperty("imageUrl");
  expect(requests).toHaveLength(1);
});

test("a card takes its picture from the agent or else from the page, and stays without one", async () => {
  const worker = offlineWorker();
  try {
    const page = `https://${host}/product`;
    const offline = await cards({
      ...link,
      url: page,
    });
    expect(offline).toMatchObject({
      rich: {
        links: [
          {
            url: page,
          },
        ],
      },
    });
    expect(JSON.stringify(offline)).not.toContain("picture");
    expect(worker).not.toHaveBeenCalled();

    await permission(true);
    const row = await cards(
      {
        ...link,
        url: page,
      },
      {
        ...link,
        url: `${page}?given`,
        imageUrl: `https://${host}/webp?size=large`,
      },
      {
        ...link,
        url: `${page}?broken`,
        imageUrl: `https://${host}/page`,
      },
      {
        ...link,
        url: `https://${host}/private`,
        imageUrl: `https://${host}/moved-private`,
      },
      {
        ...link,
        url: `https://${host}/missing`,
      },
    );
    const found = (source: string) => ({
      type: "image/webp",
      width: 3,
      height: 2,
      source: `https://${host}/${source}`,
    });
    const shown = row && "rich" in row ? row.rich?.links?.map(({ picture }) => picture) : [];
    expect(shown).toEqual([
      found("png?product"),
      found("webp?size=large"),
      found("png?product"),
      undefined,
      undefined,
    ]);
    expect(worker).toHaveBeenCalledTimes(1);
    responses.push(answer("Done"));
    await send();
    await completed();
    expect(requests.at(-1)?.messages.map(({ content }) => content)).toContainEqual(
      expect.stringContaining("2 of 5 show no picture"),
    );

    await permission(false);
    const path = `${chat}/messages/${row?.id}/pictures/`;
    const result = await read(`${path}0`);
    expect(result.status).toBe(200);
    expect(result.headers.get("content-type")).toBe("image/webp");
    expect(result.headers.get("cache-control")).toContain("no-store");
    expect(await new Bun.Image(await result.arrayBuffer()).metadata()).toMatchObject({
      width: 3,
      height: 2,
      format: "webp",
    });
    expect((await read(`${path}0`, "Bearer other")).status).toBe(401);
    for (const missing of [
      `${path}3`,
      `${path}5`,
      `${chat}/messages/${row?.id}/picture`,
      `${path.replace(chat, "/v1/conversations/2")}0`,
    ])
      expect((await read(missing)).status).toBe(404);
    expect(worker).toHaveBeenCalledTimes(1);
  } finally {
    worker.mockRestore();
  }
});

test("a card from an earlier version still shows its photo", async () => {
  const worker = offlineWorker();
  try {
    const row = await cards({
      ...link,
      imageUrl: `https://${host}/river.jpg`,
    });
    await server.close();
    const store = new DatabaseSync(join(directory, "conversations.sqlite"));
    const tables = store
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map(({ name }) => String(name));
    let changed = 0;
    for (const table of tables)
      for (const { name: column } of store.prepare(`PRAGMA table_info("${table}")`).all())
        changed += Number(
          store
            .prepare(
              `UPDATE "${table}" SET "${column}" = replace("${column}", ',"linkPictures":[null]', '') WHERE typeof("${column}") = 'text' AND "${column}" LIKE '%"linkPictures":[null]%'`,
            )
            .run().changes,
        );
    store.close();
    expect(changed).toBeGreaterThan(0);

    server = await start();
    const saved = (await snapshot()).messages.at(-1);
    expect(saved).toMatchObject({
      rich: {
        links: [
          {
            picture: {
              type: "image/webp",
              source: `https://${host}/river.jpg`,
            },
          },
        ],
      },
    });
    const path = `${chat}/messages/${row?.id}/pictures/0`;
    expect((await read(path)).status).toBe(404);
    expect(worker).not.toHaveBeenCalled();
    await permission(true);
    const result = await read(path);
    expect(result.status).toBe(200);
    expect(result.headers.get("content-type")).toBe("image/webp");
  } finally {
    worker.mockRestore();
  }
});

test("turning off Internet access sends the cards without waiting for their pictures", async () => {
  const worker = offlineWorker();
  try {
    await permission(true);
    responses.push(
      tool({
        text: "By the river",
        links: [
          {
            ...link,
            imageUrl: `https://${host}/slow`,
          },
        ],
      }),
    );
    await send();
    for (let i = 0; i < 100 && !worker.mock.calls.length; i++) await Bun.sleep(10);
    expect(worker).toHaveBeenCalledTimes(1);
    await permission(false);
    const row = (await completed()).messages.at(-1);
    expect(row?.text).toBe("By the river");
    expect(JSON.stringify(row)).not.toContain("picture");
  } finally {
    worker.mockRestore();
  }
});

test("an agent can show just a web picture, which stays in the chat without the web", async () => {
  const worker = offlineWorker();
  try {
    await permission(true);
    for (const [name, type] of Object.entries({
      jpeg: "image/jpeg",
      png: "image/png",
      webp: "image/webp",
      moved: "image/gif",
    })) {
      const source = `https://${host}/${name}?size=large`;
      responses.push(
        tool({
          image: source,
        }),
      );
      await send(chat, "Show me the river");
      const { messages } = await completed();
      const row = messages.at(-1);
      expect(row).toMatchObject({
        text: "",
        picture: {
          type,
          source,
          width: name === "jpeg" ? 1 : 3,
          height: name === "jpeg" ? 1 : 2,
        },
      });

      const result = await read(`${chat}/messages/${row?.id}/picture`);
      expect(result.status).toBe(200);
      expect(result.headers.get("content-type")).toBe(type);
      expect(result.headers.get("x-content-type-options")).toBe("nosniff");
      expect(result.headers.get("cache-control")).toContain("no-store");
      expect(Buffer.from(await result.arrayBuffer()).toString("base64")).toBe(
        pictures[name] ?? pictures.gif,
      );
    }
    expect(worker).toHaveBeenCalledTimes(4);

    await permission(false);
    await server.close();
    server = await start();
    const { messages } = await snapshot();
    const path = `${chat}/messages/${messages.at(-1)?.id}/picture`;
    expect((await read(path)).status).toBe(200);
    expect(worker).toHaveBeenCalledTimes(4);
    expect((await read(path, "Bearer other")).status).toBe(401);
    expect((await post(path)).status).toBe(405);
    expect((await read(`${chat}/messages/${messages[0]?.id}/picture`)).status).toBe(404);
    expect((await read(path.replace(chat, "/v1/conversations/2"))).status).toBe(404);
    expect(JSON.stringify(requests)).not.toContain(pictures.png);

    const { conversations } = await (await read("/v1/conversations")).json();
    expect(conversations[0].lastMessage).toBe("Sent a picture");

    const removed = await http(new URL(chat, server.url), {
      method: "DELETE",
      headers: {
        authorization: `Bearer ${token}`,
      },
    });
    expect(removed.status).toBe(200);
    expect((await read(path)).status).toBe(404);
    const store = new DatabaseSync(join(directory, "pictures.sqlite"));
    expect(store.prepare("SELECT count(*) AS count FROM pictures").get()).toEqual({
      count: 0,
    });
    store.close();
  } finally {
    worker.mockRestore();
  }
});

test("a picture that cannot load is never sent, and the agent learns why", async () => {
  const worker = offlineWorker();
  try {
    const refused = async (path: string, reason: string, from = host) => {
      responses.push(
        tool({
          text: "Here it is",
          image: `https://${from}/${path}`,
        }),
        answer("I could not load it"),
      );
      await send();
      expect(JSON.stringify(await completed())).not.toContain("Here it is");
      expect(requests.at(-1)?.messages.at(-1)?.content).toContain(reason);
    };

    await refused("gif", "Internet access is off");
    expect(worker).not.toHaveBeenCalled();

    await permission(true);
    await refused("gif", "public addresses", "private.example.com");
    await refused("moved-private", "public addresses");
    await refused("huge", "Too large");
    await refused("page", "Not a JPEG, PNG, GIF or WebP");
    await refused("missing", "HTTP 404");
    await refused("gif", "public HTTPS image address", "localhost");
  } finally {
    worker.mockRestore();
  }
});

test("turning off Internet access stops a picture that is still loading", async () => {
  const worker = offlineWorker();
  try {
    await permission(true);
    responses.push(
      tool({
        image: `https://${host}/slow`,
      }),
      answer("Internet access was turned off"),
    );
    await send();
    for (let i = 0; i < 100 && !worker.mock.calls.length; i++) await Bun.sleep(10);
    expect(worker).toHaveBeenCalledTimes(1);
    await permission(false);
    const { messages } = await completed();
    expect(messages.at(-1)?.text).toBe("Internet access was turned off");
    expect(JSON.stringify(messages)).not.toContain("picture");
  } finally {
    worker.mockRestore();
  }
});

test("a site icon loads through the server, only for a site linked in that message", async () => {
  const worker = offlineWorker();
  try {
    responses.push(
      answer(
        "The [river](https://news.example.com/river) is open. [Map](http://plain.example.com/map), [notes](https://bare.example.com/), [home](https://localhost/x).",
      ),
    );
    await send();
    const row = (await completed()).messages.at(-1);
    const icon = (site: string, entry = row?.id) => read(`${chat}/messages/${entry}/icons/${site}`);

    expect((await icon(host)).status).toBe(403);
    expect(worker).not.toHaveBeenCalled();
    await permission(true);

    for (const site of [
      "other.example.com",
      "example.com",
      "localhost",
    ])
      expect((await icon(site)).status).toBe(404);
    expect((await icon(host, (await snapshot()).messages[0]?.id)).status).toBe(404);
    const path = `${chat}/messages/${row?.id}/icons/${host}`;
    expect((await read(path, "Bearer other")).status).toBe(401);
    expect((await read(path.replace(chat, "/v1/conversations/2"))).status).toBe(404);
    expect((await post(path)).status).toBe(405);
    expect(worker).not.toHaveBeenCalled();

    const [listed, again, favicon, missing] = await Promise.all([
      icon(host),
      icon(host),
      icon("plain.example.com"),
      icon("bare.example.com"),
    ]);
    expect(listed.status).toBe(200);
    expect(listed.headers.get("content-type")).toBe("image/png");
    expect(listed.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await new Bun.Image(await listed.arrayBuffer()).metadata()).toMatchObject({
      width: 3,
      height: 2,
    });
    expect(again.status).toBe(200);
    expect(favicon.headers.get("content-type")).toBe("image/x-icon");
    expect(Buffer.from(await favicon.arrayBuffer()).toString("base64")).toBe(ico);
    expect(missing.status).toBe(502);
    expect(worker).toHaveBeenCalledTimes(3);

    expect((await icon(host)).status).toBe(200);
    expect(worker).toHaveBeenCalledTimes(3);
    expect((await icon("bare.example.com")).status).toBe(502);
    expect(worker).toHaveBeenCalledTimes(4);

    await permission(false);
    expect((await icon(host)).status).toBe(403);
  } finally {
    worker.mockRestore();
  }
});
