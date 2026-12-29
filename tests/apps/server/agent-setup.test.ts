import { afterEach, beforeEach, expect, test } from "bun:test";
import { createCipheriv, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type RunningServer, startServer } from "../../../apps/server/src/index.ts";
import { mcpServer } from "./fixtures/mcp.ts";
import { mockOllama } from "./fixtures/ollama.ts";

const http = globalThis.fetch;
const token = randomUUID();
const providerKey = randomBytes(32).toString("hex");
const replies: Response[] = [];
const requests: {
  messages: {
    role: string;
    content: string;
  }[];
}[] = [];
let directory: string;
let server: RunningServer;

function start() {
  return startServer({
    dataDirectory: directory,
    providerKey,
    host: "127.0.0.1",
    port: 0,
    modelId: "ollama/example",
    token,
  });
}

async function restart(change?: () => Promise<void>) {
  await server.close();
  await change?.();
  server = await start();
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "homeward-setup-"));
  replies.length = 0;
  requests.length = 0;
  server = await start();
  globalThis.fetch = mockOllama(async (input, init) => {
    const request = new Request(input, init);
    if (new URL(request.url).port !== "11434") return http(input, init);
    if (request.url.endsWith("/api/show")) return Response.json({});
    requests.push(await request.json());
    const next = replies.shift();
    if (!next) throw new Error("Unexpected model request");
    return next;
  }, http);
});

afterEach(async () => {
  globalThis.fetch = http;
  await server.close();
  await rm(directory, {
    recursive: true,
    force: true,
  });
});

async function call(path: string, method = "GET", body?: object) {
  const response = await http(new URL(`/v1/${path}`, server.url), {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "idempotency-key": randomUUID(),
    },
    ...(body && {
      body: JSON.stringify(body),
    }),
  });
  const text = await response.text();
  return {
    status: response.status,
    body: text ? JSON.parse(text) : undefined,
  };
}

async function newAgent(title: string): Promise<string> {
  return (
    await call("conversations", "POST", {
      title,
    })
  ).body.id;
}

function setInternet(agent: string, internet: boolean) {
  return call(`conversations/${agent}/settings`, "PATCH", {
    internet,
  });
}

async function hasInternet(agent: string) {
  return (await call(`conversations/${agent}/settings`)).body.internet;
}

function saveSecret(agent: string, value: string) {
  return call("secrets", "POST", {
    agent,
    collection: "Mail",
    name: "Token",
    value,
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
  });
  return new Response(`data: ${event}\n\ndata: [DONE]\n\n`, {
    headers: {
      "content-type": "text/event-stream",
    },
  });
}

async function run(agent: string, name: string, args: object) {
  replies.push(
    response(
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
    ),
    response(
      {
        content: "Done",
      },
      "stop",
    ),
  );
  await call(`conversations/${agent}/messages`, "POST", {
    text: "Go",
  });
  for (let attempt = 0; attempt < 300; attempt++) {
    const { status } = (await call(`conversations/${agent}`)).body;
    if (!replies.length && status === "idle")
      return requests.at(-1)?.messages.findLast(({ role }) => role === "tool")?.content;
    await Bun.sleep(10);
  }
  throw new Error("The agent did not finish");
}

function shell(agent: string, command: string) {
  return run(agent, "bash", {
    command,
  });
}

function sealed(purpose: string, domain: string, text: string) {
  const key = hkdfSync("sha256", Buffer.from(providerKey, "hex"), "", purpose, 32);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(key), nonce);
  cipher.setAAD(Buffer.from(domain));
  return Buffer.concat([
    nonce,
    cipher.update(text),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
}

function shareSecret(value: string) {
  const id = randomUUID();
  const entries = [
    {
      id,
      collection: "Mail",
      name: "Token",
      requestedBy: "1",
      sealed: sealed("clef.secrets.v1", `clef.secrets.value.v1:${id}`, value).toString("base64"),
    },
  ];
  const db = new DatabaseSync(join(directory, "secrets.sqlite"));
  db.exec("CREATE TABLE secrets (id INTEGER PRIMARY KEY CHECK(id = 1), data BLOB NOT NULL)");
  db.prepare("INSERT INTO secrets VALUES (1, ?)").run(
    sealed("clef.secrets.v1", "clef.secrets.catalog.v1", JSON.stringify(entries)),
  );
  db.close();
}

async function shareConnections(url: string, access: string) {
  const path = join(directory, "connections.sqlite");
  await rm(path);
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE connections (
    id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE, url TEXT NOT NULL,
    headers TEXT NOT NULL, added_by TEXT, status TEXT NOT NULL, can_sign_in INTEGER NOT NULL,
    signed_in INTEGER NOT NULL DEFAULT 0, credentials BLOB
  ) STRICT`);
  const insert = db.prepare(
    "INSERT INTO connections VALUES (?, ?, ?, '{}', '1', 'ready', 1, 1, ?)",
  );
  for (const [name, address] of [
    [
      "Tasks",
      url,
    ],
    [
      "Exa",
      "https://mcp.exa.ai/mcp?login&tools=web_search_advanced_exa",
    ],
  ] as const) {
    const id = randomUUID();
    const credentials = {
      registration: "dcr",
      state: {
        serverUrl: address,
        tokens: {
          access_token: access,
          token_type: "Bearer",
        },
      },
    };
    insert.run(
      id,
      name,
      address,
      sealed(
        "clef.connections.v1",
        `clef.connections.credentials.v1:${id}`,
        JSON.stringify(credentials),
      ),
    );
  }
  db.close();
}

async function shareHome() {
  const home = join(directory, "home");
  await mkdir(join(home, ".cache"), {
    recursive: true,
  });
  await mkdir(join(directory, "pi"));
  await writeFile(join(home, "sign-in"), "shared account");
  await writeFile(join(home, ".cache", "large"), "download");
  await writeFile(join(directory, "pi", "settings.json"), "{}");
  await symlink("sign-in", join(home, "latest"));
}

test("Internet access belongs to one agent and a new agent starts like the others", async () => {
  const first = await newAgent("First");
  expect(await hasInternet(first)).toBe(false);
  expect((await setInternet(first, true)).body.internet).toBe(true);
  expect(await hasInternet("1")).toBe(false);

  const second = await newAgent("Second");
  expect(await hasInternet(second)).toBe(true);
  await setInternet(second, false);
  await restart();
  expect(await hasInternet(first)).toBe(true);
  expect(await hasInternet(second)).toBe(false);

  const page = {
    code: "return 1",
  };
  expect(await run(first, "codemode", page)).toBe("1");
  expect(JSON.stringify(requests[0])).toContain("Internet access is on");
  await run(second, "codemode", page);
  expect(JSON.stringify(requests[2])).toContain("Internet access is off");
  expect(JSON.stringify(requests[2])).not.toContain('"name":"codemode"');
});

test("an agent uses only its own secrets and home folder", async () => {
  const other = await newAgent("Other");
  await saveSecret("1", "first value");
  expect((await saveSecret(other, "second value")).body.secrets).toHaveLength(1);
  expect((await saveSecret("999", "value")).status).toBe(404);

  const check = 'test "$MAIL_TOKEN" = "first value" && echo same || echo different; touch ~/mine';
  expect(await shell("1", check)).toContain("same");
  expect(await shell(other, check)).toContain("different");
  expect(await shell("1", "echo ~; echo $TMPDIR")).toContain(join(directory, "agents", "1"));

  const [{ id }] = (await call(`secrets?agent=${other}`)).body.secrets;
  expect((await call(`secrets/${id}`, "DELETE")).body.secrets).toEqual([]);
  expect((await call("secrets?agent=1")).body.secrets).toHaveLength(1);
});

test("two agents connect the same service apart, and deleting an agent forgets its setup", async () => {
  const tasks = mcpServer();
  try {
    const other = await newAgent("Other");
    await setInternet("1", true);
    await setInternet(other, true);
    const offer = {
      name: "Tasks",
      url: tasks.url,
    };
    expect((await call("connections", "POST", offer)).status).toBe(400);
    const own = (await call("connections?agent=1", "POST", offer)).body;
    const theirs = (await call(`connections?agent=${other}`, "POST", offer)).body;
    expect(theirs.id).not.toBe(own.id);
    await saveSecret(other, "value");

    expect((await call(`conversations/${other}`, "DELETE")).status).toBe(200);
    expect((await call(`connections?agent=${other}`)).status).toBe(404);
    expect((await call(`connections/${theirs.id}`, "DELETE")).status).toBe(404);
    expect((await call(`secrets?agent=${other}`)).status).toBe(404);
    expect((await call("connections?agent=1")).body.connections).toHaveLength(1);
  } finally {
    await tasks.stop();
  }
});

test("an upgrade gives every agent its own copy of what they shared", async () => {
  const tasks = mcpServer({
    access: "required",
  });
  const access = randomUUID();
  tasks.tokens.add(access);
  try {
    const other = await newAgent("Other");
    await setInternet(other, true);
    await restart(async () => {
      shareSecret("shared value");
      await shareConnections(tasks.url, access);
      await shareHome();
    });

    for (const agent of [
      "1",
      other,
    ]) {
      expect((await call(`secrets?agent=${agent}`)).body.secrets).toMatchObject([
        {
          collection: "Mail",
          name: "Token",
        },
      ]);
      expect((await call(`connections?agent=${agent}`)).body.connections).toMatchObject([
        {
          name: "Tasks",
          status: "ready",
          signedIn: true,
        },
      ]);
      const own = join(directory, "agents", agent);
      expect(await readFile(join(own, "home", "latest"), "utf8")).toBe("shared account");
      expect(await readlink(join(own, "home", "latest"))).toBe("sign-in");
      expect(await Bun.file(join(own, "home", ".cache", "large")).exists()).toBe(false);
      expect(await readFile(join(own, "pi", "settings.json"), "utf8")).toBe("{}");
    }
    expect((await call("connections")).body.connections).toMatchObject([
      {
        name: "Exa",
        signedIn: true,
      },
    ]);
    expect(await shell(other, 'test "$MAIL_TOKEN" = "shared value" && echo same')).toContain(
      "same",
    );

    const [first] = (await call("connections?agent=1")).body.connections;
    await setInternet("1", true);
    expect((await call(`connections/${first.id}/sign-in`, "DELETE")).body).toMatchObject({
      status: "signIn",
      signedIn: false,
    });
    const listed = {
      connection: "Tasks",
      tool: "list_tasks",
    };
    await run(other, "use_connection", listed);
    expect(tasks.calls.at(-1)?.authorization).toBe(`Bearer ${access}`);

    const later = await newAgent("Later");
    await restart();
    expect((await call(`secrets?agent=${later}`)).body.secrets).toEqual([]);
    expect((await call(`connections?agent=${later}`)).body.connections).toEqual([]);
    expect(await Bun.file(join(directory, "agents", later, "home", "sign-in")).exists()).toBe(
      false,
    );
  } finally {
    await tasks.stop();
  }
});
