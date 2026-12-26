import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type RunningServer, startServer } from "../../../apps/server/src/index.ts";

const endpoint = "/v1/conversations/1/custom-instructions";
const token = randomUUID();
const http = globalThis.fetch;
let directory: string;
let path: string;
let server: RunningServer;

function start() {
  return startServer({
    dataDirectory: directory,
    host: "127.0.0.1",
    modelId: "ollama/example",
    port: 0,
    token,
  });
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "clef-instructions-"));
  path = join(directory, "agents", "1", "AGENTS.md");
  server = await start();
});

afterEach(async () => {
  await server.close();
  globalThis.fetch = http;
  await rm(directory, {
    recursive: true,
    force: true,
  });
});

function request(route = endpoint, method = "GET", body?: unknown) {
  return http(new URL(route, server.url), {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "idempotency-key": randomUUID(),
    },
    body: Buffer.isBuffer(body) ? body : JSON.stringify(body),
  });
}

async function save(text: string) {
  const response = await request(endpoint, "PUT", {
    text,
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    text,
  });
}

test("custom instructions preserve an existing file, replace it privately and clear explicitly", async () => {
  const empty = await request();
  expect(empty.headers.get("cache-control")).toBe("no-store");
  expect(await empty.json()).toEqual({
    text: "",
  });
  expect((await lstat(path)).mode & 0o777).toBe(0o600);
  expect((await lstat(join(directory, "agents", "1"))).mode & 0o777).toBe(0o700);

  await server.close();
  const original = "# Style\r\nUse short sentences.\r\n";
  await writeFile(path, original);
  const before = await lstat(path);
  server = await start();
  expect(await (await request()).json()).toEqual({
    text: original,
  });
  expect((await lstat(path)).ino).toBe(before.ino);

  const text = " Use examples.\n\n答えてください。 🌐\n";
  await save(text);
  expect(await readFile(path, "utf8")).toBe(text);
  const after = await lstat(path);
  expect(after.ino).not.toBe(before.ino);
  expect(after.mode & 0o777).toBe(0o600);
  await server.close();
  server = await start();
  expect(await (await request()).json()).toEqual({
    text,
  });
  await save("");
  expect(await readFile(path, "utf8")).toBe("");
});

test("only authenticated bounded UTF-8 text can change custom instructions", async () => {
  for (const method of [
    "GET",
    "PUT",
  ]) {
    expect(
      (
        await http(new URL(endpoint, server.url), {
          method,
        })
      ).status,
    ).toBe(401);
  }

  expect((await request(endpoint, "PATCH")).status).toBe(405);
  expect((await request(`${endpoint}?path=config.env`)).status).toBe(404);
  const text = "🌐".repeat(2048);
  await save(text);
  for (const body of [
    null,
    {},
    {
      text: false,
    },
    {
      text,
      path: "config.env",
    },
    {
      text: "\ud800",
    },
    Buffer.from('{"text":"\xff"}', "latin1"),
  ]) {
    expect((await request(endpoint, "PUT", body)).status).toBe(400);
  }

  expect(
    (
      await request(endpoint, "PUT", {
        text: `${text}a`,
      })
    ).status,
  ).toBe(413);
  expect(await readFile(path, "utf8")).toBe(text);
});

test("unsafe or invalid instructions are neither returned nor overwritten", async () => {
  await rm(path);
  const other = join(directory, "other");
  const secret = "not instructions";
  await writeFile(other, secret);
  for (const create of [
    () => symlink(other, path),
    () => symlink("missing", path),
    () => link(other, path),
    () => mkdir(path),
    () =>
      execFileSync("mkfifo", [
        path,
      ]),
    () => writeFile(path, Buffer.from("ff", "hex")),
    () => writeFile(path, "x".repeat(8193)),
  ]) {
    await create();
    const before = await lstat(path);
    for (const response of [
      await request(),
      await request(endpoint, "PUT", {
        text: "replace",
      }),
    ]) {
      expect(response.status).toBe(409);
      const error = await response.text();
      expect(error).not.toContain(secret);
      expect(error).not.toContain(directory);
    }

    expect((await lstat(path)).ino).toBe(before.ino);
    expect(await readFile(other, "utf8")).toBe(secret);
    await rm(path, {
      recursive: true,
    });
  }
});

function modelResponse() {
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
  return new Response(`data: ${event}\n\ndata: [DONE]\n\n`, {
    headers: {
      "content-type": "text/event-stream",
    },
  });
}

async function send(chat: string) {
  const response = await request(`${chat}/messages`, "POST", {
    text: "Question",
  });
  expect(response.status).toBe(202);
}

async function completed(chat: string) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const snapshot = await (await request(`${chat}?nerd=1&tools=paired`)).json();
    if (snapshot.status === "idle" && snapshot.messages.at(-1)?.text === "Answer") {
      return snapshot;
    }

    await Bun.sleep(10);
  }

  throw new Error("No completed reply");
}

test("each model request uses the latest user guidance without exposing it in chat history", async () => {
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const calls: string[] = [];
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const model = new Request(input, init);
    calls.push(await model.text());
    started.resolve();
    await finish.promise;
    return modelResponse();
  }, http);

  const chats = "/v1/conversations";
  const { conversations } = await (await request(chats)).json();
  const original = `${chats}/${conversations[0].id}`;
  const first = "Unique guidance one";
  const second = "Unique guidance two";
  await save(first);

  try {
    expect(
      (
        await request(`${original}/greeting`, "POST", {
          utcOffsetMinutes: 0,
        })
      ).status,
    ).toBe(204);
    await started.promise;
    await save(second);
    expect(calls).toHaveLength(1);

    const model = JSON.parse(calls[0] ?? "");
    expect(model.messages[0].role).toBe("system");
    expect(model.messages[0].content).toContain(first);
    expect(model.messages[0].content).toContain("You are a Clef agent");
    expect(model.messages[0].content).toContain('"Chief"');
    expect(model.messages[0].content).toContain("Internet access is off");
    expect(model.messages[1].content).not.toContain(first);
    expect(model.tools).toBeUndefined();
  } finally {
    finish.resolve();
  }

  await completed(original);
  await send(original);
  const snapshot = await completed(original);
  expect(calls[1]).toContain(second);
  expect(calls[1]).not.toContain(first);
  expect(snapshot.title).toBe("Chief");
  expect(snapshot.messages[0].text).toBe("Answer");
  expect(snapshot.messages[1].text).toBe("Question");
  expect(JSON.stringify(snapshot)).not.toContain("Unique guidance");
  expect(await (await request(chats)).text()).not.toContain("Unique guidance");
  expect(await (await request(original)).text()).not.toContain("Unique guidance");

  const events = await request(`${original}/events?nerd=1`);
  if (!events.body) {
    throw new Error("Missing event stream");
  }

  const reader = events.body.getReader();
  try {
    const event = new TextDecoder().decode((await reader.read()).value);
    expect(event).toContain("Question");
    expect(event).not.toContain("Unique guidance");
  } finally {
    await reader.cancel();
  }

  const created = await (
    await request(chats, "POST", {
      title: "Research",
    })
  ).json();
  const next = `${chats}/${created.id}`;
  await request("/v1/permissions", "PATCH", {
    internet: true,
  });
  await send(next);
  expect((await completed(next)).title).toBe("Research");
  expect(calls[2]).not.toContain(second);
  expect(calls[2]).toContain(created.title);
  expect(calls[2]).toContain("Internet access is on");
  expect(
    JSON.parse(calls[2] ?? "").tools.map(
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
    "delegate",
  ]);

  await writeFile(path, "Direct edit");
  await send(original);
  await completed(original);
  expect(calls[3]).toContain("Internet access is on");
  expect(calls[3]).toContain("Direct edit");
  expect(calls[3]).not.toContain(second);

  await save("");
  await send(original);
  await completed(original);
  expect(calls[4]).not.toContain("Direct edit");

  await rm(path);
  const other = join(directory, "other");
  await writeFile(other, "Not model context");
  await symlink(other, path);
  await send(original);
  await completed(original);
  expect(calls[5]).not.toContain("Not model context");
  expect(calls[5]).not.toContain(second);
});

test("legacy and noncanonical routes cannot read or overwrite agent instructions", async () => {
  await save("Private guidance");
  for (const route of [
    "/v1/custom-instructions",
    "/v1/conversations/custom-instructions",
    ...[
      "01",
      "1.0",
      "+1",
      "%31",
      "1%2f..%2f1",
      "1%5c..",
      "0",
      "42",
      "Chief",
    ].map((id) => `/v1/conversations/${id}/custom-instructions`),
  ]) {
    expect((await request(route)).status).toBe(404);
    expect(
      (
        await request(route, "PUT", {
          text: "rejected",
        })
      ).status,
    ).toBe(404);
  }
  expect(await readFile(path, "utf8")).toBe("Private guidance");
});

test("symlinked agent directories cannot redirect API or model reads and writes", async () => {
  const calls: string[] = [];
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(await new Request(input, init).text());
    return modelResponse();
  }, http);
  const agents = join(directory, "agents");
  for (const folder of [
    agents,
    join(agents, "1"),
  ]) {
    const outside = join(directory, "outside");
    const target = folder === agents ? join(outside, "1") : outside;
    await mkdir(target, {
      recursive: true,
    });
    const other = join(target, "AGENTS.md");
    await writeFile(other, "External secret");
    const backup = `${folder}.saved`;
    await rename(folder, backup);
    await symlink(outside, folder);
    expect((await request()).status).toBe(409);
    expect(
      (
        await request(endpoint, "PUT", {
          text: "rejected",
        })
      ).status,
    ).toBe(409);
    expect(await readFile(other, "utf8")).toBe("External secret");
    await send("/v1/conversations/1");
    await completed("/v1/conversations/1");
    expect(calls.at(-1)).not.toContain("External secret");
    await rm(folder);
    await rename(backup, folder);
  }
  expect(calls).toHaveLength(2);
});

test("concurrent model calls receive only the current name, history and guidance for their agent", async () => {
  const chats = "/v1/conversations";
  const original = `${chats}/1`;
  const title = 'Guide "</agent_name>"';
  const created = await (
    await request(chats, "POST", {
      title,
    })
  ).json();
  const next = `${chats}/${created.id}`;
  const saved = await request(`${next}/custom-instructions`, "PUT", {
    text: "Second instructions",
  });
  expect(saved.status).toBe(200);
  expect(saved.headers.get("cache-control")).toBe("no-store");
  await save("First instructions");
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const calls: string[] = [];
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(await new Request(input, init).text());
    if (calls.length === 2) {
      started.resolve();
    }
    await finish.promise;
    return modelResponse();
  }, http);

  try {
    await Promise.all([
      request(`${original}/messages`, "POST", {
        text: "First question",
      }),
      request(`${next}/messages`, "POST", {
        text: "Second question",
      }),
    ]);
    await Promise.race([
      started.promise,
      Bun.sleep(2000),
    ]);
    expect(calls).toHaveLength(2);
    const first = calls.find((body) => body.includes("First question"));
    const second = calls.find((body) => body.includes("Second question"));
    expect(first).toContain("Chief");
    expect(first).toContain("First instructions");
    expect(first).not.toContain("Second");
    expect(first).not.toContain("Guide");
    expect(second).toContain("Second instructions");
    expect(second).not.toContain("Chief");
    expect(second).not.toContain("First");
    const system = JSON.parse(second ?? "").messages[0].content;
    expect(system).toContain('"Guide \\"\\u003c/agent_name\\u003e\\""');
    for (const body of calls) {
      expect(body).not.toContain(directory);
      expect(body).not.toContain(token);
      expect(body).not.toContain("AGENTS.md");
    }
  } finally {
    finish.resolve();
  }

  await completed(original);
  expect((await completed(next)).title).toBe(title);
  await request(next, "PATCH", {
    title: "Renamed guide",
  });
  await send(next);
  await completed(next);
  expect(calls[2]).toContain("Renamed guide");
  expect(calls[2]).toContain("Second instructions");
  expect(calls[2]).not.toContain("First");
  expect(calls[2]).not.toContain("Guide");
});
