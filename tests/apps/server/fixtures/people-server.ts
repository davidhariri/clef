import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAccess } from "../../../../apps/server/src/access/index.ts";
import { createApp } from "../../../../apps/server/src/app.ts";
import { openConversations } from "../../../../apps/server/src/conversations/index.ts";
import { openLocalModels } from "../../../../apps/server/src/local-models/index.ts";
import { peopleStore } from "../../../../apps/server/src/people/index.ts";
import { openProviders } from "../../../../apps/server/src/providers/index.ts";
import { secretStore } from "../../../../apps/server/src/secrets/index.ts";
import { noWall } from "../../../../apps/server/src/wall/index.ts";
import { mockOllama } from "./ollama.ts";

const http = globalThis.fetch;
const providerKey = "ab".repeat(32);

export type ModelCall = {
  tools?: {
    function: {
      name: string;
    };
  }[];
  messages: {
    role: string;
    content: unknown;
  }[];
};

type Reply = string | object;

export type Client = ReturnType<typeof client>;

function client(url: () => string, token: string, installation = randomUUID()) {
  async function request(method: string, route: string, body?: unknown, key = randomUUID()) {
    const response = await http(`${url()}/v1${route}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "idempotency-key": key,
        "x-homeward-installation": installation,
      },
      body: body === undefined ? null : JSON.stringify(body),
    });
    const text = await response.text();
    return {
      status: response.status,
      body: text.startsWith("{") ? JSON.parse(text) : text,
    };
  }

  return {
    token,
    installation,
    request,
    get: async (route: string) => (await request("GET", route)).body,
    async chats() {
      return (await request("GET", "/conversations")).body.conversations;
    },
    say(chat: string, text: string, more: object = {}, key?: string) {
      return request(
        "POST",
        `/conversations/${chat}/messages`,
        {
          text,
          ...more,
        },
        key,
      );
    },
  };
}

function modelAnswer(reply: Reply) {
  const text = typeof reply === "string";
  const event = {
    choices: [
      {
        index: 0,
        delta: {
          role: "assistant",
          ...(text
            ? {
                content: reply,
              }
            : {
                tool_calls: [
                  {
                    index: 0,
                    id: randomUUID(),
                    type: "function",
                    function: reply,
                  },
                ],
              }),
        },
        finish_reason: text ? "stop" : "tool_calls",
      },
    ],
  };
  return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, {
    headers: {
      "content-type": "text/event-stream",
    },
  });
}

export async function peopleServer({
  directory,
  separates = true,
}: {
  directory?: string;
  separates?: boolean;
} = {}) {
  const data = directory ?? (await mkdtemp(join(tmpdir(), "homeward-people-")));
  const ownerToken = "owner-token-".padEnd(40, "x");
  const calls: ModelCall[] = [];
  const replies: Reply[] = [];
  const alerts: {
    handle: string;
    conversationId: string;
    preview?: string;
  }[] = [];
  globalThis.fetch = mockOllama(async (input: RequestInfo | URL, init?: RequestInit) => {
    const sent = new Request(input, init);
    if (new URL(sent.url).pathname === "/v1/notifications") {
      alerts.push({
        handle: (sent.headers.get("authorization") ?? "").replace("Bearer ", ""),
        ...(await sent.json()),
      });
      return new Response(null, {
        status: 204,
      });
    }
    calls.push(await sent.json());
    return modelAnswer(replies.shift() ?? "Fine");
  }, http);

  async function open() {
    const people = peopleStore(data);
    const providers = openProviders(data, providerKey);
    const secrets = secretStore(data, providerKey);
    const localModels = await openLocalModels(data);
    const conversations = await openConversations({
      people,
      providers,
      secrets,
      localModels,
      wall: {
        ...noWall,
        separates,
      },
      dataDirectory: data,
      modelId: "ollama/example",
      additionalModelIds: [],
    });
    const app = createApp({
      access: createAccess(ownerToken, people),
      people,
      separates,
      conversations,
      providers,
      localModels,
      secrets,
    });
    app.listen(0, "127.0.0.1");
    await once(app, "listening");
    return {
      url: `http://127.0.0.1:${(app.address() as AddressInfo).port}`,
      async close() {
        const closed = once(app, "close");
        app.close();
        app.closeAllConnections();
        await closed;
        await conversations.close();
        await localModels.close();
        await providers.close();
        people.close();
      },
    };
  }

  let running = await open();
  const url = () => running.url;
  const owner = client(url, ownerToken);

  async function joinAs(code: string, device = "iPhone") {
    const response = await http(`${url()}/v1/join`, {
      method: "POST",
      body: JSON.stringify({
        code,
        device,
      }),
    });
    const { token, person } = (await response.json()) as {
      token: string;
      person: {
        id: string;
      };
    };
    return {
      status: response.status,
      id: person?.id,
      ...client(url, token),
    };
  }

  return {
    data,
    url,
    calls,
    replies,
    alerts,
    owner,
    join: joinAs,
    async invite(name: string) {
      const { body } = await owner.request("POST", "/people", {
        name,
      });
      return joinAs(body.invitation.code);
    },
    async restart() {
      await running.close();
      running = await open();
    },
    async close() {
      await running.close();
      globalThis.fetch = http;
      await rm(data, {
        recursive: true,
        force: true,
      });
    },
  };
}

export async function until<T>(read: () => T | Promise<T>, limit = 4000): Promise<NonNullable<T>> {
  const end = Date.now() + limit;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > end) throw new Error("Timed out");
    await Bun.sleep(10);
  }
}
