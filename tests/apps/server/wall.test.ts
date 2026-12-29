import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { type AddressInfo, createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { type RunningServer, startServer } from "../../../apps/server/src/index.ts";
import { mockOllama } from "./fixtures/ollama.ts";

const separated = test.skipIf(process.platform !== "darwin");
const token = randomUUID();
const http = globalThis.fetch;
let directory: string;
let server: RunningServer;
let port: number;

function reply(delta: Record<string, unknown>, finishReason: string) {
  const event = JSON.stringify({
    id: "example",
    object: "chat.completion.chunk",
    created: 100,
    model: "example",
    choices: [
      {
        index: 0,
        delta: {
          role: "assistant",
          ...delta,
        },
        finish_reason: finishReason,
      },
    ],
  });
  return new Response(`data: ${event}\n\ndata: [DONE]\n\n`, {
    headers: {
      "content-type": "text/event-stream",
    },
  });
}

function request(route: string, method = "GET", body?: unknown, as = token) {
  return http(new URL(route, server.url), {
    method,
    headers: {
      authorization: `Bearer ${as}`,
      "content-type": "application/json",
      "idempotency-key": randomUUID(),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function start() {
  return startServer({
    dataDirectory: directory,
    host: "127.0.0.1",
    modelId: "ollama/example",
    port,
    token,
    providerKey: "a".repeat(64),
    separateAgents: true,
  });
}

async function use(
  agent: string,
  name: string,
  args: Record<string, unknown>,
  as = token,
): Promise<string> {
  let output = "";
  globalThis.fetch = mockOllama(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { messages } = JSON.parse(await new Request(input, init).text());
    const last = messages.at(-1);
    if (last.role === "tool") {
      output = typeof last.content === "string" ? last.content : JSON.stringify(last.content);
      return reply(
        {
          content: "Done",
        },
        "stop",
      );
    }
    return reply(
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
  }, http);
  await request(
    `/v1/conversations/${agent}/messages`,
    "POST",
    {
      text: "Go",
    },
    as,
  );
  for (let attempt = 0; attempt < 500; attempt++) {
    const chat = await (await request(`/v1/conversations/${agent}`, "GET", undefined, as)).json();
    if (output && chat.status === "idle") return output;
    await Bun.sleep(10);
  }
  throw new Error("The agent did not finish");
}

const bash = (agent: string, command: string, as = token) =>
  use(
    agent,
    "bash",
    {
      command,
    },
    as,
  );

async function guest() {
  const { invitation } = await (
    await request("/v1/people", "POST", {
      name: "Nora",
    })
  ).json();
  const joined = await (
    await request("/v1/join", "POST", {
      code: invitation.code,
      device: "iPhone",
    })
  ).json();
  const chats = await request("/v1/conversations", "GET", undefined, joined.token);
  const { conversations } = await chats.json();
  return {
    token: joined.token as string,
    agent: conversations[0].id as string,
  };
}

async function newAgent(title: string): Promise<string> {
  const response = await request("/v1/conversations", "POST", {
    title,
  });
  return (await response.json()).id;
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "homeward-wall-"));
  const free = createServer().listen(0, "127.0.0.1");
  await once(free, "listening");
  ({ port } = free.address() as AddressInfo);
  await new Promise((resolve) => free.close(resolve));
  server = await start();
});

afterEach(async () => {
  await server.close();
  globalThis.fetch = http;
  await rm(directory, {
    recursive: true,
    force: true,
  });
});

separated("an agent can use its own files and instructions with every tool", async () => {
  expect(await bash("1", "echo mine > note.txt && cat note.txt && pwd")).toContain("mine");
  expect(
    await use("1", "read", {
      path: "note.txt",
    }),
  ).toContain("mine");
  await use("1", "write", {
    path: "written.txt",
    content: "from write",
  });
  expect(await bash("1", "cat written.txt")).toContain("from write");
  await bash("1", "echo 'Likes tea' >> ../AGENTS.md");
  const saved = await (await request("/v1/conversations/1/custom-instructions")).json();
  expect(JSON.stringify(saved)).toContain("Likes tea");
  await request("/v1/conversations/1/custom-instructions", "PUT", {
    instructions: "Edited in the app",
  });
  expect(await bash("1", "cat ../AGENTS.md && echo more >> ../AGENTS.md && echo ok")).toContain(
    "ok",
  );
});

separated("an agent cannot open another agent's files or the server's data", async () => {
  const other = await newAgent("Other");
  await bash(other, "echo hidden-note > diary.txt && echo hidden-tool > ~/login");
  const own = join(directory, "agents", other);
  for (const path of [
    join(own, "workspace", "diary.txt"),
    join(own, "home", "login"),
    join(own, "AGENTS.md"),
    join(directory, "conversations.sqlite"),
    join(directory, "secrets.sqlite"),
  ]) {
    await bash("1", `cp '${path}' stolen; ln -s '${path}' link; true`);
    expect(await bash("1", "cat stolen link; true")).not.toContain("hidden-");
    expect(await bash("1", `cat '${path}' || echo refused`)).toContain("refused");
    const read = await use("1", "read", {
      path,
    });
    expect(read).not.toContain("hidden-");
    expect(read).not.toContain("SQLite");
    await bash("1", "rm -f stolen link");
  }
  expect(await bash("1", `ls '${own}' '${directory}' || echo refused`)).toContain("refused");
  await use("1", "write", {
    path: join(own, "workspace", "planted.txt"),
    content: "planted",
  });
  expect(await bash(other, "ls")).not.toContain("planted");
});

separated("an agent cannot read the server's environment or stop the server", async () => {
  const command = `tr '\\0' '\\n' < /proc/${process.pid}/environ; ps eww -p ${process.pid}; kill -9 ${process.pid}; true`;
  process.env.HOMEWARD_WALL_TEST = "server-only-value";
  expect(await bash("1", command)).not.toContain("server-only-value");
  delete process.env.HOMEWARD_WALL_TEST;
  expect((await request("/v1/status")).status).toBe(200);
});

separated("an agent cannot stop another agent's programs", async () => {
  const other = await newAgent("Other");
  const started = await bash(other, "nohup sleep 60 > /dev/null 2>&1 & echo pid=$!");
  const pid = /pid=(\d+)/.exec(started)?.[1];
  expect(await bash("1", `kill -9 ${pid} || echo refused`)).toContain("refused");
  expect(await bash(other, `kill -9 ${pid} && echo stopped`)).toContain("stopped");
});

separated(
  "another person's agent works in its own folder and cannot use the rest of the Mac",
  async () => {
    const { agent, token: nora } = await guest();
    expect(await bash(agent, "echo mine > note.txt && cat note.txt", nora)).toContain("mine");
    expect(
      await use(
        agent,
        "read",
        {
          path: "note.txt",
        },
        nora,
      ),
    ).toContain("mine");
    const personal = join(homedir(), `homeward-wall-${randomUUID()}.txt`);
    await writeFile(personal, "hidden-personal");
    try {
      expect(await bash(agent, `cat '${personal}' || echo refused`, nora)).toContain("refused");
      expect(await bash(agent, `echo x >> '${personal}' || echo refused`, nora)).toContain(
        "refused",
      );
      expect(await bash("1", `cat '${personal}'`)).toContain("hidden-personal");
    } finally {
      await rm(personal);
    }
  },
);

separated("no agent can reach the server, saved keys, login items or other apps", async () => {
  const keys = join(homedir(), "Library", "Keychains");
  const item = join(homedir(), "Library", "LaunchAgents", `homeward-wall-${randomUUID()}.plist`);
  const { agent, token: nora } = await guest();
  for (const [id, as] of [
    [
      "1",
      token,
    ],
    [
      agent,
      nora,
    ],
  ] as const) {
    const refused = async (command: string) =>
      expect(await bash(id, `(${command}) && echo reached || echo refused`, as)).toContain(
        "refused",
      );
    await refused(`curl -s --max-time 5 http://127.0.0.1:${port}/v1/status`);
    await refused(`curl -s --max-time 5 'http://[::1]:${port}/v1/status'`);
    await refused(`curl -s --max-time 5 http://localhost:${port}/v1/status`);
    await refused(`ls '${keys}'`);
    await refused(`touch '${item}'`);
    await refused("open -a Calculator");
    await refused("osascript -e 'tell application \"Finder\" to get name of home'");
  }
  expect(await stat(item).catch(() => undefined)).toBeUndefined();
});

separated("no agent can use a program outside the wall to get around it", async () => {
  const socket = join(tmpdir(), `${randomUUID().slice(0, 8)}.sock`);
  const outside = createServer((client) => client.end("reached-outside")).listen(socket);
  await once(outside, "listening");
  const label = `homeward-wall-${randomUUID()}`;
  const { agent, token: nora } = await guest();
  try {
    for (const [id, as] of [
      [
        "1",
        token,
      ],
      [
        agent,
        nora,
      ],
    ] as const) {
      expect(await bash(id, `nc -U '${socket}' < /dev/null; true`, as)).not.toContain("reached");
      const mark = join(directory, "agents", id, "workspace", "escaped");
      await bash(id, `echo '* * * * * /usr/bin/true ${label}' | crontab -; true`, as);
      await bash(id, `echo '/usr/bin/true ${label}' | at now + 1 minute; true`, as);
      await bash(id, `launchctl submit -l ${label} -- /usr/bin/touch '${mark}'; sleep 1`, as);
      expect(await stat(mark).catch(() => undefined)).toBeUndefined();
      expect(
        await bash(
          id,
          "(nc -lU own.sock > heard &) ; sleep 1; echo mine | nc -U own.sock; cat heard",
          as,
        ),
      ).toContain("mine");
      expect(
        await bash(
          id,
          "curl -sI --max-time 20 https://github.com > /dev/null && echo looked-up",
          as,
        ),
      ).toContain("looked-up");
    }
    const crontab = Bun.spawnSync([
      "crontab",
      "-l",
    ]);
    expect(crontab.stdout.toString()).not.toContain(label);
    const jobs = Bun.spawnSync([
      "launchctl",
      "list",
    ]);
    expect(jobs.stdout.toString()).not.toContain(label);
  } finally {
    outside.close();
    Bun.spawnSync([
      "launchctl",
      "remove",
      label,
    ]);
  }
});

separated("files from an earlier version stay usable after an update", async () => {
  await server.close();
  const file = join(directory, "agents", "1", "workspace", "earlier.txt");
  await Bun.write(file, "from before");
  await writeFile(join(directory, "agents", "1", "AGENTS.md"), "Earlier notes");
  server = await start();
  expect(
    await bash("1", "cat earlier.txt && echo more >> earlier.txt && cat ../AGENTS.md"),
  ).toContain("Earlier notes");
  await server.close();
  server = await start();
  expect(await bash("1", "cat earlier.txt")).toContain("more");
});

separated("a deleted agent leaves no files", async () => {
  const other = await newAgent("Other");
  await bash(other, "echo mine > note.txt");
  await request(`/v1/conversations/${other}`, "DELETE");
  const folder = join(directory, "agents", other);
  for (let attempt = 0; attempt < 200; attempt++) {
    if (!(await stat(folder).catch(() => undefined))) break;
    await Bun.sleep(20);
  }
  expect(await stat(folder).catch(() => undefined)).toBeUndefined();
});
