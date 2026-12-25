import { sign } from "node:crypto";
import type { ClientHttp2Session } from "node:http2";
import type { Config } from "./config.ts";

function authorization(config: Config, now: () => number) {
  const header = Buffer.from(
    JSON.stringify({
      alg: "ES256",
      kid: config.keyId,
    }),
  ).toString("base64url");
  let refresh = 0;
  let token = "";

  return () => {
    const issued = now();
    if (issued >= refresh) {
      const claims = Buffer.from(
        JSON.stringify({
          iss: config.team,
          iat: issued,
        }),
      ).toString("base64url");
      const input = `${header}.${claims}`;
      const signature = sign("sha256", Buffer.from(input), {
        key: config.privateKey,
        dsaEncoding: "ieee-p1363",
      });
      token = `bearer ${input}.${signature.toString("base64url")}`;
      refresh = issued + 3000;
    }

    return token;
  };
}

type Delivery = 204 | 410 | 429 | 502 | 503 | "apnsUnavailable";

type Push = {
  token: string;
  conversationId: string;
  preview: string | undefined;
  cancel?: () => void;
  finish: (status: Delivery) => void;
};

function result(status: number, body: string): Delivery {
  if (!status) {
    return 503;
  }

  if (status === 200) {
    return 204;
  }

  if (status === 400) {
    try {
      const reason = JSON.parse(body).reason;
      if (reason === "BadDeviceToken" || reason === "DeviceTokenNotForTopic") {
        return 410;
      }
    } catch {
      return 502;
    }
  }

  if (status === 410 || status === 429) {
    return status;
  }

  return status >= 500 ? "apnsUnavailable" : 502;
}

export function apple(
  config: Config,
  connect: (origin: string) => ClientHttp2Session,
  now: () => number,
) {
  const bearer = authorization(config, now);
  let current: ClientHttp2Session | undefined;
  const pending: Push[] = [];
  let active = 0;
  let limit = 1;
  let accepted = false;

  function session() {
    if (current && !current.closed && !current.destroyed) {
      return current;
    }

    const client = connect(config.origin);
    current = client;
    limit = 1;
    accepted = false;

    function retire() {
      if (current === client) {
        current = undefined;
      }
    }

    client.on("error", () => {
      retire();
      client.destroy();
    });
    client.once("close", () => {
      retire();
      flush();
    });
    client.once("goaway", () => {
      retire();
      client.close();
      flush();
    });
    client.on("remoteSettings", (settings) => {
      if (current === client) {
        limit = settings.maxConcurrentStreams ?? 1;
        flush();
      }
    });

    return client;
  }

  function dispatch(client: ClientHttp2Session, push: Push) {
    const stream = client.request({
      ":method": "POST",
      ":path": `/3/device/${push.token}`,
      authorization: bearer(),
      "apns-topic": config.topic,
      "apns-push-type": "alert",
      "apns-priority": "10",
      "apns-expiration": String(now() + 3600),
      "apns-collapse-id": push.conversationId,
    });
    push.cancel = () => {
      stream.destroy();
      if (current === client) {
        current = undefined;
        client.close();
      }
    };
    let status = 0;
    let body = "";

    stream.on("response", (headers) => {
      status = Number(headers[":status"]);
    });
    stream.on("data", (chunk: Buffer) => {
      if (body.length < 1024) {
        body += chunk.toString();
      }
    });
    stream.once("end", () => {
      if (current === client && status === 200) {
        accepted = true;
      }

      push.finish(result(status, body));
    });
    stream.once("error", () => push.finish(503));
    stream.once("close", () => push.finish(503));
    stream.end(
      JSON.stringify({
        aps: {
          alert: push.preview
            ? {
                body: "Reply ready",
              }
            : "Reply ready",
          "mutable-content": push.preview ? 1 : undefined,
        },
        conversationId: push.conversationId,
        preview: push.preview,
      }),
    );
  }

  function flush() {
    while (pending.length > 0 && (!current || active < (accepted ? limit : Math.min(limit, 1)))) {
      const push = pending.shift();
      if (!push) {
        return;
      }

      active++;
      try {
        dispatch(session(), push);
      } catch {
        current?.destroy();
        push.finish(503);
        return;
      }
    }
  }

  return {
    send(token: string, conversationId: string, preview?: string): Promise<Delivery> {
      if (active + pending.length >= 128) {
        return Promise.resolve(503);
      }

      return new Promise((resolve) => {
        let done = false;
        const push: Push = {
          token,
          conversationId,
          preview,
          finish(status) {
            if (done) {
              return;
            }

            done = true;
            clearTimeout(timeout);
            const index = pending.indexOf(push);
            if (index >= 0) {
              pending.splice(index, 1);
            } else {
              active--;
            }

            resolve(status);
            queueMicrotask(flush);
          },
        };
        const timeout = setTimeout(() => {
          push.cancel?.();
          push.finish(503);
        }, 5000);
        pending.push(push);
        flush();
      });
    },
    close() {
      current?.destroy();
    },
  };
}
