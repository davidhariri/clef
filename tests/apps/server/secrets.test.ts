import { afterEach, beforeEach, expect, test } from "bun:test";
import { createDecipheriv, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { lstat, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type RunningServer, startServer } from "../../../apps/server/src/index.ts";
import { mockOllama } from "./fixtures/ollama.ts";

const http = globalThis.fetch;
const token = randomUUID();
const providerKey = randomBytes(32).toString("hex");
const route = "/v1/secrets";
const list = `${route}?agent=1`;
const labels = {
  collection: "Test accounts",
  name: "SYNTHETIC_SECRET",
};
const secret = {
  ...labels,
  agent: "1",
  value: `  ${randomUUID()} 🌐\n`,
};
let directory: string;
let path: string;
let server: RunningServer | undefined;

async function start(key?: string) {
  await server?.close();
  server = undefined;
  server = await startServer({
    dataDirectory: directory,
    host: "127.0.0.1",
    modelId: "ollama/example",
    port: 0,
    token,
    providerKey: key,
  });
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "homeward-secrets-"));
  path = join(directory, "secrets.sqlite");
  await start(providerKey);
});

afterEach(async () => {
  globalThis.fetch = http;
  await server?.close();
  server = undefined;
  await rm(directory, {
    recursive: true,
    force: true,
  });
});

function request(
  method = "GET",
  body?: unknown,
  url = method === "GET" ? list : route,
  bearer = token,
) {
  if (!server) throw new Error("Not started");
  return http(new URL(url, server.url), {
    method,
    headers: {
      authorization: `Bearer ${bearer}`,
      "content-type": "application/json",
      "idempotency-key": randomUUID(),
    },
    body: Buffer.isBuffer(body) ? body : JSON.stringify(body),
  });
}

async function result(response: Response, status = 200) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const text = await response.text();
  expect(text).not.toContain(secret.value.trim());
  expect(text).not.toContain(providerKey);
  expect(text).not.toContain(directory);
  return JSON.parse(text);
}

function decrypt(data: Uint8Array, domain: string) {
  const key = hkdfSync("sha256", Buffer.from(providerKey, "hex"), "", "clef.secrets.v1", 32);
  const cipher = createDecipheriv("aes-256-gcm", Buffer.from(key), data.subarray(0, 12));
  cipher.setAAD(Buffer.from(domain));
  cipher.setAuthTag(data.subarray(-16));
  return Buffer.concat([
    cipher.update(data.subarray(12, -16)),
    cipher.final(),
  ]).toString();
}

function savedValues() {
  const db = new DatabaseSync(path, {
    readOnly: true,
  });
  try {
    const data = db.prepare("SELECT data FROM secrets").get()?.data;
    if (!(data instanceof Uint8Array)) throw new Error("Missing catalog");
    const catalog = decrypt(data, "clef.secrets.catalog.v1");
    expect(catalog).not.toContain(secret.value.trim());
    return JSON.parse(catalog).map(({ sealed, id }: { sealed: string; id: string }) =>
      decrypt(Buffer.from(sealed, "base64"), `clef.secrets.value.v1:${id}`),
    );
  } finally {
    db.close();
  }
}

test("secrets require authentication for every operation and have no value retrieval route", async () => {
  const { secrets } = await result(await request("POST", secret));
  const item = `${route}/${secrets[0].id}`;
  for (const method of [
    "GET",
    "POST",
    "PUT",
    "DELETE",
  ]) {
    const url = [
      "GET",
      "POST",
    ].includes(method)
      ? route
      : item;
    expect((await request(method, undefined, url, randomUUID())).status).toBe(401);
  }

  await result(await request("GET", undefined, item), 405);
  for (const url of [
    `${item}/value`,
    `${route}?values=1`,
    `${route}/unknown`,
  ]) {
    expect((await request("GET", undefined, url)).status).toBe(404);
  }
  expect(await result(await request())).toEqual({
    secrets,
  });
});

test("collection names group metadata only, rotation invalidates stale writes and deletion persists", async () => {
  expect(await result(await request())).toEqual({
    secrets: [],
  });
  const first = await result(
    await request("POST", {
      ...secret,
      name: ` ${secret.name} `,
    }),
  );
  const id = first.secrets[0].id;
  expect(first).toEqual({
    secrets: [
      {
        id,
        ...labels,
      },
    ],
  });
  expect((await lstat(path)).mode & 0o777).toBe(0o600);
  expect(savedValues()).toEqual([
    secret.value,
  ]);
  await start(providerKey);
  expect(await result(await request())).toEqual(first);
  await result(await request("POST", secret), 409);

  const other = await result(
    await request("POST", {
      ...secret,
      collection: "Another",
    }),
  );
  expect(other.secrets).toHaveLength(2);
  const item = `${route}/${id}`;
  const value = randomUUID();
  const rotated = await result(
    await request(
      "PUT",
      {
        value,
      },
      item,
    ),
  );
  const next = rotated.secrets[1].id;
  expect(next).not.toBe(id);
  expect(rotated).toEqual({
    secrets: [
      other.secrets[1],
      {
        id: next,
        ...labels,
      },
    ],
  });
  expect(savedValues()).toEqual([
    secret.value,
    value,
  ]);
  await result(await request("DELETE", undefined, item), 409);
  await result(
    await request(
      "PUT",
      {
        value,
      },
      item,
    ),
    409,
  );

  for (const file of await readdir(directory, {
    recursive: true,
  })) {
    const location = join(directory, file);
    if (!(await lstat(location)).isFile()) continue;
    const bytes = await readFile(location);
    for (const text of [
      secret.value.trim(),
      value,
      labels.name,
      labels.collection,
      providerKey,
    ]) {
      expect(bytes.includes(text)).toBe(false);
    }
  }

  for (const entry of rotated.secrets) {
    await result(await request("DELETE", undefined, `${route}/${entry.id}`));
  }
  await start(providerKey);
  expect(await result(await request())).toEqual({
    secrets: [],
  });
  expect(savedValues()).toEqual([]);
});

test("secret validation rejects malformed input and bounds names, values and total storage", async () => {
  const item = `${route}/${randomUUID()}`;
  await result(await request("DELETE", undefined, item), 409);
  for (const body of [
    null,
    {},
    secret.value,
    {
      ...secret,
      name: "",
    },
    {
      ...secret,
      collection: "  ",
    },
    {
      ...secret,
      name: "Test\nname",
    },
    {
      ...secret,
      collection: "a".repeat(65),
    },
    {
      ...secret,
      value: 42,
    },
    {
      ...secret,
      value: "  ",
    },
    {
      ...secret,
      value: "\ud800",
    },
    {
      ...secret,
      share: true,
    },
    Buffer.from('{"value":"\xff"}', "latin1"),
  ]) {
    await result(await request("POST", body), 400);
  }
  await result(await request("PUT", secret, item), 400);
  const limit = "🌐".repeat(1024);
  for (const value of [
    `${limit}x`,
    "a".repeat(32768),
  ]) {
    await result(
      await request("POST", {
        ...secret,
        value,
      }),
      413,
    );
  }
  expect(await result(await request())).toEqual({
    secrets: [],
  });
  const { secrets } = await result(
    await request("POST", {
      ...secret,
      name: "x".repeat(64),
      value: limit,
    }),
  );
  for (let i = 1; i < 100; i++) {
    await result(
      await request("POST", {
        ...secret,
        name: String(i),
      }),
    );
  }
  expect((await result(await request("POST", secret), 409)).error).toBe("secrets_full");
  await result(
    await request(
      "PUT",
      {
        value: limit,
      },
      `${route}/${secrets[0].id}`,
    ),
  );
});

test("missing or mismatched keys and damaged catalogs never expose or overwrite existing secrets", async () => {
  const first = await result(await request("POST", secret));
  const item = `${route}/${first.secrets[0].id}`;
  async function locked(code: string) {
    const before = await readFile(path);
    for (const response of [
      await request(),
      await request("POST", secret),
      await request(
        "PUT",
        {
          value: secret.value,
        },
        item,
      ),
      await request("DELETE", undefined, item),
    ]) {
      expect((await result(response, 503)).error).toBe(code);
    }
    expect(await readFile(path)).toEqual(before);
  }

  await start();
  await locked("secrets_disabled");
  await start(randomBytes(32).toString("hex"));
  await locked("secrets_locked");
  await start(providerKey);
  expect(await result(await request())).toEqual(first);

  const db = new DatabaseSync(path);
  db.exec("UPDATE secrets SET data = zeroblob(length(data))");
  db.close();
  await locked("secrets_locked");
  await writeFile(path, "");
  await locked("secrets_locked");
});

test("saved secrets stay out of model requests, the shell environment and chat snapshots", async () => {
  await result(await request("POST", secret));
  const calls: string[] = [];
  const tool = {
    index: 0,
    id: randomUUID(),
    type: "function",
    function: {
      name: "bash",
      arguments: JSON.stringify({
        command:
          'if [ -z "$SYNTHETIC_SECRET" ]; then printf "not%s" shared; else printf unexpected; fi',
      }),
    },
  };
  globalThis.fetch = mockOllama(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(await new Request(input, init).text());
    const first = calls.length === 1;
    const event = JSON.stringify({
      id: "example",
      object: "chat.completion.chunk",
      created: 100,
      model: "example",
      choices: [
        {
          index: 0,
          delta: first
            ? {
                role: "assistant",
                tool_calls: [
                  tool,
                ],
              }
            : {
                role: "assistant",
                content: "Done",
              },
          finish_reason: first ? "tool_calls" : "stop",
        },
      ],
    });
    return new Response(`data: ${event}\n\ndata: [DONE]\n\n`, {
      headers: {
        "content-type": "text/event-stream",
      },
    });
  }, http);

  const chat = "/v1/conversations/1";
  expect(
    (
      await request(
        "POST",
        {
          text: "Check the environment",
        },
        `${chat}/messages`,
      )
    ).status,
  ).toBe(202);
  for (let attempt = 0; attempt < 150; attempt++) {
    const snapshot = await (await request("GET", undefined, `${chat}?nerd=1&tools=paired`)).text();
    expect(snapshot).not.toContain(secret.value.trim());
    if (JSON.parse(snapshot).messages.at(-1)?.text === "Done") {
      expect(calls).toHaveLength(2);
      expect(calls[0]).not.toContain(labels.name);
      expect(calls[1]).toContain("notshared");
      expect(snapshot).toContain("notshared");
      for (const body of calls) {
        expect(body).not.toContain(secret.value.trim());
        expect(body).not.toContain(labels.collection);
        expect(body).not.toContain(providerKey);
      }
      return;
    }
    await Bun.sleep(10);
  }
  throw new Error("No completed reply");
});

function modelReply(delta: object, finish: string) {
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

type Call = [
  name: string,
  args: object,
];

function toolReply([name, args]: Call) {
  return modelReply(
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

async function runTools(calls: Call[]) {
  const requests: string[] = [];
  globalThis.fetch = mockOllama(async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(await new Request(input, init).text());
    const call = calls[requests.length - 1];
    if (call) return toolReply(call);
    return modelReply(
      {
        content: "Done",
      },
      "stop",
    );
  }, http);

  const chat = "/v1/conversations/1";
  const sent = await request(
    "POST",
    {
      text: "Use the secret",
    },
    `${chat}/messages`,
  );
  expect(sent.status).toBe(202);

  for (let attempt = 0; attempt < 400; attempt++) {
    const snapshot = await (await request("GET", undefined, `${chat}?nerd=1&tools=paired`)).text();
    expect(snapshot).not.toContain(secret.value.trim());
    if (JSON.parse(snapshot).status === "idle" && requests.length > calls.length) {
      const messages: {
        role: string;
        content: unknown;
      }[] = JSON.parse(requests.at(-1) ?? "{}").messages;
      return {
        results: messages
          .filter(({ role }) => role === "tool")
          .slice(-calls.length)
          .map(({ content }) => JSON.stringify(content)),
        everything: `${snapshot}${requests.join("")}`,
      };
    }
    await Bun.sleep(10);
  }
  throw new Error("No completed reply");
}

const variable = "TEST_ACCOUNTS_SYNTHETIC_SECRET";

function shell(command: string): Call {
  return [
    "bash",
    {
      command,
    },
  ];
}

const listSecrets: Call = [
  "list_secrets",
  {},
];

test("commands get only the saved secrets they name, and their output hides the values", async () => {
  await result(await request("POST", secret));
  await result(
    await request("POST", {
      ...labels,
      agent: "1",
      name: "other",
      value: "unrelated-value",
    }),
  );
  const { results, everything } = await runTools([
    listSecrets,
    shell(`printf %s "$${variable}" | wc -c; printenv | grep -q unrelated || echo alone`),
    shell(`echo "out:$${variable}"; echo "err:$${variable}" >&2`),
    shell(
      `v=$(echo $${variable}); printf %s "split:\${v:0:9}"; sleep 0.2; printf '%s:end' "\${v:9}"`,
    ),
    shell("printenv | grep -q TEST_ACC || echo unset"),
    shell(`for i in $(seq 3000); do echo "$i" $${variable}; done`),
  ]);

  expect(results[0]).toContain(variable);
  expect(results[0]).toContain("TEST_ACCOUNTS_OTHER");
  expect(results[1]).toContain(String(Buffer.byteLength(secret.value)));
  expect(results[1]).toContain("alone");
  expect(results[2]?.match(/\[secret\]/g)).toHaveLength(2);
  expect(results[3]).toContain("split:[secret]:end");
  expect(results[4]).toContain("unset");
  expect(results[5]).toContain("3000 [secret]");
  expect(everything).not.toContain(secret.value.trim());
  expect(everything).not.toContain("unrelated-value");

  for (const file of await readdir(directory, {
    recursive: true,
  })) {
    const location = join(directory, file);
    if (!(await lstat(location)).isFile()) continue;
    expect((await readFile(location)).includes(secret.value.trim())).toBe(false);
  }
});

test("commands follow replaced and deleted secrets and never guess between equal variables", async () => {
  const same = (text: string) =>
    shell(`test "$${variable}" = "${text}" && echo same || echo different`);
  const { secrets } = await result(await request("POST", secret));
  await result(
    await request(
      "PUT",
      {
        value: "replacement",
      },
      `${route}/${secrets[0].id}`,
    ),
  );
  const replaced = await runTools([
    same("replacement"),
  ]);
  expect(replaced.results[0]).toContain("same");

  const twins = await result(
    await request("POST", {
      ...secret,
      collection: "test-accounts",
    }),
  );
  const shared = await runTools([
    same(""),
    listSecrets,
  ]);
  expect(shared.results[0]).toContain("same");
  expect(shared.results[1]).not.toContain(variable);

  for (const { id } of twins.secrets) {
    await result(await request("DELETE", undefined, `${route}/${id}`));
  }
  const empty = await runTools([
    same(""),
    listSecrets,
  ]);
  expect(empty.results[0]).toContain("same");
  expect(empty.results[1]).toContain("No saved secrets");
});

test("secrets reject values that a command cannot receive", async () => {
  await result(
    await request("POST", {
      ...secret,
      value: "a\0b",
    }),
    400,
  );
});
