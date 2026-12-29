import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type RunningServer, startServer } from "../../../apps/server/src/index.ts";
import { mockOllama } from "./fixtures/ollama.ts";

const token = randomUUID();
const http = globalThis.fetch;
let directory: string;
let server: RunningServer;
let previousSecret: string | undefined;

function response(delta: Record<string, unknown>, finishReason: string) {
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

function tool(name: string, args: Record<string, unknown>) {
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

async function completed(chat: string) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const snapshot = await (await request(`${chat}?nerd=1&tools=paired`)).json();
    if (snapshot.status === "idle" && snapshot.messages.at(-1)?.text === "Done") {
      return snapshot;
    }

    await Bun.sleep(10);
  }

  throw new Error("No completed reply");
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "homeward-coding-"));
  previousSecret = process.env.HOMEWARD_SERVER_TEST_SECRET;
  process.env.HOMEWARD_SERVER_TEST_SECRET = "server-secret";
  server = await startServer({
    dataDirectory: directory,
    host: "127.0.0.1",
    modelId: "ollama/example",
    port: 0,
    token,
  });
});

afterEach(async () => {
  await server.close();
  globalThis.fetch = http;
  if (previousSecret === undefined) {
    delete process.env.HOMEWARD_SERVER_TEST_SECRET;
  } else {
    process.env.HOMEWARD_SERVER_TEST_SECRET = previousSecret;
  }
  await rm(directory, {
    recursive: true,
    force: true,
  });
});

test("agents can discover, inspect and reuse a workspace script on request with existing tools", async () => {
  const script = "scripts/notes.sh";
  const output = "local notes ready";
  const done = () =>
    response(
      {
        content: "Done",
      },
      "stop",
    );
  const replies = [
    tool("write", {
      path: script,
      content: "printf 'local %s ready\\n' notes",
    }),
    done(),
    tool("bash", {
      command: "ls scripts",
    }),
    tool("read", {
      path: script,
    }),
    tool("bash", {
      command: `bash ${script}`,
    }),
    done(),
  ];
  const calls: string[] = [];
  globalThis.fetch = mockOllama(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(await new Request(input, init).text());
    const reply = replies.shift();
    if (!reply) throw new Error("Unexpected model request");
    return reply;
  }, http);

  const chat = "/v1/conversations/1";
  await request(`${chat}/messages`, "POST", {
    text: "Save a local script for the notes status.",
  });
  await completed(chat);
  expect(calls).toHaveLength(2);
  expect(calls[0]).toContain("suggest a routine or reusable script once");
  expect(calls[0]).toContain("inspect with read before reuse");
  expect(calls[0]).toContain("scripts/");
  expect(calls[1]).not.toContain(output);

  await request(`${chat}/messages`, "POST", {
    text: "Find and run the notes status script.",
  });
  await completed(chat);
  expect(calls).toHaveLength(6);
  expect(JSON.parse(calls[3] ?? "").messages.at(-1).content).toContain("notes.sh");
  expect(JSON.parse(calls[4] ?? "").messages.at(-1).content).toContain("printf");
  expect(JSON.parse(calls[5] ?? "").messages.at(-1).content).toContain(output);
  expect(JSON.parse(calls[5] ?? "").tools).toEqual(JSON.parse(calls[0] ?? "").tools);
});

test("agents learn where the user's files are only when the server is told", async () => {
  const calls: string[] = [];
  globalThis.fetch = mockOllama(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(await new Request(input, init).text());
    return response(
      {
        content: "Done",
      },
      "stop",
    );
  }, http);
  const ask = async () => {
    await request("/v1/conversations/1/messages", "POST", {
      text: "Where are my files?",
    });
    await completed("/v1/conversations/1");
    return JSON.parse(calls.at(-1) ?? "").messages[0].content;
  };

  expect(await ask()).not.toContain("The user's own files");
  await server.close();

  process.env.HOMEWARD_USER_HOME = "/Users/example";
  try {
    server = await startServer({
      dataDirectory: directory,
      host: "127.0.0.1",
      modelId: "ollama/example",
      port: 0,
      token,
    });
  } finally {
    delete process.env.HOMEWARD_USER_HOME;
  }
  expect(await ask()).toContain("Downloads, are in /Users/example.");
});

test("agents can edit files and run a shell with Homeward-owned Pi configuration", async () => {
  const workspace = join(directory, "agents", "1", "workspace");
  const calls: Record<string, unknown>[] = [];
  const replies = [
    tool("write", {
      path: "note.txt",
      content: "from write",
    }),
    tool("edit", {
      path: "note.txt",
      edits: [
        {
          oldText: "from write",
          newText: "from edit",
        },
      ],
    }),
    tool("read", {
      path: "note.txt",
    }),
    tool("bash", {
      command:
        "printf '\\nfrom shell\\n' >> note.txt; printf '%s\\n%s\\n%s\\n' \"$PWD\" \"$HOME\" \"$PI_CODING_AGENT_DIR\" > environment.txt; if [ -n \"$HOMEWARD_SERVER_TEST_SECRET\" ]; then printf 'leaked\\n'; else printf 'unset\\n'; fi >> environment.txt; printf '%s\\n' \"$PATH\" | grep -c home/.local/bin >> environment.txt",
    }),
    response(
      {
        content: "Done",
      },
      "stop",
    ),
  ];

  globalThis.fetch = mockOllama(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(JSON.parse(await new Request(input, init).text()));
    const reply = replies.shift();
    if (!reply) throw new Error("Unexpected model request");
    return reply;
  }, http);

  const accepted = await request("/v1/conversations/1/messages", "POST", {
    text: "Create a note and inspect your environment.",
    utcOffsetMinutes: 0,
  });
  expect(accepted.status).toBe(202);
  await completed("/v1/conversations/1");

  expect(await readFile(join(workspace, "note.txt"), "utf8")).toBe("from edit\nfrom shell\n");
  expect((await readFile(join(workspace, "environment.txt"), "utf8")).trim().split("\n")).toEqual([
    await realpath(workspace),
    join(directory, "agents", "1", "home"),
    join(directory, "agents", "1", "pi"),
    "unset",
    "1",
  ]);
  expect(calls).toHaveLength(5);
  expect(JSON.stringify(calls[3])).toContain("from edit");
  expect(
    (
      (calls[0].tools as {
        function: {
          name: string;
        };
      }[]) ?? []
    ).map((item) => item.function.name),
  ).toEqual([
    "read",
    "write",
    "edit",
    "bash",
    "use_connection",
    "manage_connections",
    "use_device",
    "helper",
    "list_agents",
    "message_agent",
    "list_routines",
    "save_routine",
    "control_routine",
    "send_message",
  ]);
});
