import assert from "node:assert/strict";
import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseStatusResponse } from "@clef/protocol";
import { startServer } from "../../apps/server/src/index.ts";

const token = "test-token-with-at-least-thirty-two-characters";

test("the server opens Pi Durable on SQLite and serves authenticated status", async (context) => {
  const dataDirectory = await mkdtemp(join(tmpdir(), "clef-server-"));
  const server = await startServer({
    dataDirectory,
    host: "127.0.0.1",
    port: 0,
    token,
  });
  context.after(async () => {
    await server.close();
  });

  const unauthorized = await fetch(new URL("/v1/status", server.url));
  assert.equal(unauthorized.status, 401);

  const authorized = await fetch(new URL("/v1/status", server.url), {
    headers: {
      authorization: `Bearer ${token}`,
    },
  });
  assert.equal(authorized.status, 200);
  assert.deepEqual(parseStatusResponse(await authorized.json()), {
    status: "ok",
    version: 1,
  });
  await stat(join(dataDirectory, "agent.sqlite"));
});
