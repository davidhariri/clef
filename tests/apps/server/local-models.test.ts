import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type RunningServer, startServer } from "../../../apps/server/src/index.ts";
import type { LocalModel } from "../../../apps/server/src/local-models/index.ts";

const gigabyte = 1024 ** 3;
const token = randomUUID();
const providerKey = randomBytes(32).toString("hex");
const weights = randomBytes(300_000);
const settings = Buffer.from("{}");
const savedKey = process.env.OPENAI_API_KEY;
let directory: string;
let engine: string;
let server: RunningServer | undefined;
let hub: ReturnType<typeof hubServer>;

type Listed = {
  available: boolean;
  models: {
    id: string;
    fits: boolean;
    recommended: boolean;
    state: string;
    downloaded?: number;
    message?: string;
  }[];
};

function hubServer() {
  const state = {
    ranges: [] as (string | null)[],
    cut: 0,
    hold: undefined as Promise<void> | undefined,
    damaged: false,
  };
  const http = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === "/makers/shared/resolve/def456/settings/processor.json")
        return new Response(settings);
      if (!pathname.includes("/resolve/abc123/"))
        return new Response(null, {
          status: 404,
        });
      if (pathname.endsWith("config.json")) return new Response(settings);
      const range = request.headers.get("range");
      state.ranges.push(range);
      await state.hold;
      const start = Number(range?.match(/bytes=(\d+)-/)?.[1] ?? 0);
      const body = state.damaged ? Buffer.alloc(weights.length) : weights;
      const end = state.cut ? start + state.cut : body.length;
      state.cut = 0;
      return new Response(body.subarray(start, end), {
        status: 206,
      });
    },
  });
  return {
    state,
    http,
  };
}

function model(id: string, minimumMemoryGB: number): LocalModel {
  return {
    id,
    name: `Model ${id}`,
    repository: `makers/${id}`,
    revision: "abc123",
    minimumMemoryGB,
    contextWindow: 32_768,
    input: [
      "text",
    ],
    files: [
      {
        name: "config.json",
        size: settings.length,
        sha256: createHash("sha256").update(settings).digest("hex"),
      },
      {
        name: "model.safetensors",
        size: weights.length,
        sha256: createHash("sha256").update(weights).digest("hex"),
      },
      {
        name: "settings/processor.json",
        size: settings.length,
        sha256: createHash("sha256").update(settings).digest("hex"),
        from: {
          repository: "makers/shared",
          revision: "def456",
        },
      },
    ],
  };
}

const models = [
  model("large", 48),
  model("small", 16),
];

beforeEach(async () => {
  delete process.env.OPENAI_API_KEY;
  directory = await mkdtemp(join(tmpdir(), "homeward-local-models-"));
  engine = join(directory, "engine");
  const script = join(import.meta.dir, "fixtures/model-engine.ts");
  await writeFile(engine, `#!/bin/sh\nexec "${process.execPath}" --no-env-file "${script}" "$@"\n`);
  await chmod(engine, 0o700);
  hub = hubServer();
});

afterEach(async () => {
  if (savedKey === undefined) delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY = savedKey;
  await server?.close();
  server = undefined;
  await hub.http.stop(true);
  await rm(directory, {
    recursive: true,
    force: true,
  });
});

async function start(memory = 24, local = true, modelId?: string) {
  await server?.close();
  server = undefined;
  server = await startServer({
    dataDirectory: directory,
    host: "127.0.0.1",
    port: 0,
    token,
    providerKey,
    modelId,
    ...(local && {
      localModels: {
        engine,
        memory: memory * gigabyte,
        models,
        source: `http://127.0.0.1:${hub.http.port}`,
      },
    }),
  });
}

function request(path: string, method = "GET", body?: unknown, bearer = token) {
  if (!server) throw new Error("Not started");
  return fetch(new URL(`/v1/${path}`, server.url), {
    method,
    headers: {
      authorization: `Bearer ${bearer}`,
      "content-type": "application/json",
      "idempotency-key": randomUUID(),
    },
    ...(body !== undefined && {
      body: JSON.stringify(body),
    }),
  });
}

async function list(): Promise<Listed> {
  return (await request("local-models")).json();
}

async function reaches(id: string, state: string) {
  const deadline = Date.now() + 4_000;
  while (Date.now() < deadline) {
    const found = (await list()).models.find((entry) => entry.id === id);
    if (found?.state === state) return found;
    await Bun.sleep(20);
  }
  throw new Error(`${id} did not become ${state}`);
}

async function install(id: string) {
  expect((await request(`local-models/${id}`, "PUT")).status).toBe(204);
  await reaches(id, "installed");
}

async function newAgent(): Promise<string> {
  const created = await (
    await request("conversations", "POST", {
      title: "Helper",
    })
  ).json();
  return created.id;
}

async function say(id: string, text: string) {
  expect(
    (
      await request(`conversations/${id}/messages`, "POST", {
        text,
        utcOffsetMinutes: 0,
      })
    ).status,
  ).toBeLessThan(300);
  const deadline = Date.now() + 4_000;
  while (Date.now() < deadline) {
    const chat = await (await request(`conversations/${id}`)).json();
    const last = chat.messages.at(-1);
    if (chat.status === "idle" && last?.role === "assistant") return last;
    await Bun.sleep(30);
  }
  throw new Error("No reply");
}

async function engineLog() {
  const text = await readFile(join(directory, "engine.log"), "utf8").catch(() => "");
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

test("recommends the best model that fits in memory", async () => {
  await start(24);
  const small = await list();
  expect(small.available).toBe(true);
  expect(
    small.models.map(({ id, fits, recommended }) => [
      id,
      fits,
      recommended,
    ]),
  ).toEqual([
    [
      "large",
      false,
      false,
    ],
    [
      "small",
      true,
      true,
    ],
  ]);
  expect((await request("local-models/large", "PUT")).status).toBe(409);

  await start(64);
  expect((await list()).models.map(({ recommended }) => recommended)).toEqual([
    true,
    false,
  ]);

  await start(8);
  expect((await list()).models.some(({ recommended }) => recommended)).toBe(false);
});

test("offers nothing without the engine and refuses strangers", async () => {
  await start(24, false);
  expect(await list()).toMatchObject({
    available: false,
    models: [],
  });
  expect((await request("local-models/small", "PUT")).status).toBe(404);
  expect((await request("local-models", "GET", undefined, "wrong")).status).toBe(401);
});

test("installs a model that new agents then use", async () => {
  await start();
  await install("small");
  expect(await readdir(join(directory, "models"))).toEqual([
    "small",
  ]);

  const agent = await newAgent();
  expect((await say(agent, "Hello")).text).toBe("Hello from small");
  const chosen = await (await request(`conversations/${agent}/settings`)).json();
  expect(chosen).toMatchObject({
    provider: "local",
    model: "small",
  });
  expect(chosen.models).toContainEqual({
    provider: "local",
    model: "small",
    displayName: "Model small",
    thinkingLevels: [
      "off",
      "medium",
    ],
  });

  await say(agent, "Again");
  const log = await engineLog();
  expect(log.filter(({ started }) => started)).toEqual([
    {
      started: "small",
      context: "32768",
      files: [
        "config.json",
        "model.safetensors",
        "settings",
        "settings/processor.json",
      ],
    },
  ]);
  expect(log.find(({ request }) => request)).toMatchObject({
    effort: "none",
  });
});

test("starts new agents with the chosen model", async () => {
  await start(64, true, "local/small");
  await install("large");
  await install("small");
  const agent = await newAgent();
  expect((await say(agent, "Hello")).text).toBe("Hello from small");
  const { models: offered } = await (await request(`conversations/${agent}/settings`)).json();
  expect(offered.map(({ model }: { model: string }) => model).sort()).toEqual([
    "large",
    "small",
  ]);
});

test("starts the engine again after it stops", async () => {
  await start();
  await install("small");
  const agent = await newAgent();
  await request(`conversations/${agent}/messages`, "POST", {
    text: "crash",
    utcOffsetMinutes: 0,
  });
  const deadline = Date.now() + 4_000;
  while (!(await engineLog()).some(({ request }) => request) && Date.now() < deadline)
    await Bun.sleep(20);
  await request(`conversations/${agent}/stop`, "POST", {});

  const other = await newAgent();
  expect((await say(other, "Hello")).text).toBe("Hello from small");
});

test("continues an interrupted download", async () => {
  hub.state.cut = 100_000;
  await start();
  await install("small");
  expect(hub.state.ranges).toEqual([
    "bytes=0-",
    "bytes=100000-",
  ]);
  expect(await readFile(join(directory, "models/small/model.safetensors"))).toEqual(weights);
});

test("continues a download after the server restarts", async () => {
  await mkdir(join(directory, "models/small.partial"), {
    recursive: true,
  });
  await writeFile(
    join(directory, "models/small.partial/model.safetensors"),
    weights.subarray(0, 50_000),
  );
  await start();
  await reaches("small", "installed");
  expect(hub.state.ranges).toEqual([
    "bytes=50000-",
  ]);
});

test("refuses a damaged download", async () => {
  hub.state.damaged = true;
  await start();
  await request("local-models/small", "PUT");
  expect((await reaches("small", "failed")).message).toBe("The download was damaged. Try again.");

  hub.state.damaged = false;
  await install("small");
});

test("stops offering an installed model that no longer fits in memory", async () => {
  await start();
  await install("small");
  const agent = await newAgent();
  await say(agent, "Hello");
  const before = (await engineLog()).length;

  await start(8);
  expect((await list()).models.find(({ id }) => id === "small")).toMatchObject({
    fits: false,
    state: "installed",
  });
  const { models: offered } = await (await request(`conversations/${agent}/settings`)).json();
  expect(offered.some(({ model }: { model: string }) => model === "small")).toBe(false);
  await request(`conversations/${agent}/messages`, "POST", {
    text: "Again",
    utcOffsetMinutes: 0,
  });
  await Bun.sleep(300);
  expect((await engineLog()).length).toBe(before);

  expect((await request("local-models/small", "DELETE")).status).toBe(204);
  expect(await readdir(join(directory, "models"))).toEqual([]);
});

test("cancels a download and removes an installed model", async () => {
  let open = () => {};
  hub.state.hold = new Promise((resolve) => {
    open = resolve;
  });
  await start();
  await request("local-models/small", "PUT");
  await reaches("small", "installing");
  expect((await request("local-models/small", "DELETE")).status).toBe(204);
  open();
  expect((await reaches("small", "available")).state).toBe("available");
  expect(await readdir(join(directory, "models"))).toEqual([]);

  hub.state.hold = undefined;
  await install("small");
  await request("local-models/small", "DELETE");
  expect(await readdir(join(directory, "models"))).toEqual([]);
  expect((await reaches("small", "available")).state).toBe("available");
});

test("switches between two models one at a time", async () => {
  await start(64);
  await install("large");
  await install("small");
  const first = await newAgent();
  const second = await newAgent();
  await request(`conversations/${second}/settings`, "PATCH", {
    provider: "local",
    model: "small",
  });
  const replies = await Promise.all([
    say(first, "Hello"),
    say(second, "Hello"),
  ]);
  expect(replies.map(({ text }) => text)).toEqual([
    "Hello from large",
    "Hello from small",
  ]);
});
