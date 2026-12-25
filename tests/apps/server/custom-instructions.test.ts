import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type RunningServer, startServer } from "../../../apps/server/src/index.ts";

const endpoint = "/v1/custom-instructions";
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
  path = join(directory, "AGENTS.md");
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
  expect(await Bun.file(path).exists()).toBe(false);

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
  const other = join(directory, "other");
  const secret = "not instructions";
  await writeFile(other, secret);
  for (const create of [
    () => symlink(other, path),
    () => symlink("missing", path),
    () => link(other, path),
    () => mkdir(path),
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
    expect(model.messages[0].content).toContain("You are Clef");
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
  expect(snapshot.title).toBe("Question");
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

  const created = await (await request(chats, "POST", {})).json();
  const next = `${chats}/${created.id}`;
  await request("/v1/permissions", "PATCH", {
    internet: true,
  });
  await send(next);
  await completed(next);
  expect(calls[2]).toContain(second);
  expect(calls[2]).toContain("Internet access is on");
  expect(JSON.parse(calls[2] ?? "").tools).toMatchObject([
    {
      function: {
        name: "codemode",
      },
    },
  ]);

  await writeFile(path, "Direct edit");
  await send(next);
  await completed(next);
  expect(calls[3]).toContain("Direct edit");
  expect(calls[3]).not.toContain(second);

  await save("");
  await send(next);
  await completed(next);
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
