import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type RunningServer, startServer } from "../../../apps/server/src/index.ts";
import { mockOllama } from "./fixtures/ollama.ts";

const canSeparate =
  process.platform === "darwin" || (process.platform === "linux" && process.getuid?.() === 0);
const separated = test.skipIf(!canSeparate);
const token = randomUUID();
const http = globalThis.fetch;
let directory: string;
let server: RunningServer;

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

function request(route: string, method = "GET", body?: unknown) {
  return http(new URL(route, server.url), {
    method,
    headers: {
      authorization: `Bearer ${token}`,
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
    port: 0,
    token,
    providerKey: "a".repeat(64),
    separateAgents: true,
  });
}

async function use(agent: string, name: string, args: Record<string, unknown>): Promise<string> {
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
  await request(`/v1/conversations/${agent}/messages`, "POST", {
    text: "Go",
  });
  for (let attempt = 0; attempt < 500; attempt++) {
    const chat = await (await request(`/v1/conversations/${agent}`)).json();
    if (output && chat.status === "idle") return output;
    await Bun.sleep(10);
  }
  throw new Error("The agent did not finish");
}

const bash = (agent: string, command: string) =>
  use(agent, "bash", {
    command,
  });

async function newAgent(title: string): Promise<string> {
  const response = await request("/v1/conversations", "POST", {
    title,
  });
  return (await response.json()).id;
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "homeward-wall-"));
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

separated("files from an earlier version stay usable after an update", async () => {
  await server.close();
  await rm(join(directory, "agents", ".last-account"), {
    force: true,
  });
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

separated("a deleted agent leaves no files or programs", async () => {
  const other = await newAgent("Other");
  const started = await bash(other, "nohup sleep 60 > /dev/null 2>&1 & echo pid=$!");
  const pid = Number(/pid=(\d+)/.exec(started)?.[1]);
  await request(`/v1/conversations/${other}`, "DELETE");
  const folder = join(directory, "agents", other);
  for (let attempt = 0; attempt < 200; attempt++) {
    if (!(await stat(folder).catch(() => undefined))) break;
    await Bun.sleep(20);
  }
  expect(await stat(folder).catch(() => undefined)).toBeUndefined();
  if (process.platform === "linux") {
    const state = await Bun.file(`/proc/${pid}/stat`)
      .text()
      .catch(() => "gone Z");
    expect(state).toMatch(/ Z|gone/);
  }
});
