import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type RunningServer, startServer } from "../../../apps/server/src/index.ts";

const http = globalThis.fetch;
const saved = process.env.OPENAI_API_KEY;
const token = randomUUID();
const key = randomUUID();
const model = "gpt-image-2.6-flare";
const prompt = "A small gray square";
const body = {
  prompt,
  model,
  confirmCost: true,
};
const jpeg =
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAA//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AJ//Z";
const calls: Request[] = [];
let directory: string;
let server: RunningServer;
let path: string;
let respond: (request: Request) => Response | Promise<Response>;

function image(data: string) {
  return Response.json({
    data: [
      {
        b64_json: data,
      },
    ],
  });
}

beforeEach(async () => {
  process.env.OPENAI_API_KEY = key;
  directory = await mkdtemp(join(tmpdir(), "clef-image-"));
  calls.length = 0;
  respond = () => image(jpeg);
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (request.url.endsWith("/api/show")) return Response.json({});
    calls.push(request);
    return respond(request);
  }, http);
});

afterEach(async () => {
  await server?.close();
  globalThis.fetch = http;
  if (saved === undefined) delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY = saved;
  await rm(directory, {
    recursive: true,
    force: true,
  });
});

async function start(
  additionalModelIds = [
    model,
  ],
) {
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    dataDirectory: directory,
    token,
    additionalModelIds,
    providerKey: randomBytes(32).toString("hex"),
  });
  const { conversations } = await (await request("/v1/conversations")).json();
  path = `/v1/conversations/${conversations[0].id}`;
}

function request(
  url: string,
  method = "GET",
  input?: unknown,
  id: string = randomUUID(),
  bearer = token,
  signal = AbortSignal.timeout(3000),
) {
  return http(new URL(url, server.url), {
    headers: {
      authorization: `Bearer ${bearer}`,
      "idempotency-key": id,
      "content-type": "application/json",
    },
    method,
    body: JSON.stringify(input),
    signal,
  });
}

function generate(input: unknown = body, id: string = randomUUID()) {
  return request(`${path}/images`, "POST", input, id);
}

test("only an opted-in, selected API-key provider offers a separate image model", async () => {
  await start([]);
  expect((await (await request(`${path}/settings`)).json()).imageModel).toBeUndefined();
  expect((await generate()).status).toBe(409);
  await server.close();

  await start([
    model,
    "ollama/example",
  ]);
  const settings = await (await request(`${path}/settings`)).json();
  expect(settings.imageModel).toBe(model);
  expect(settings.models.map((entry: { model: string }) => entry.model)).toEqual([
    "gpt-4.1-mini",
    "example",
  ]);
  const local = await request(`${path}/settings`, "PATCH", {
    provider: "ollama",
    model: "example",
  });
  expect((await local.json()).imageModel).toBeUndefined();
  expect((await generate()).status).toBe(409);
  await server.close();

  delete process.env.OPENAI_API_KEY;
  await start();
  expect((await (await request(`${path}/settings`)).json()).imageModel).toBeUndefined();
  expect((await generate()).status).toBe(409);
  expect(calls).toHaveLength(0);
});

test("authentication, valid prompt, model, request ID and explicit charge confirmation precede any image call", async () => {
  await start();
  expect((await request(`${path}/images`, "POST", body, randomUUID(), "invalid")).status).toBe(401);
  expect((await request(`${path}/images`)).status).toBe(405);
  expect((await request("/v1/conversations/999/images", "POST", body)).status).toBe(404);
  for (const input of [
    {
      prompt,
      model,
    },
    {
      ...body,
      confirmCost: false,
    },
    {
      ...body,
      model: "other",
    },
    {
      ...body,
      prompt: " ",
    },
    {
      ...body,
      prompt: "a".repeat(2001),
    },
    {
      ...body,
      n: 2,
    },
  ]) {
    expect((await generate(input)).status).toBe(400);
  }
  expect((await generate(body, "bad")).status).toBe(400);
  expect(
    (
      await generate({
        ...body,
        prompt: "a".repeat(17000),
      })
    ).status,
  ).toBe(413);
  expect(calls).toHaveLength(0);
});

test("one billed image sends only the prompt, returns private JPEG bytes and rejects replay after restart", async () => {
  await start();
  const id = randomUUID();
  const before = await (await request(path)).json();
  const response = await generate(body, id);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/jpeg");
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(Buffer.from(await response.arrayBuffer()).toString("base64")).toBe(jpeg);
  expect(await (await request(path)).json()).toEqual(before);
  expect(calls[0].url).toBe("https://api.openai.com/v1/images/generations");
  expect(calls[0].method).toBe("POST");
  expect(calls[0].redirect).toBe("error");
  expect(calls[0].headers.get("authorization")).toBe(`Bearer ${key}`);
  expect(await calls[0].json()).toEqual({
    prompt,
    model,
    n: 1,
    quality: "low",
    size: "1024x1024",
    output_format: "jpeg",
    output_compression: 85,
  });
  await server.close();
  await start();
  expect((await generate(body, id)).status).toBe(409);
  expect(calls).toHaveLength(1);
});

test("an old image request cannot be billed again after many newer images", async () => {
  await start();
  const id = randomUUID();
  expect((await generate(body, id)).status).toBe(200);
  for (let i = 0; i < 65; i++) {
    expect((await generate(body, randomUUID())).status).toBe(200);
  }
  await server.close();
  await start();
  expect((await generate(body, id)).status).toBe(409);
  expect(calls).toHaveLength(66);
});

test("a closed client cancels an in-flight image without allowing overlapping calls or retry", async () => {
  await start();
  const controller = new AbortController();
  const ready = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  respond = (request) =>
    new Promise((_, reject) => {
      request.signal.addEventListener("abort", () => {
        stopped.resolve();
        reject(request.signal.reason);
      });
      ready.resolve();
    });
  const id = randomUUID();
  const pending = request(`${path}/images`, "POST", body, id, token, controller.signal);
  await ready.promise;
  expect((await generate()).status).toBe(409);
  controller.abort();
  await expect(pending).rejects.toThrow();
  await stopped.promise;
  expect((await generate(body, id)).status).toBe(409);
  expect(calls).toHaveLength(1);
});

test("provider errors, remote URLs, malformed or oversized JPEGs and oversized streams fail without leaks or retries", async () => {
  await start();
  const large = Buffer.from(jpeg, "base64");
  large.writeUInt16BE(
    65535,
    large.indexOf(
      Buffer.from([
        255,
        192,
      ]),
    ) + 5,
  );
  const failures = [
    Response.json(
      {
        error: key,
      },
      {
        status: 429,
      },
    ),
    Response.json({
      data: [
        {
          url: "https://example.org/photo",
        },
      ],
    }),
    image(`${jpeg}!`),
    image(large.toString("base64")),
    image(Buffer.alloc(1024 * 1024 + 1).toString("base64")),
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(1500001));
        },
      }),
      {
        headers: {
          "content-type": "application/json",
        },
      },
    ),
  ];
  for (const failure of failures) {
    respond = () => failure;
    const response = await generate();
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain(key);
  }
  expect(calls).toHaveLength(failures.length);
});
