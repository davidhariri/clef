import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { type RunningServer, startServer } from "../../../apps/server/src/index.ts";
import { mockOllama } from "./fixtures/ollama.ts";

const http = globalThis.fetch;
const token = randomUUID();
const providerKey = randomBytes(32).toString("hex");
const issuer = "https://auth.openai.com";
const provider = "/v1/providers/openai";
const clientId = `oaiapp_${randomUUID()}`;
const code = randomUUID();
const email = "user@example.org";
const key = await generateKeyPair("RS256");
const jwk = await exportJWK(key.publicKey);
const model = "gpt-5.2";
const savedKey = process.env.OPENAI_API_KEY;
let directory: string;
let server: RunningServer | undefined;

beforeEach(async () => {
  delete process.env.OPENAI_API_KEY;
  directory = await mkdtemp(join(tmpdir(), "homeward-providers-"));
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

async function start(
  secret: string | undefined = providerKey,
  additionalModelIds: string[] = [],
  modelId = "ollama/example",
) {
  await server?.close();
  server = undefined;
  server = await startServer({
    dataDirectory: directory,
    host: "127.0.0.1",
    port: 0,
    modelId,
    additionalModelIds,
    token,
    providerKey: secret,
  });
}

function request(path = provider, method = "GET", body?: unknown, bearer = token) {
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

async function begin() {
  const response = await request(`${provider}/sign-in`, "POST", {
    port: 55123,
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  const url = new URL((await response.json()).url);
  expect(url.origin + url.pathname).toBe(`${issuer}/api/accounts/authorize`);
  expect(url.searchParams.get("agent_name_hint")).toBe("Homeward");
  expect(url.searchParams.get("redirect_uri")).toBe("http://127.0.0.1:55123/auth/callback");
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  expect(url.searchParams.has("code_verifier")).toBe(false);
  return url.searchParams;
}

function finish(query: URLSearchParams) {
  return request(`${provider}/callback`, "POST", {
    code,
    state: query.get("state"),
    clientId,
  });
}

async function isHelper(call: Request) {
  return (await call.clone().text()).includes("You are a helper working");
}

function openAI(query: URLSearchParams, outputs: object[] = []) {
  const calls: Request[] = [];
  const mock = {
    access: randomUUID(),
    refresh: randomUUID(),
    requests: 0,
    renewals: 0,
    calls,
    scope: "openid chatgpt.tokens.use.direct",
    nonce: query.get("nonce"),
    audience: clientId,
    expires: 3600,
    revoked: true,
    available: true,
    catalogs: 0,
    cached: 0,
    slug: model,
    offline: false,
    wait: Promise.resolve(),
    helper: undefined as Promise<object> | undefined,
  };

  async function inference(req: Request) {
    calls.push(req);
    if (mock.helper && (await isHelper(req))) return modelOutput(await mock.helper);
    if (outputs.length) return modelOutput(outputs.shift());
    return new Response(
      `data: {"type":"response.completed","response":{"id":"r","status":"completed","output":[],"usage":{"input_tokens":2048,"input_tokens_details":{"cached_tokens":${mock.cached},"cache_write_tokens":256},"output_tokens":5}}}\n\n`,
      {
        headers: {
          "content-type": "text/event-stream",
        },
      },
    );
  }

  async function exchange(req: Request) {
    const form = new URLSearchParams(await req.text());
    expect(form.get("client_id")).toBe(clientId);
    mock.requests++;
    if (form.get("grant_type") === "refresh_token") {
      mock.renewals++;
      expect(form.get("refresh_token")).toBe(mock.refresh);
      mock.refresh = randomUUID();
      mock.access = randomUUID();
      mock.expires = 3600;
    } else {
      expect(form.get("code")).toBe(code);
      expect(form.get("redirect_uri")).toBe(query.get("redirect_uri"));
      expect(
        createHash("sha256")
          .update(form.get("code_verifier") ?? "")
          .digest("base64url"),
      ).toBe(query.get("code_challenge"));
    }
    const id = await new SignJWT({
      nonce: mock.nonce,
      email,
    })
      .setProtectedHeader({
        alg: "RS256",
      })
      .setIssuer(issuer)
      .setSubject("synthetic")
      .setAudience(mock.audience)
      .setExpirationTime("5m")
      .sign(key.privateKey);
    return Response.json({
      id_token: id,
      access_token: mock.access,
      refresh_token: mock.refresh,
      scope: mock.scope,
      expires_in: mock.expires,
      token_type: "Bearer",
    });
  }

  globalThis.fetch = mockOllama(async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    switch (req.url) {
      case `${issuer}/api/accounts/oauth/token`:
        return exchange(req);
      case `${issuer}/.well-known/jwks.json`:
        return Response.json({
          keys: [
            jwk,
          ],
        });
      case `${issuer}/api/accounts/oauth/revoke`: {
        const form = new URLSearchParams(await req.text());
        expect(form.get("token")).toBe(mock.refresh);
        expect(form.get("client_id")).toBe(clientId);
        return new Response(null, {
          status: mock.revoked ? 200 : 400,
        });
      }
      case "https://api.openai.com/v1/models":
        expect(req.headers.get("authorization")).toBe(`Bearer ${mock.access}`);
        mock.catalogs++;
        await mock.wait;
        if (mock.offline)
          return new Response(null, {
            status: 503,
          });
        return Response.json({
          models: [
            {
              slug: "unknown",
              visibility: "list",
            },
            {
              slug: "gpt-4o",
              visibility: "hide",
            },
            {
              slug: mock.slug,
              visibility: mock.available ? "list" : "hide",
              display_name: "Test model",
            },
          ],
        });
      case "https://api.openai.com/v1/responses":
        return inference(req);
      case "http://127.0.0.1:11434/api/show":
        return Response.json({});
      default:
        throw new Error("Unexpected provider request");
    }
  }, http);
  return mock;
}

test("provider controls require the server token and cannot replace an environment key", async () => {
  await expect(start(token)).rejects.toThrow("separate HOMEWARD_PROVIDER_KEY");
  await expect(start("invalid")).rejects.toThrow("32 hex-encoded bytes");
  await start("");
  for (const [path, method] of [
    [
      provider,
      "GET",
    ],
    [
      provider,
      "DELETE",
    ],
    [
      `${provider}/sign-in`,
      "POST",
    ],
    [
      `${provider}/callback`,
      "POST",
    ],
  ]) {
    expect((await request(path, method, undefined, "wrong")).status).toBe(401);
  }
  expect(await (await request()).json()).toEqual({
    status: "unavailable",
  });
  expect(
    (
      await request(`${provider}/sign-in`, "POST", {
        port: 1234,
      })
    ).status,
  ).toBe(409);
  process.env.OPENAI_API_KEY = randomUUID();
  await start();
  expect(await (await request()).json()).toEqual({
    status: "serverManaged",
  });
  expect((await request(provider, "DELETE")).status).toBe(409);
  expect(
    (
      await request(`${provider}/sign-in`, "POST", {
        port: 1234,
      })
    ).status,
  ).toBe(409);
});

test("only one current, verified sign-in with plan access can publish available models", async () => {
  await start();
  for (const port of [
    0,
    80,
    65536,
    4000.5,
    "1234",
    "localhost",
  ]) {
    expect(
      (
        await request(`${provider}/sign-in`, "POST", {
          port,
        })
      ).status,
    ).toBe(400);
  }
  const previous = await begin();
  const query = await begin();
  expect(query.get("state")).not.toBe(previous.get("state"));
  const first = openAI(query);
  const invalidClient = await request(`${provider}/callback`, "POST", {
    code,
    state: query.get("state"),
    clientId: "dynamic_agent_client",
  });
  expect(invalidClient.status).toBe(400);
  expect(first.requests).toBe(0);
  const attempt = await begin();
  const mismatch = openAI(attempt);
  expect((await finish(previous)).status).toBe(400);
  expect(mismatch.requests).toBe(0);
  mismatch.nonce = "wrong";
  expect((await finish(attempt)).status).toBe(502);
  expect((await finish(attempt)).status).toBe(400);
  const second = await begin();
  openAI(second).audience = "wrong";
  expect((await finish(second)).status).toBe(502);
  const denied = await begin();
  openAI(denied).scope = "openid";
  expect((await finish(denied)).status).toBe(403);
  const empty = await begin();
  openAI(empty).available = false;
  expect((await finish(empty)).status).toBe(422);
  expect(await (await request()).json()).toEqual({
    status: "disconnected",
  });
});

async function useModel() {
  const {
    conversations: [{ id }],
  } = await (await request("/v1/conversations")).json();
  const path = `/v1/conversations/${id}`;
  const settings = await (await request(`${path}/settings`)).json();
  expect(settings.provider).toBe("ollama");
  expect(settings.models).toHaveLength(2);
  expect(settings.models[1]).toMatchObject({
    provider: "openai",
    model,
    displayName: "Test model",
  });
  expect(
    (
      await request(`${path}/settings`, "PATCH", {
        provider: "openai",
        model: "gpt-4o",
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await request(`${path}/settings`, "PATCH", {
        provider: "openai",
        model,
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await request("/v1/conversations/1/settings", "PATCH", {
        internet: true,
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await request(`${path}/messages`, "POST", {
        text: "Hello",
      })
    ).status,
  ).toBe(202);
  return path;
}

test("new agents start with a plan model when the default is not in the plan", async () => {
  await start(providerKey, [], "gpt-4.1-mini");
  const query = await begin();
  openAI(query);
  expect((await finish(query)).status).toBe(200);

  const agent = await (
    await request("/v1/conversations", "POST", {
      title: "Garden",
    })
  ).json();
  expect(await (await request(`/v1/conversations/${agent.id}/settings`)).json()).toMatchObject({
    provider: "openai",
    model,
  });
});

test("the encrypted Pi credential survives restart, rotates and disconnects without fallback", async () => {
  await start();
  const query = await begin();
  const mock = openAI(query);
  mock.expires = 60;
  const connected = {
    status: "connected",
    email,
  };
  expect(await (await finish(query)).json()).toEqual(connected);
  expect((await finish(query)).status).toBe(409);
  expect(
    (
      await request(`${provider}/sign-in`, "POST", {
        port: 1234,
      })
    ).status,
  ).toBe(409);
  const secrets = [
    mock.refresh,
    mock.access,
    providerKey,
    clientId,
    email,
  ];
  await expect(start(randomBytes(32).toString("hex"))).rejects.toThrow("HOMEWARD_PROVIDER_KEY");
  await start();
  expect(await (await request()).json()).toEqual(connected);
  const path = await useModel();
  for (let i = 0; i < 120 && !mock.calls.length; i++) await Bun.sleep(10);
  expect(mock.renewals).toBe(1);
  expect(mock.calls.length).toBe(1);
  const call = mock.calls[0];
  expect(call?.headers.get("authorization")).toBe(`Bearer ${mock.access}`);
  const payload = await call?.json();
  expect(payload).toMatchObject({
    model,
    stream: true,
    store: false,
  });
  expect(payload).not.toHaveProperty("max_output_tokens");
  expect(payload).not.toHaveProperty("tools");
  expect(payload.input[0].type).toBe("additional_tools");
  expect(JSON.stringify(payload)).not.toContain(mock.access);
  await start();
  for (const file of await readdir(directory)) {
    if (!file.endsWith(".sqlite")) continue;
    const data = await readFile(join(directory, file));
    for (const secret of [
      ...secrets,
      mock.refresh,
      mock.access,
    ])
      expect(data.includes(secret)).toBe(false);
  }
  expect(await (await request()).json()).toEqual(connected);
  expect(await (await request(provider, "DELETE")).json()).toEqual({
    status: "disconnected",
    revoked: true,
  });
  await start();
  expect(await (await request()).json()).toEqual({
    status: "disconnected",
  });
  expect(
    (
      await request(`${path}/messages`, "POST", {
        text: "No fallback",
      })
    ).status,
  ).toBe(409);
  expect((await (await request(`${path}/settings`)).json()).models).toHaveLength(1);
  expect((await begin()).get("ext_agent_host_id")).toBe(query.get("ext_agent_host_id"));
});

async function settingsPath() {
  const {
    conversations: [{ id }],
  } = await (await request("/v1/conversations")).json();
  return `/v1/conversations/${id}/settings`;
}

test("a signed-in ChatGPT agent cannot generate an image even when the server lists an image model", async () => {
  const image = "gpt-image-2.6-flare";
  await start(providerKey, [
    image,
  ]);
  const query = await begin();
  const mock = openAI(query);
  expect((await finish(query)).status).toBe(200);

  const path = await settingsPath();
  const selection = await request(path, "PATCH", {
    provider: "openai",
    model,
  });
  expect(selection.status).toBe(200);
  expect((await selection.json()).imageModel).toBeUndefined();
  const response = await request(path.replace("/settings", "/images"), "POST", {
    prompt: "A square",
    model: image,
    confirmCost: true,
  });
  expect(response.status).toBe(409);
  expect(mock.calls).toHaveLength(0);
});

test("settings refresh the ChatGPT catalog without signing in again or switching agents", async () => {
  await start();
  const query = await begin();
  const mock = openAI(query);
  expect((await finish(query)).status).toBe(200);
  const path = await settingsPath();
  const initial = await (await request(path)).json();
  expect(mock.catalogs).toBe(1);
  expect(initial.models[1].model).toBe(model);

  mock.slug = "gpt-6.3-astra";
  setSystemTime(new Date(Date.now() + 301_000));
  const refreshed = await (await request(path)).json();
  expect(refreshed.models).toHaveLength(2);
  expect(refreshed.models[1]).toMatchObject({
    provider: "openai",
    model: mock.slug,
    displayName: "Test model",
  });
  expect(refreshed.models[1].thinkingLevels.length).toBeGreaterThan(0);
  expect(refreshed.provider).toBe(initial.provider);
  expect(refreshed.model).toBe(initial.model);
  expect(
    (
      await request(path, "PATCH", {
        provider: "openai",
        model,
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await request(path, "PATCH", {
        provider: "openai",
        model: mock.slug,
      })
    ).status,
  ).toBe(200);
  expect(mock.catalogs).toBe(2);

  await start();
  mock.offline = true;
  const saved = await (await request(path)).json();
  expect(saved.models).toEqual(refreshed.models);
  expect(saved.model).toBe(mock.slug);
  expect(mock.catalogs).toBe(3);

  mock.offline = false;
  mock.available = false;
  setSystemTime(new Date(Date.now() + 301_000));
  const removed = await (await request(path)).json();
  expect(removed.models).toHaveLength(1);
  expect(removed.provider).toBe("openai");
  expect(removed.model).toBe(mock.slug);
  expect(
    (
      await request(path.replace("/settings", "/messages"), "POST", {
        text: "No fallback",
      })
    ).status,
  ).toBe(409);
  expect(mock.calls).toHaveLength(0);
});

test("concurrent settings share one refresh and a late result cannot restore a disconnected account", async () => {
  await start();
  const query = await begin();
  const mock = openAI(query);
  expect((await finish(query)).status).toBe(200);
  await start();
  const path = await settingsPath();
  const gate = Promise.withResolvers<void>();
  mock.wait = gate.promise;
  const reads = Promise.all([
    request(path),
    request(path),
  ]);
  try {
    for (let i = 0; i < 60 && mock.catalogs < 2; i++) await Bun.sleep(5);
    expect(mock.catalogs).toBe(2);
    expect((await request(provider, "DELETE")).status).toBe(200);
  } finally {
    gate.resolve();
  }
  for (const response of await reads) expect((await response.json()).models).toHaveLength(1);
  expect(mock.catalogs).toBe(2);
  expect((await (await request()).json()).status).toBe("disconnected");
  await start();
  expect((await (await request(path)).json()).models).toHaveLength(1);
});

const chat = "/v1/conversations/1";

async function update(path: string, body: unknown, method = "PATCH") {
  expect((await request(path, method, body)).status).toBe(200);
}

async function prompt(mock: ReturnType<typeof openAI>, text: string, path = chat) {
  const index = mock.calls.length;
  const response = await request(`${path}/messages`, "POST", {
    text,
  });
  expect(response.status).toBe(202);

  for (let i = 0; i < 100; i++) {
    const snapshot = await (await request(`${path}?nerd=1`)).json();
    const call = mock.calls[index];
    if (call && snapshot.status === "idle" && !snapshot.helpers) {
      expect(snapshot.messages.at(-1)).toMatchObject({
        role: "usage",
        input: 2048,
        cached: mock.cached,
      });
      expect(JSON.stringify(snapshot)).not.toContain("Private guidance");
      const session = call.headers.get("session_id") ?? "";
      expect(session).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      const payload = await call.clone().json();
      expect(JSON.stringify(snapshot)).not.toContain(session);
      expect(JSON.stringify(payload)).not.toContain(session);
      return payload.input;
    }

    await Bun.sleep(10);
  }
  throw new Error("Missing model response");
}

function modelOutput(item: object | undefined) {
  const events = [
    {
      type: "response.output_item.done",
      output_index: 0,
      item,
    },
    {
      type: "response.completed",
      response: {
        id: randomUUID(),
        status: "completed",
        output: [
          item,
        ],
        usage: {
          input_tokens: 2048,
          input_tokens_details: {
            cached_tokens: 0,
          },
          output_tokens: 5,
        },
      },
    },
  ];
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: {
      "content-type": "text/event-stream",
    },
  });
}

test("ChatGPT sign-in supports routines while a helper works separately", async () => {
  await start();
  const query = await begin();
  const tool = (name: string, args: object) => ({
    type: "function_call",
    name,
    call_id: randomUUID(),
    id: randomUUID(),
    arguments: JSON.stringify(args),
  });
  const answer = (text: string) => ({
    type: "message",
    id: randomUUID(),
    role: "assistant",
    content: [
      {
        type: "output_text",
        text,
        annotations: [],
      },
    ],
  });
  const mock = openAI(query, [
    tool("helper", {
      action: "start",
      name: "time",
      message: "Check this time: 07:30.",
    }),
    tool("save_routine", {
      name: "Morning brief",
      prompt: "Morning brief",
      intervalMinutes: 1440,
      dailyTime: "07:30",
    }),
    answer("Review this draft."),
    answer("That time works."),
  ]);
  const work = Promise.withResolvers<object>();
  mock.helper = work.promise;
  expect((await finish(query)).status).toBe(200);
  await update(`${chat}/settings`, {
    provider: "openai",
    model: mock.slug,
  });
  await update(
    `${chat}/custom-instructions`,
    {
      text: "Private guidance",
    },
    "PUT",
  );
  const asked = prompt(mock, "Make a daily brief.");
  while (!(await (await request(chat)).text()).includes("Review this draft.")) await Bun.sleep(10);
  work.resolve(answer("Seven thirty."));
  const input = JSON.stringify(await asked);
  for (const name of [
    "helper",
    "save_routine",
    "control_routine",
    "list_routines",
    "list_agents",
    "message_agent",
    "send_message",
  ])
    expect(input).toContain(name);
  expect(mock.calls).toHaveLength(5);
  const helpers: Request[] = [];
  const parent: Request[] = [];
  for (const call of mock.calls) ((await isHelper(call)) ? helpers : parent).push(call);
  expect(helpers).toHaveLength(1);
  const sessions = new Set(parent.map((call) => call.headers.get("session_id")));
  expect(sessions.size).toBe(1);
  expect(helpers[0].headers.get("session_id")).toBeTruthy();
  expect(sessions).not.toContain(helpers[0].headers.get("session_id"));
  const body = await helpers[0].text();
  expect(body).toContain("Check this time: 07:30.");
  expect(body).not.toMatch(/save_routine|send_message|Private guidance|Make a daily brief/);
  expect(await parent[2].text()).toContain("time zone is unknown");
  const report = await parent[3].text();
  expect(report).toContain("Seven thirty.");
  expect(report).toContain("Private guidance");
  expect(report).toContain("additional_tools");
  const { routines } = await (await request(`${chat}/routines`)).json();
  expect(routines).toHaveLength(1);
  expect(routines[0]).toMatchObject({
    dailyTime: "07:30",
    nextAt: null,
  });
  const { messages } = await (await request(chat)).json();
  expect(messages).toHaveLength(3);
  expect(messages.at(-1).text).toBe("That time works.");
  expect(messages.at(-2)).toMatchObject({
    routineId: routines[0].id,
    text: "Review this draft.",
  });
});

test("OpenAI keeps the same history before private guidance and incremental tool changes", async () => {
  await start();
  const query = await begin();
  const mock = openAI(query);
  mock.slug = "gpt-6.3-astra";
  expect((await finish(query)).status).toBe(200);
  await update(`${chat}/settings`, {
    provider: "openai",
    model: mock.slug,
  });

  const guidance = `${chat}/custom-instructions`;
  await update(
    guidance,
    {
      text: "Private guidance one",
    },
    "PUT",
  );
  const first = await prompt(mock, "First question");
  expect(first.at(-1).content).toContain("Private guidance one");
  const history = first.slice(0, -1);
  expect(JSON.stringify(history)).toContain("First question");
  expect(JSON.stringify(history)).toContain("You are a Homeward agent");
  expect(JSON.stringify(history)).not.toContain("Chief");

  mock.cached = 1536;
  await update(
    guidance,
    {
      text: "Private guidance two",
    },
    "PUT",
  );
  await update(chat, {
    title: "Renamed",
  });
  await update("/v1/conversations/1/settings", {
    internet: true,
  });
  const second = await prompt(mock, "Next question");
  expect(second.slice(0, history.length)).toEqual(history);
  expect(JSON.stringify(second.slice(history.length))).toContain("codemode");
  expect(second.at(-1).role).toBe("developer");
  expect(second.at(-1).content).toContain("Renamed");
  expect(second.at(-1).content).toContain("Private guidance two");
  expect(JSON.stringify(second)).not.toContain("Private guidance one");
  expect(JSON.stringify(second)).not.toContain("Chief");

  await start();
  await update(
    guidance,
    {
      text: "",
    },
    "PUT",
  );
  const third = await prompt(mock, "Last question");
  expect(third.slice(0, second.length - 1)).toEqual(second.slice(0, -1));
  expect(JSON.stringify(third)).not.toContain("Private guidance");
  expect(third.at(-1).content).toContain("Renamed");
  const sessions = mock.calls.map((call) => call.headers.get("session_id"));
  expect(new Set(sessions).size).toBe(1);
});

test("ChatGPT cache sessions separate agents even with identical names and prompts", async () => {
  await start();
  const query = await begin();
  const mock = openAI(query);
  expect((await finish(query)).status).toBe(200);
  const other = await (
    await request("/v1/conversations", "POST", {
      title: "Chief",
    })
  ).json();
  const paths = [
    chat,
    `/v1/conversations/${other.id}`,
  ];
  for (const path of paths)
    await update(`${path}/settings`, {
      provider: "openai",
      model,
    });

  for (const path of paths) await prompt(mock, "Hello", path);
  const ids = mock.calls.map((call) => call.headers.get("session_id"));
  expect(ids[0]).not.toBe(ids[1]);
  await prompt(mock, "Again");
  expect(mock.calls[2]?.headers.get("session_id")).toBe(ids[0]);
});

test("unconfirmed remote revocation still disconnects locally", async () => {
  await start();
  const query = await begin();
  openAI(query).revoked = false;
  expect((await finish(query)).status).toBe(200);
  expect(await (await request(provider, "DELETE")).json()).toEqual({
    status: "disconnected",
    revoked: false,
  });
  expect(await (await request()).json()).toEqual({
    status: "disconnected",
  });
});
