import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type RunningServer, startServer } from "../../../apps/server/src/index.ts";
import { mockOllama } from "./fixtures/ollama.ts";

const http = globalThis.fetch;
const token = randomUUID();
const providerKey = randomBytes(32).toString("hex");
const claudeKey = `sk-ant-api03-${randomUUID()}`;
const geminiKey = `AQ.${randomUUID()}`;
const claude = "/v1/providers/anthropic";
const gemini = "/v1/providers/google";
const savedKey = process.env.OPENAI_API_KEY;
let directory: string;
let server: RunningServer | undefined;

beforeEach(async () => {
  delete process.env.OPENAI_API_KEY;
  directory = await mkdtemp(join(tmpdir(), "homeward-provider-keys-"));
});

afterEach(async () => {
  setSystemTime();
  globalThis.fetch = http;
  if (savedKey === undefined) delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY = savedKey;
  await server?.close();
  server = undefined;
  await rm(directory, {
    recursive: true,
    force: true,
  });
});

async function start(secret: string | undefined = providerKey, modelId = "ollama/example") {
  await server?.close();
  server = undefined;
  server = await startServer({
    dataDirectory: directory,
    host: "127.0.0.1",
    port: 0,
    modelId,
    additionalModelIds: [],
    token,
    providerKey: secret,
  });
}

function request(path: string, method = "GET", body?: unknown, bearer = token) {
  if (!server) throw new Error("Not started");
  return http(new URL(path, server.url), {
    method,
    headers: {
      authorization: `Bearer ${bearer}`,
      "content-type": "application/json",
      "idempotency-key": randomUUID(),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(3000),
  });
}

function connect(path: string, key: unknown) {
  return request(path, "PUT", {
    key,
  });
}

function mockProviders() {
  const mock = {
    claude: [
      "claude-opus-5-6",
      "claude-sonnet-5-6",
      "claude-unknown",
    ],
    status: 200,
    catalogs: 0,
    calls: [] as Request[],
  };

  function catalog(req: Request, body: object) {
    mock.catalogs++;
    const key = req.headers.get("x-api-key") ?? req.headers.get("x-goog-api-key");
    if (key !== claudeKey && key !== geminiKey)
      return new Response(null, {
        status: 401,
      });
    return Response.json(body, {
      status: mock.status,
    });
  }

  globalThis.fetch = mockOllama(async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    expect(req.url).not.toContain(geminiKey);
    if (url.port === "11434") return Response.json({});
    if (url.href.startsWith("https://api.anthropic.com/v1/models"))
      return catalog(req, {
        data: mock.claude.map((id) => ({
          id,
          display_name: `Named ${id}`,
        })),
      });
    if (url.href.startsWith("https://generativelanguage.googleapis.com/v1beta/models?"))
      return catalog(req, {
        models: [
          {
            name: "models/gemini-4-neon",
            displayName: "Gemini 4 Neon",
            supportedGenerationMethods: [
              "generateContent",
            ],
          },
          {
            name: "models/gemini-robotics-er-2-preview",
            supportedGenerationMethods: [
              "generateContent",
            ],
          },
          {
            name: "models/gemini-4-argon",
            supportedGenerationMethods: [
              "embedContent",
            ],
          },
        ],
      });

    mock.calls.push(req);
    return new Response(`Rejected ${req.headers.get("x-api-key")}`, {
      status: 400,
    });
  }, http);
  return mock;
}

async function status(path: string) {
  return (await (await request(path)).json()).status;
}

async function settings() {
  return (await request("/v1/conversations/1/settings")).json();
}

async function choose(provider: string, model: string) {
  return (
    await request("/v1/conversations/1/settings", "PATCH", {
      provider,
      model,
    })
  ).status;
}

test("provider keys need the server token and an encryption key", async () => {
  mockProviders();
  await start("");
  for (const path of [
    claude,
    gemini,
  ]) {
    for (const method of [
      "GET",
      "PUT",
      "DELETE",
    ])
      expect((await request(path, method, undefined, "wrong")).status).toBe(401);
    expect(await status(path)).toBe("unavailable");
    expect((await connect(path, claudeKey)).status).toBe(409);
  }
});

test("only a key that the provider accepts is saved", async () => {
  const mock = mockProviders();
  await start();
  for (const key of [
    undefined,
    7,
    "",
    "short",
    `${claudeKey}\n${claudeKey}`,
    `sk-ant-oat01-${randomUUID()}`,
  ])
    expect((await connect(claude, key)).status).toBe(400);
  expect(mock.catalogs).toBe(0);

  expect((await connect(claude, `sk-ant-api03-wrong-${randomUUID()}`)).status).toBe(400);
  mock.status = 503;
  expect((await connect(claude, claudeKey)).status).toBe(502);
  mock.status = 200;
  mock.claude = [
    "claude-unknown",
  ];
  expect((await connect(claude, claudeKey)).status).toBe(422);
  expect(await status(claude)).toBe("disconnected");
  expect((await request(claude, "POST", {})).status).toBe(405);
});

test("saved keys offer their models, stay encrypted and survive a restart", async () => {
  const mock = mockProviders();
  await start();
  const saved = await connect(claude, ` ${claudeKey} `);
  expect(saved.headers.get("cache-control")).toBe("no-store");
  expect(await saved.json()).toEqual({
    status: "connected",
  });
  expect((await connect(gemini, geminiKey)).status).toBe(200);
  await start();
  expect(await status(claude)).toBe("connected");
  expect(await status(gemini)).toBe("connected");

  const { models, provider } = await settings();
  expect(provider).toBe("ollama");
  expect(models.slice(1)).toMatchObject([
    {
      provider: "anthropic",
      model: "claude-opus-5-6",
      displayName: "Named claude-opus-5-6",
    },
    {
      provider: "anthropic",
      model: "claude-sonnet-5-6",
    },
    {
      provider: "google",
      model: "gemini-4-neon",
      displayName: "Gemini 4 Neon",
    },
  ]);
  expect(models).toHaveLength(4);

  for (const file of await readdir(directory)) {
    if (!file.includes(".sqlite")) continue;
    const data = await readFile(join(directory, file));
    for (const secret of [
      claudeKey,
      geminiKey,
    ])
      expect(data.includes(secret)).toBe(false);
  }

  mock.claude = [
    "claude-sonnet-5-6",
  ];
  setSystemTime(new Date(Date.now() + 301_000));
  expect((await settings()).models).toHaveLength(3);
});

test("a Claude agent uses the saved key and stops working when it is removed", async () => {
  const mock = mockProviders();
  await start();
  await connect(claude, claudeKey);
  expect(await choose("anthropic", "claude-unknown")).toBe(400);
  expect(await choose("anthropic", "claude-opus-5-6")).toBe(200);

  const messages = "/v1/conversations/1/messages";
  expect(
    (
      await request(messages, "POST", {
        text: "Hello",
      })
    ).status,
  ).toBe(202);
  for (let i = 0; i < 200 && !mock.calls.length; i++) await Bun.sleep(10);
  const call = mock.calls[0];
  expect(call?.url).toStartWith("https://api.anthropic.com/v1/messages");
  expect(call?.headers.get("x-api-key")).toBe(claudeKey);
  expect(call?.headers.get("authorization")).toBeNull();
  expect(call?.headers.get("user-agent")).not.toContain("claude-cli");
  const payload = await call?.json();
  expect(payload.model).toBe("claude-opus-5-6");
  expect(payload.thinking?.type).not.toBe("disabled");

  let idle = false;
  for (let i = 0; i < 200 && !idle; i++) {
    await Bun.sleep(10);
    const text = await (await request("/v1/conversations/1?nerd=1")).text();
    expect(text).not.toContain(claudeKey);
    idle = JSON.parse(text).status === "idle";
  }
  expect(idle).toBe(true);

  expect(await (await request(claude, "DELETE")).json()).toEqual({
    status: "disconnected",
  });
  expect((await settings()).models).toHaveLength(1);
  expect(
    (
      await request(messages, "POST", {
        text: "No fallback",
      })
    ).status,
  ).toBe(409);
  await start();
  expect(await status(claude)).toBe("disconnected");
});

test("a different encryption key asks for provider keys again", async () => {
  mockProviders();
  await start();
  await connect(gemini, geminiKey);
  await start(randomBytes(32).toString("hex"));
  expect(await status(gemini)).toBe("disconnected");
  expect((await connect(gemini, geminiKey)).status).toBe(200);
});

test("provider keys work beside an OpenAI API key in the environment", async () => {
  mockProviders();
  process.env.OPENAI_API_KEY = randomUUID();
  await start(providerKey, "gpt-5.2");
  expect((await connect(claude, claudeKey)).status).toBe(200);
  const { models } = await settings();
  expect(models.map(({ provider }: { provider: string }) => provider)).toEqual([
    "openai",
    "anthropic",
    "anthropic",
  ]);
});

test("new agents start with a keyed model when the default is unavailable", async () => {
  mockProviders();
  await start(providerKey, "gpt-5.2");
  await connect(claude, claudeKey);
  const agent = await (
    await request("/v1/conversations", "POST", {
      title: "Garden",
    })
  ).json();
  expect(await (await request(`/v1/conversations/${agent.id}/settings`)).json()).toMatchObject({
    provider: "anthropic",
    model: "claude-sonnet-5-6",
  });
});
