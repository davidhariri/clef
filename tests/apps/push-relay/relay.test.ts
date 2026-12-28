import { afterEach, expect, test } from "bun:test";
import { generateKeyPairSync, randomBytes, verify } from "node:crypto";
import { once } from "node:events";
import {
  connect,
  createServer,
  type IncomingHttpHeaders,
  type ServerHttp2Stream,
} from "node:http2";
import type { AddressInfo } from "node:net";
import { startRelay } from "../../../apps/push-relay/src/index.ts";

const pair = generateKeyPairSync("ec", {
  namedCurve: "prime256v1",
});
const registration = randomBytes(32).toString("hex");
const token = randomBytes(32).toString("hex");
const settings = {
  APNS_ENVIRONMENT: "sandbox",
  APNS_TEAM_ID: "TESTTEAM01",
  APNS_KEY_ID: "TESTKEY001",
  APNS_TOPIC: "com.example.homeward",
  APNS_PRIVATE_KEY: pair.privateKey
    .export({
      format: "pem",
      type: "pkcs8",
    })
    .toString(),
  RELAY_REGISTRATION_TOKEN: registration,
  RELAY_HANDLE_KEY: randomBytes(32).toString("hex"),
  PORT: "0",
};
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) {
    await close();
  }
});

async function setup() {
  const requests: {
    headers: IncomingHttpHeaders;
    body: unknown;
  }[] = [];
  const origins: string[] = [];
  let time = Date.now();
  const reply = {
    status: 200,
    reason: "",
    delay: 0,
    drop: false,
  };
  const upstream = createServer({
    settings: {
      maxConcurrentStreams: 4,
    },
  });
  upstream.on("stream", (stream: ServerHttp2Stream, headers: IncomingHttpHeaders) => {
    let content = "";
    stream.on("data", (chunk) => {
      content += chunk.toString();
    });
    stream.on("end", () => {
      requests.push({
        headers,
        body: JSON.parse(content),
      });
      if (reply.drop) {
        stream.session?.destroy();
        return;
      }

      setTimeout(() => {
        if (!stream.destroyed) {
          stream.respond({
            ":status": reply.status,
          });
          stream.end(
            reply.reason
              ? JSON.stringify({
                  reason: reply.reason,
                })
              : "",
          );
        }
      }, reply.delay);
    });
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const port = (upstream.address() as AddressInfo).port;
  cleanups.push(async () => {
    upstream.close();
  });

  function replica(env = settings) {
    const relay = startRelay(
      env,
      (origin) => {
        origins.push(origin);
        return connect(`http://127.0.0.1:${port}`);
      },
      () => time,
    );
    cleanups.push(relay.close);

    function post(path: string, auth: string, body: unknown) {
      return fetch(new URL(`/v1/${path}`, relay.url), {
        method: "POST",
        headers: {
          authorization: `Bearer ${auth}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
    }

    return {
      ...relay,
      post,
      async register() {
        const response = await post("handles", registration, {
          deviceToken: token,
        });
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        return (await response.json()).handle as string;
      },
      async send(handle: string) {
        const response = await post("notifications", handle, {
          conversationId: "123",
        });
        return response.status;
      },
    };
  }

  return {
    ...replica(),
    replica,
    requests,
    origins,
    reply,
    advance(seconds: number) {
      time += seconds * 1000;
    },
  };
}

test("only accepts authorized, bounded, content-free operations", async () => {
  const relay = await setup();
  expect((await fetch(new URL("/health", relay.url))).status).toBe(200);
  expect(
    (
      await relay.post("handles", "invalid", {
        deviceToken: token,
      })
    ).status,
  ).toBe(401);
  expect(
    (
      await relay.post("handles", registration, {
        deviceToken: "invalid",
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await relay.post("handles", registration, {
        deviceToken: token,
        server: "example",
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await relay.post("handles", registration, {
        deviceToken: token.repeat(300),
      })
    ).status,
  ).toBe(413);

  const handle = await relay.register();
  expect(await relay.send(registration)).toBe(401);
  expect(
    (
      await relay.post("notifications", handle, {
        conversationId: "123",
        text: "message",
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await relay.post("notifications", handle, {
        conversationId: "message",
      })
    ).status,
  ).toBe(400);
  expect(relay.origins).toHaveLength(0);
});

test("forwards only a bounded sealed preview with a mutable fallback alert", async () => {
  const relay = await setup();
  const handle = await relay.register();
  const send = (preview: unknown) =>
    relay.post("notifications", handle, {
      conversationId: "123",
      preview,
    });
  for (const value of [
    null,
    "Reply contents",
    "a".repeat(3004),
    "a".repeat(69),
  ]) {
    expect((await send(value)).status).toBe(400);
  }
  const preview = "a".repeat(3000);
  expect((await send(preview)).status).toBe(204);
  expect(relay.requests[0]?.body).toEqual({
    aps: {
      alert: {
        body: "Reply ready",
      },
      "mutable-content": 1,
    },
    conversationId: "123",
    preview,
  });
  expect(Buffer.byteLength(JSON.stringify(relay.requests[0]?.body))).toBeLessThan(4096);
});

test("public registration requires a valid Apple proof and limits verification attempts", async () => {
  const relay = await setup();
  const first = await fetch(new URL("/v1/challenge", relay.url));
  const { challenge } = await first.json();
  expect(first.headers.get("cache-control")).toBe("no-store");
  expect(challenge).not.toBe(
    (await (await fetch(new URL("/v1/challenge", relay.url))).json()).challenge,
  );
  const register = () =>
    fetch(new URL("/v1/handles", relay.url), {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({
        deviceToken: token,
        challenge,
        original: challenge,
        keyId: "invalid",
        assertion: "invalid",
        attestation: "invalid",
      }),
    });
  for (let attempt = 0; attempt < 20; attempt++) {
    expect((await register()).status).toBe(401);
  }

  expect((await register()).status).toBe(429);
  relay.advance(121);
  expect((await register()).status).toBe(401);
  expect(relay.origins).toHaveLength(0);
});

test("handles survive replica changes, expire and are bound to the application and environment", async () => {
  const relay = await setup();
  const handle = await relay.register();
  expect(handle).not.toBe(await relay.register());
  expect(await relay.replica().send(handle)).toBe(204);
  expect(
    await relay
      .replica({
        ...settings,
        APNS_ENVIRONMENT: "production",
      })
      .send(handle),
  ).toBe(401);
  expect(
    await relay
      .replica({
        ...settings,
        APNS_TOPIC: "org.example.test",
      })
      .send(handle),
  ).toBe(401);
  expect(await relay.send((handle.startsWith("a") ? "b" : "a") + handle.slice(1))).toBe(401);
  relay.advance(30 * 86400);
  expect(await relay.send(handle)).toBe(401);
  expect(relay.requests).toHaveLength(1);
});

test("sends only Reply ready and the chat ID over a shared connection with a cached, rotating provider token", async () => {
  const relay = await setup();
  const handle = await relay.register();
  const statuses = await Promise.all(
    Array.from(
      {
        length: 32,
      },
      () => relay.send(handle),
    ),
  );
  expect(statuses.every((s) => s === 204)).toBe(true);
  expect(relay.origins).toEqual([
    "https://api.sandbox.push.apple.com",
  ]);
  const first = relay.requests[0];
  expect(first?.body).toEqual({
    aps: {
      alert: "Reply ready",
    },
    conversationId: "123",
  });
  expect(first?.headers).toMatchObject({
    ":method": "POST",
    ":path": `/3/device/${token}`,
    "apns-topic": settings.APNS_TOPIC,
    "apns-push-type": "alert",
  });
  const auth = first?.headers.authorization ?? "";
  const [header, claims, signature] = auth.slice(7).split(".");
  expect(
    verify(
      "sha256",
      Buffer.from(`${header}.${claims}`),
      {
        key: pair.publicKey,
        dsaEncoding: "ieee-p1363",
      },
      Buffer.from(signature ?? "", "base64url"),
    ),
  ).toBe(true);
  expect(relay.requests.every((r) => r.headers.authorization === auth)).toBe(true);
  relay.advance(3000);
  expect(await relay.send(handle)).toBe(204);
  expect(relay.requests.at(-1)?.headers.authorization).not.toBe(auth);
});

test("distinguishes expired devices, throttling, provider errors and outages", async () => {
  const relay = await setup();
  const handle = await relay.register();
  for (const [status, reason, expected] of [
    [
      410,
      "Unregistered",
      410,
    ],
    [
      400,
      "BadDeviceToken",
      410,
    ],
    [
      429,
      "TooManyRequests",
      429,
    ],
    [
      403,
      "InvalidProviderToken",
      502,
    ],
    [
      500,
      "InternalServerError",
      503,
    ],
  ] as const) {
    Object.assign(relay.reply, {
      status,
      reason,
    });
    expect(await relay.send(handle)).toBe(expected);
  }
});

test("rejects overload without blocking the health check", async () => {
  const relay = await setup();
  const handle = await relay.register();
  relay.reply.delay = 20;
  const sends = Array.from(
    {
      length: 160,
    },
    () => relay.send(handle),
  );
  expect((await fetch(new URL("/health", relay.url))).status).toBe(200);
  const statuses = await Promise.all(sends);
  expect(statuses).toContain(503);
  expect(statuses).toContain(204);
  expect(relay.requests.length).toBe(statuses.filter((status) => status === 204).length);
});

test("finishes an accepted notification during shutdown", async () => {
  const relay = await setup();
  const handle = await relay.register();
  relay.reply.delay = 50;
  const sent = relay.send(handle);
  for (let attempt = 0; attempt < 100 && !relay.requests.length; attempt++) {
    await Bun.sleep(2);
  }

  expect(relay.requests).toHaveLength(1);
  const closing = relay.close();
  expect(await sent).toBe(204);
  await closing;
});

test("bounds slow requests and reconnects after a timeout", async () => {
  const relay = await setup();
  const handle = await relay.register();
  relay.reply.delay = 5300;
  expect(await relay.send(handle)).toBe(503);
  relay.reply.delay = 0;
  expect(await relay.send(handle)).toBe(204);
  expect(relay.origins).toHaveLength(2);
}, 8000);

test("recovers on the next send without replaying ambiguous pushes", async () => {
  const relay = await setup();
  const handle = await relay.register();
  relay.reply.drop = true;
  expect(await relay.send(handle)).toBe(503);
  relay.reply.drop = false;
  expect(await relay.send(handle)).toBe(204);
  expect(relay.origins).toHaveLength(2);
  expect(relay.requests).toHaveLength(2);
}, 8000);
