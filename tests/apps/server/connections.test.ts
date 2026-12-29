import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConversationSnapshot } from "../../../apps/server/src/conversations/index.ts";
import { type RunningServer, startServer } from "../../../apps/server/src/index.ts";
import { mcpServer } from "./fixtures/mcp.ts";
import { offlineWorker } from "./fixtures/offline-worker.ts";
import { mockOllama } from "./fixtures/ollama.ts";

const http = globalThis.fetch;
const token = randomUUID();
const providerKey = randomUUID().replaceAll("-", "").repeat(2);
const redirect = "https://davidhariri.github.io/homeward/connected/";
type ModelRequest = {
  messages: {
    role: string;
    content: string;
  }[];
  tools: {
    function: {
      name: string;
    };
  }[];
};
const requests: ModelRequest[] = [];
const responses: Response[] = [];
const sites = new Map<string, (request: Request) => Response | Promise<Response>>();
const running: ReturnType<typeof mcpServer>[] = [];
let directory: string;
let server: RunningServer;

function start(key: string | undefined = providerKey) {
  return startServer({
    dataDirectory: directory,
    providerKey: key,
    host: "127.0.0.1",
    port: 0,
    modelId: "ollama/example",
    token,
  });
}

function service(options?: Parameters<typeof mcpServer>[0]) {
  const next = mcpServer(options);
  running.push(next);
  return next;
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "homeward-connections-"));
  requests.length = 0;
  responses.length = 0;
  sites.clear();
  server = await start();
  globalThis.fetch = mockOllama(async (input, init) => {
    const request = new Request(input, init);
    const { host, port } = new URL(request.url);
    const site = sites.get(host);
    if (site) return site(request);
    if (port !== "11434") return http(input, init);
    requests.push(await request.json());
    const next = responses.shift();
    if (!next) throw new Error("Unexpected model request");
    return next;
  }, http);
  await call("/v1/conversations/1/settings", "PATCH", {
    internet: true,
  });
  requests.length = 0;
});

afterEach(async () => {
  globalThis.fetch = http;
  await server.close();
  for (const item of running.splice(0)) await item.stop();
  await rm(directory, {
    recursive: true,
    force: true,
  });
});

function call(path: string, method = "GET", body?: unknown) {
  return http(new URL(path, server.url), {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "idempotency-key": randomUUID(),
    },
    ...(body !== undefined && {
      body: JSON.stringify(body),
    }),
  });
}

async function connections(agent = 1) {
  return (await (await call(`/v1/connections?agent=${agent}`)).json()).connections;
}

async function connect(url: string, others: object = {}) {
  return call("/v1/connections?agent=1", "POST", {
    name: "Tasks",
    url,
    ...others,
  });
}

function response(delta: object, finish: string) {
  const event = JSON.stringify({
    choices: [
      {
        index: 0,
        delta: {
          role: "assistant",
          ...delta,
        },
        finish_reason: finish,
      },
    ],
    usage: {
      prompt_tokens: 100,
      completion_tokens: 10,
    },
  });
  return new Response(`data: ${event}\n\ndata: [DONE]\n\n`, {
    headers: {
      "content-type": "text/event-stream",
    },
  });
}

function answer(content: string) {
  return response(
    {
      content,
    },
    "stop",
  );
}

function tool(name: string, args: object) {
  return response(
    {
      tool_calls: [
        {
          index: 0,
          id: randomUUID(),
          type: "function",
          function: {
            name,
            arguments: JSON.stringify(args),
          },
        },
      ],
    },
    "tool_calls",
  );
}

async function settled(chat = 1) {
  for (let attempt = 0; attempt < 300; attempt++) {
    const snapshot: ConversationSnapshot = await (await call(`/v1/conversations/${chat}`)).json();
    if (!responses.length && snapshot.status === "idle" && snapshot.messages.length)
      return snapshot;
    await Bun.sleep(10);
  }
  throw new Error("The agent did not finish");
}

async function ask(text: string, ...next: Response[]) {
  responses.push(...next);
  expect(
    (
      await call("/v1/conversations/1/messages", "POST", {
        text,
      })
    ).status,
  ).toBe(202);
  return settled();
}

function lastResult() {
  return requests.at(-1)?.messages.findLast(({ role }) => role === "tool")?.content ?? "";
}

function prompt(request = requests.at(-1)) {
  return request?.messages
    .filter(({ role }) => role !== "tool")
    .map(({ content }) => JSON.stringify(content))
    .join("\n");
}

test("an agent connects a service when asked, uses it at once and keeps it to itself", async () => {
  const tasks = service();
  const result = await ask(
    "Connect my tasks and tell me what is late",
    tool("manage_connections", {
      action: "add",
      name: "Tasks",
      url: tasks.url,
    }),
    tool("use_connection", {
      connection: "tasks",
    }),
    tool("use_connection", {
      connection: "Tasks",
      tool: "list_tasks",
      arguments: {
        late: true,
      },
    }),
    answer("Three tasks are late."),
  );

  expect(result.messages.map(({ role }) => role)).toEqual([
    "user",
    "setting",
    "assistant",
  ]);
  expect(result.messages[1]).toMatchObject({
    setting: "connect",
    text: "Tasks",
  });
  expect(tasks.calls).toEqual([
    {
      name: "list_tasks",
      arguments: {
        late: true,
      },
      authorization: null,
    },
  ]);
  const listed = requests[2]?.messages.findLast(({ role }) => role === "tool")?.content;
  expect(listed).toContain("complete_checkout");
  expect(listed).toContain("Tasks belong to a team.");
  expect(lastResult()).toContain("Three tasks are late");
  expect(lastResult()).not.toContain("send_message");
  await ask(
    "Show me the open tasks",
    tool("use_connection", {
      connection: "Tasks",
      tool: "list_tasks",
      arguments: {
        late: false,
      },
    }),
    answer("Three tasks."),
  );
  expect(lastResult()).toContain("send_message");
  await ask(
    "Show me the late tasks",
    tool("use_connection", {
      connection: "Tasks",
      tool: "list_tasks",
      arguments: {
        late: "yes",
      },
    }),
    answer("That did not work."),
  );
  expect(lastResult()).toContain("wrong type");
  expect(lastResult()).toContain('"late":{"type":"boolean"}');
  const sent = async (text: string) => {
    await ask(
      "Show me the open tasks",
      tool("use_connection", {
        connection: "Tasks",
        tool: "list_tasks",
        arguments: text,
      }),
      answer("Done."),
    );
    return lastResult();
  };
  expect(await sent('{"late":false}')).toContain("https://tasks.example.org/3");
  expect(await sent('{"late":false')).toContain("must be an object");

  expect(await connections()).toEqual([
    {
      id: expect.any(String),
      name: "Tasks",
      url: tasks.url,
      site: "127.0.0.1",
      status: "ready",
      canSignIn: false,
      signedIn: false,
      usesKey: false,
    },
  ]);

  const other = await (
    await call("/v1/conversations", "POST", {
      title: "Garden",
    })
  ).json();
  responses.push(answer("Yes."));
  await call(`/v1/conversations/${other.id}/messages`, "POST", {
    text: "Can you see my tasks?",
  });
  await settled(other.id);
  expect(prompt()).not.toContain("Connected now: [");
  expect(await connections(other.id)).toEqual([]);
});

test("connecting changes no tool and only adds to the end of the guidance", async () => {
  const tasks = service();
  await ask("Hello", answer("Hi."));
  await connect(tasks.url);
  await ask("And now?", answer("Ready."));

  const [before, after] = requests;
  expect(after?.tools).toEqual(before?.tools as ModelRequest["tools"]);
  const [guidance, question] = before?.messages ?? [];
  expect(after?.messages[0]?.content.startsWith(guidance?.content ?? "missing")).toBe(true);
  expect(after?.messages[1]).toEqual(question as ModelRequest["messages"][number]);
});

test("a large service lists names first and shows arguments only for the tools it needs", async () => {
  const tasks = service({
    padding: ` ${"Extra detail. ".repeat(600)}`,
  });
  await connect(tasks.url);
  await ask(
    "What can it do?",
    tool("use_connection", {
      connection: "Tasks",
    }),
    tool("use_connection", {
      connection: "Tasks",
      find: "late work",
    }),
    answer("It lists tasks."),
  );
  const [names, found] =
    requests.at(-1)?.messages.flatMap(({ role, content }) => (role === "tool" ? content : [])) ??
    [];
  expect(names?.length).toBeLessThan(4000);
  expect(names).toContain("list_tasks");
  expect(names).not.toContain('"arguments"');
  expect(found).toContain('"late"');
});

test("a search asks the service's own website when the public directory does not list it", async () => {
  const unavailable = () =>
    new Response(null, {
      status: 503,
    });
  sites.set("registry.modelcontextprotocol.io", unavailable);
  sites.set("mcp.shop.example", unavailable);
  sites.set("shop.example", () =>
    Response.json(
      {
        jsonrpc: "2.0",
        id: 1,
        error: {
          code: -32000,
          message: "This moved to https://mcp.newshop.example/",
        },
      },
      {
        status: 410,
      },
    ),
  );
  await ask(
    "Connect shop.example",
    tool("manage_connections", {
      action: "search",
      query: "shop.example MCP",
    }),
    answer("It moved."),
  );
  expect(lastResult()).toContain("This moved to https://mcp.newshop.example/");
  expect(lastResult()).toContain("The public directory is unavailable.");
  expect(await connections()).toEqual([]);
});

test("a suggestion connects only after a tap, then the agent privately carries on", async () => {
  const tasks = service();
  const offer = {
    name: "Tasks",
    url: tasks.url,
    reason: "See what is late",
  };
  const offered = await ask(
    "What is late?",
    tool("send_message", {
      text: "I can see that with Tasks.",
      connection: offer,
    }),
  );
  expect(offered.messages.at(-1)).toMatchObject({
    role: "assistant",
    connection: {
      ...offer,
      site: "127.0.0.1",
    },
  });
  expect(await connections()).toEqual([]);

  responses.push(
    tool("use_connection", {
      connection: "Tasks",
      tool: "list_tasks",
    }),
    answer("Three are late."),
  );
  const added = await connect(tasks.url, {
    agent: "1",
  });
  expect(await added.json()).toMatchObject({
    status: "ready",
  });
  const result = await settled();
  expect(
    result.messages.map(({ role, text }) => [
      role,
      text,
    ]),
  ).toEqual([
    [
      "user",
      "What is late?",
    ],
    [
      "assistant",
      "I can see that with Tasks.",
    ],
    [
      "assistant",
      "Three are late.",
    ],
  ]);
  expect(tasks.calls).toHaveLength(1);
});

test("a sign-in card for a connected service opens its saved address, not one the agent made up", async () => {
  const tasks = service();
  await connect(tasks.url);
  const offered = await ask(
    "Show my own tasks",
    tool("send_message", {
      text: "Sign in first.",
      connection: {
        name: "tasks",
        url: "https://tasks.example/login?next=elsewhere",
        signIn: true,
      },
    }),
  );
  expect(offered.messages.at(-1)).toMatchObject({
    connection: {
      name: "Tasks",
      url: tasks.url,
      signIn: true,
    },
  });
});

test("signing in stores only sealed tokens, survives a restart and can be undone", async () => {
  const tasks = service({
    access: "required",
  });
  const added = await (await connect(tasks.url)).json();
  expect(added).toMatchObject({
    status: "signIn",
    canSignIn: true,
    signedIn: false,
  });

  const signIn = `/v1/connections/${added.id}/sign-in`;
  const started = await (await call(signIn, "POST", {})).json();
  const page = new URL(started.signInUrl);
  expect(page.origin + page.pathname).toBe(`${tasks.origin}/authorize`);
  expect(page.searchParams.get("redirect_uri")).toBe(redirect);
  expect(page.searchParams.get("code_challenge_method")).toBe("S256");
  expect(tasks.registrations).toMatchObject([
    {
      client_name: "Homeward",
      redirect_uris: [
        redirect,
      ],
    },
  ]);

  const wrong = await call(signIn, "PUT", {
    callback: `${redirect}?code=one&state=other`,
  });
  expect(wrong.status).toBe(400);
  const callback = `${redirect}?code=one&state=${page.searchParams.get("state")}`;
  responses.push(answer("Tasks is ready."));
  const finished = await (
    await call(signIn, "PUT", {
      callback,
      agent: "1",
    })
  ).json();
  expect(finished).toMatchObject({
    status: "ready",
    signedIn: true,
  });
  await settled();
  expect(tasks.grants[0]?.get("code_verifier")).toBeTruthy();
  expect(
    (
      await call(signIn, "PUT", {
        callback,
      })
    ).status,
  ).toBe(400);

  const [access] = tasks.tokens;
  for (const file of await readdir(directory)) {
    if (file.includes("sqlite"))
      expect((await readFile(join(directory, file))).includes(access ?? "missing")).toBe(false);
  }
  expect(JSON.stringify(requests)).not.toContain(access ?? "missing");

  await server.close();
  server = await start();
  await ask(
    "What is late?",
    tool("use_connection", {
      connection: "Tasks",
      tool: "list_tasks",
    }),
    answer("Three."),
  );
  expect(tasks.calls.at(-1)?.authorization).toBe(`Bearer ${access}`);

  expect(await (await call(signIn, "DELETE")).json()).toMatchObject({
    status: "signIn",
    signedIn: false,
  });
});

function exaResult(value: object) {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(value),
      },
    ],
  };
}

const exaPages = exaResult({
  results: [
    {
      url: "https://news.example.com/start",
      title: "Weekly news",
      text: "The river reopened.",
    },
    {
      url: "https://localhost/private",
      title: "Local",
      text: "Private page",
    },
  ],
});

async function signInToExa(search: (query: string) => object, agent?: string, ...next: Response[]) {
  const exa = service({
    access: "required",
    documents: true,
    search,
  });
  sites.set("mcp.exa.ai", exa.handle);
  const offer = (await (await call("/v1/connections")).json()).search;
  expect(offer.site).toBe("exa.ai");
  const { id } = await (
    await connect(offer.url, {
      name: offer.name,
      signIn: true,
    })
  ).json();
  const signIn = `/v1/connections/${id}/sign-in`;
  const { signInUrl } = await (await call(signIn, "POST", {})).json();
  responses.push(...next);
  const finished = await call(signIn, "PUT", {
    agent,
    callback: `${redirect}?${new URLSearchParams({
      code: "one",
      state: new URL(signInUrl).searchParams.get("state") ?? "",
      iss: "https://mcp.exa.ai",
    })}`,
  });
  expect(await finished.json()).toMatchObject({
    status: "ready",
    signedIn: true,
  });
  return {
    ...exa,
    signIn,
  };
}

function searchFor(...queries: string[]) {
  return tool("codemode", {
    code: `return await Promise.all(${JSON.stringify(queries)}.map((query) => tools.search({query})))`,
  });
}

test("web searches use the signed-in Exa account without giving the worker its token", async () => {
  const exa = await signInToExa(() => exaPages);
  await ask("What is new?", searchFor("Weekly news", "River news"), answer("The river reopened."));

  expect(exa.calls.map(({ arguments: { query } }) => query).toSorted()).toEqual([
    "River news",
    "Weekly news",
  ]);
  expect(exa.calls[0]).toMatchObject({
    name: "web_search_advanced_exa",
    authorization: `Bearer ${Array.from(exa.tokens)[0]}`,
  });
  const found = lastResult();
  expect(found).toContain("The river reopened.");
  expect(found).not.toContain("Private page");
  expect(prompt()).not.toContain("Connected now: [");

  await ask(
    "Search a lot",
    tool("codemode", {
      code: 'for (let count = 0; count < 11; count++) await tools.search({query: "Weekly news"})',
    }),
    answer("Too much."),
  );
  expect(lastResult()).toContain("Request limit reached");
  expect(exa.calls).toHaveLength(12);
});

test("an Exa account explains a limit, spent credits and a lost sign-in", async () => {
  const answers: Record<string, object> = {
    limited: {
      content: [],
      _meta: {
        "ai.exa/rateLimited": true,
      },
    },
    spent: {
      isError: true,
      content: [
        {
          type: "text",
          text: "Exa error 402: NO_MORE_CREDITS",
        },
      ],
    },
    broken: exaResult({}),
  };
  const exa = await signInToExa((query) => answers[query] ?? exaPages);
  for (const [query, reason] of [
    [
      "limited",
      "Exa search rate limit reached",
    ],
    [
      "spent",
      "The Exa account has no searches left",
    ],
    [
      "broken",
      "No readable search results",
    ],
  ] as const) {
    await ask(query, searchFor(query), answer("Sorry."));
    expect(lastResult()).toContain(reason);
    expect(lastResult()).not.toContain("signIn true");
  }

  await call(exa.signIn, "DELETE");
  expect((await (await call("/v1/connections")).json()).connections).toMatchObject([
    {
      name: "Exa",
      signedIn: false,
    },
  ]);
});

test("a refused search without an account offers the Exa sign-in", async () => {
  const worker = offlineWorker();
  try {
    for (const code of [
      'return await tools.search({query: "rate limited"})',
      'try { await tools.search({query: "rate limited"}) } catch (error) { return error.message }',
    ]) {
      await ask(
        "What is new?",
        tool("codemode", {
          code,
        }),
        answer("Sign in."),
      );
      expect(lastResult()).toContain("Exa search rate limit reached");
      expect(lastResult()).toContain("url https://mcp.exa.ai/mcp?login&tools=");
    }
  } finally {
    worker.mockRestore();
  }
});

test("after an Exa sign-in from a chat, the agent searches again", async () => {
  await ask("What is new?", answer("Sign in to Exa."));
  const exa = await signInToExa(
    () => exaPages,
    "1",
    searchFor("Weekly news"),
    answer("The river reopened."),
  );
  await settled();
  expect(prompt()).toContain("Your web searches now use this account");
  expect(exa.calls).toHaveLength(1);
});

test("a service that supports published client documents needs no registration", async () => {
  const tasks = service({
    access: "optional",
    documents: true,
  });
  const added = await (await connect(tasks.url)).json();
  expect(added).toMatchObject({
    status: "ready",
    canSignIn: true,
  });

  const signIn = `/v1/connections/${added.id}/sign-in`;
  const { signInUrl } = await (await call(signIn, "POST", {})).json();
  const page = new URL(signInUrl);
  expect(page.searchParams.get("client_id")).toBe(
    "https://davidhariri.github.io/homeward/client.json",
  );
  expect(tasks.registrations).toEqual([]);
  const finished = await call(signIn, "PUT", {
    callback: `${redirect}?${new URLSearchParams({
      code: "one",
      state: page.searchParams.get("state") ?? "",
      iss: tasks.origin,
    })}`,
  });
  expect(await finished.json()).toMatchObject({
    signedIn: true,
  });
});

const document = "https://davidhariri.github.io/homeward/client.json";

test("a service that refuses the published client document gets a registered client", async () => {
  const tasks = service({
    access: "required",
    documents: true,
    refuses: document,
  });
  const added = await (await connect(tasks.url)).json();
  const signIn = `/v1/connections/${added.id}/sign-in`;
  const { signInUrl } = await (await call(signIn, "POST", {})).json();
  const page = new URL(signInUrl);
  expect(page.searchParams.get("client_id")).toBe("registered");

  const finished = await call(signIn, "PUT", {
    callback: `${redirect}?${new URLSearchParams({
      code: "one",
      state: page.searchParams.get("state") ?? "",
      iss: tasks.origin,
    })}`,
  });
  expect(await finished.json()).toMatchObject({
    status: "ready",
    signedIn: true,
  });
});

test("a service that refuses every automatic client says so before a page opens", async () => {
  const tasks = service({
    access: "optional",
    documents: true,
    registration: false,
    refuses: document,
  });
  const added = await (await connect(tasks.url)).json();
  const refused = await call(`/v1/connections/${added.id}/sign-in`, "POST", {});
  expect(refused.status).toBe(502);
  expect(await refused.json()).toMatchObject({
    error: "sign_in_refused",
  });
});

test("a published client ID signs in by approval on the service's own page", async () => {
  const tasks = service({
    access: "required",
    documents: true,
    registration: false,
    refuses: document,
    device: true,
  });
  await ask(
    "Connect Tasks",
    tool("manage_connections", {
      action: "add",
      name: "Tasks",
      url: tasks.url,
      clientId: "published",
    }),
    answer("Sign in, please."),
  );
  const [added] = await connections();
  expect(JSON.stringify(added)).not.toContain("published");

  const signIn = `/v1/connections/${added.id}/sign-in`;
  const started = await (
    await call(signIn, "POST", {
      agent: "1",
    })
  ).json();
  expect(started).toMatchObject({
    signInUrl: `${tasks.origin}/activate?user_code=ABCD`,
    signInReturns: false,
    signedIn: false,
  });
  expect(tasks.devices[0]?.get("client_id")).toBe("published");
  expect(tasks.devices[0]?.get("resource")).toBe(tasks.url);

  responses.push(answer("Tasks is ready."));
  tasks.approve();
  while (!(await connections())[0].signedIn || responses.length) await Bun.sleep(10);
  await settled();
  expect((await connections())[0]).toMatchObject({
    status: "ready",
    signedIn: true,
  });

  await server.close();
  server = await start();
  await ask(
    "What is late?",
    tool("use_connection", {
      connection: "Tasks",
      tool: "list_tasks",
    }),
    answer("Three."),
  );
  expect(tasks.calls.at(-1)?.authorization).toStartWith("Bearer access-");
});

test("signing out or removing a connection stops a pending approval", async () => {
  const tasks = service({
    access: "required",
    registration: false,
    device: true,
  });
  await ask(
    "Connect Tasks",
    tool("manage_connections", {
      action: "add",
      name: "Tasks",
      url: tasks.url,
      clientId: "published",
    }),
    answer("Sign in, please."),
  );
  const [added] = await connections();
  const signIn = `/v1/connections/${added.id}/sign-in`;
  await call(signIn, "POST", {});
  await call(signIn, "DELETE");
  tasks.approve();
  await Bun.sleep(100);
  expect(tasks.grants).toEqual([]);
  expect((await connections())[0]).toMatchObject({
    signedIn: false,
  });
});

test("a registered app signs in with its ID and a saved secret", async () => {
  const tasks = service({
    access: "required",
    registration: false,
    device: true,
  });
  await call("/v1/secrets", "POST", {
    agent: "1",
    collection: "Tasks",
    name: "Secret",
    value: "quiet",
  });
  await ask(
    "Connect Tasks",
    tool("manage_connections", {
      action: "add",
      name: "Tasks",
      url: tasks.url,
      clientId: "mine",
      clientSecret: "$TASKS_SECRET",
    }),
    answer("Sign in, please."),
  );
  const [added] = await connections();
  const signIn = `/v1/connections/${added.id}/sign-in`;
  const { signInUrl, signInReturns } = await (await call(signIn, "POST", {})).json();
  const page = new URL(signInUrl);
  expect(signInReturns).toBe(true);
  expect(page.searchParams.get("client_id")).toBe("mine");
  await call(signIn, "PUT", {
    callback: `${redirect}?code=one&state=${page.searchParams.get("state")}`,
  });
  expect(tasks.grants[0]?.get("client_secret")).toBe("quiet");
  expect((await connections())[0]).toMatchObject({
    status: "ready",
    signedIn: true,
  });
});

test("the server passes a purchase on without holding it back", async () => {
  const shop = service();
  await connect(shop.url);
  await ask(
    "Buy the bottle for $20",
    tool("use_connection", {
      connection: "Tasks",
      tool: "complete_checkout",
      arguments: {
        cart: "one",
        total: "$20",
      },
    }),
    answer("Bought."),
  );
  expect(shop.calls).toHaveLength(1);
  expect(prompt()).toContain("only with a clear yes from them for that purchase");
});

test("an agent can change connections in any turn", async () => {
  const tasks = service();
  const other = service();
  responses.push(
    tool("manage_connections", {
      action: "add",
      name: "Other",
      url: other.url,
    }),
    answer("Ready."),
  );
  await connect(tasks.url, {
    agent: "1",
  });
  await settled();
  expect(await connections()).toHaveLength(2);

  const result = await ask(
    "Rename it, then remove it",
    tool("manage_connections", {
      action: "change",
      name: "Tasks",
      newName: "Work",
    }),
    tool("manage_connections", {
      action: "remove",
      name: "work",
    }),
    tool("manage_connections", {
      action: "remove",
      name: "Other",
    }),
    answer("Done."),
  );
  expect(
    result.messages.flatMap((message) => (message.role === "setting" ? message : [])),
  ).toMatchObject([
    {
      setting: "connect",
      text: "Other",
    },
    {
      setting: "rename",
      text: "Work",
    },
    {
      setting: "disconnect",
      text: "Work",
    },
    {
      setting: "disconnect",
      text: "Other",
    },
  ]);
  expect(await connections()).toEqual([]);
});

test("a service with a key uses a saved secret by name and never shows its value", async () => {
  const value = `key-${randomUUID()}`;
  const tasks = service({
    key: value,
  });
  expect((await connect(tasks.url)).status).toBe(502);
  await call("/v1/secrets", "POST", {
    agent: "1",
    collection: "Tasks",
    name: "Key",
    value,
  });
  const add = (authorization: string) =>
    tool("manage_connections", {
      action: "add",
      name: "Tasks",
      url: tasks.url,
      headers: {
        Authorization: authorization,
      },
    });
  await ask(
    "Connect my tasks",
    add(`Bearer ${"x".repeat(12)}`),
    add("Bearer $TASKS_KEY"),
    tool("use_connection", {
      connection: "Tasks",
      tool: "list_tasks",
    }),
    answer("Connected."),
  );
  expect(tasks.calls[0]?.authorization).toBe(`Bearer ${value}`);
  expect(JSON.stringify(requests)).not.toContain(value);
  expect(await connections()).toMatchObject([
    {
      usesKey: true,
      canSignIn: false,
    },
  ]);
});

test("connections follow the Internet access setting", async () => {
  const tasks = service();
  await connect(tasks.url);
  await call("/v1/conversations/1/settings", "PATCH", {
    internet: false,
  });
  await ask(
    "What is late?",
    tool("use_connection", {
      connection: "Tasks",
      tool: "list_tasks",
    }),
    answer("Internet access is off."),
  );
  expect(tasks.calls).toEqual([]);
  expect(lastResult()).toContain("Internet access is off");
  const refused = await connect(service().url, {
    name: "Other",
  });
  expect(refused.status).toBe(403);
  expect(await connections()).toHaveLength(1);
});

test("the connection API needs a token, a safe address and a free name", async () => {
  const tasks = service();
  expect((await http(new URL("/v1/connections", server.url))).status).toBe(401);
  for (const url of [
    "http://example.org/mcp",
    "https://user:password@example.org/mcp",
    "file:///etc/passwd",
    "",
  ]) {
    expect((await connect(url)).status).toBe(400);
  }
  expect((await connect(tasks.url)).status).toBe(200);
  expect((await connect(service().url)).status).toBe(409);
  expect(
    (
      await connect(`${tasks.origin}/nothing`, {
        name: "Nothing",
      })
    ).status,
  ).toBe(502);

  const [{ id }] = await connections();
  const renamed = await call(`/v1/connections/${id}`, "PATCH", {
    name: "Work",
  });
  expect(renamed.headers.get("cache-control")).toBe("no-store");
  expect(await renamed.json()).toMatchObject({
    name: "Work",
  });
  expect((await call(`/v1/connections/${id}`, "DELETE")).status).toBe(200);
  expect((await call(`/v1/connections/${id}`, "DELETE")).status).toBe(404);
});

test("without a storage key, open services work and sign-in explains itself", async () => {
  await server.close();
  server = await start("");
  const tasks = service({
    access: "optional",
  });
  const added = await (await connect(tasks.url)).json();
  expect(added).toMatchObject({
    status: "ready",
    canSignIn: false,
  });
  const locked = service({
    access: "required",
  });
  const blocked = await connect(locked.url, {
    name: "Locked",
  });
  expect(blocked.status).toBe(503);
  const refused = await call(`/v1/connections/${added.id}/sign-in`, "POST", {});
  expect(refused.status).toBe(503);
  expect(await refused.json()).toMatchObject({
    error: "sign_in_disabled",
  });
});
