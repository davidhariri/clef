import { timingSafeEqual } from "node:crypto";
import { type ClientHttp2Session, connect } from "node:http2";
import { serve } from "bun";
import { apple } from "./apns.ts";
import { configuration } from "./config.ts";
import { issue, open } from "./handles.ts";
import { registration } from "./registration.ts";

async function fields(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") {
    return;
  }

  try {
    const value = await request.json();
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
    return;
  }

  return;
}

function empty(status: number | "apnsUnavailable") {
  const headers = new Headers({
    "cache-control": "no-store",
  });
  if (status === 429) {
    headers.set("retry-after", "60");
  } else if (status === "apnsUnavailable") {
    headers.set("retry-after", "900");
    status = 503;
  }

  return new Response(null, {
    status,
    headers,
  });
}

export function startRelay(
  env: NodeJS.ProcessEnv,
  dial: (origin: string) => ClientHttp2Session = connect,
  clock: () => number = Date.now,
) {
  const config = configuration(env);
  const now = () => Math.floor(clock() / 1000);
  const provider = apple(config, dial, now);
  const attest = registration(config, now);

  async function register(request: Request) {
    const auth = Buffer.from(request.headers.get("authorization") ?? "");
    if (!auth.length) {
      const result = await attest.authorize(request);
      return typeof result === "string" ? registered(result) : empty(result);
    }

    if (
      !config.registration ||
      auth.length !== config.registration.length ||
      !timingSafeEqual(auth, config.registration)
    ) {
      return empty(401);
    }

    const body = await fields(request);
    const token = body?.deviceToken;
    if (
      !body ||
      Object.keys(body).length !== 1 ||
      typeof token !== "string" ||
      !/^(?:[a-fA-F0-9]{2}){16,256}$/.test(token)
    ) {
      return empty(400);
    }

    return registered(token);
  }

  function registered(token: string) {
    return Response.json(issue(config, token, now()), {
      headers: {
        "cache-control": "no-store",
      },
    });
  }

  async function notify(request: Request) {
    const auth = request.headers.get("authorization");
    const token = auth?.startsWith("Bearer ") && open(config, auth.slice(7), now());
    if (!token) {
      return empty(401);
    }

    const body = await fields(request);
    const id = body?.conversationId;
    const preview = body?.preview;
    if (
      typeof id !== "string" ||
      !/^[0-9]{1,20}$/.test(id) ||
      Object.keys(body ?? {}).length !== (preview === undefined ? 1 : 2)
    ) {
      return empty(400);
    }

    if (
      preview !== undefined &&
      (typeof preview !== "string" ||
        preview.length > 3000 ||
        preview.length % 4 !== 0 ||
        !/^[A-Za-z0-9+/]{64,}={0,2}$/.test(preview))
    ) {
      return empty(400);
    }

    return empty(await provider.send(token, id, preview));
  }

  const server = serve({
    hostname: config.hostname,
    port: config.port,
    development: false,
    maxRequestBodySize: 16384,
    idleTimeout: 10,
    routes: {
      "/health": {
        GET: () => empty(200),
      },
      "/v1/challenge": {
        GET: () =>
          Response.json(
            {
              challenge: attest.challenge(),
            },
            {
              headers: {
                "cache-control": "no-store",
              },
            },
          ),
      },
      "/v1/handles": {
        POST: register,
      },
      "/v1/notifications": {
        POST: notify,
      },
    },
    fetch: () => empty(404),
    error: () => empty(500),
  });

  return {
    url: server.url,
    async close() {
      await server.stop(false);
      provider.close();
    },
  };
}
