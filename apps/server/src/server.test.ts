import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { statusResponseSchema } from "@clef/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "./server.ts";

const token = "test-token-with-at-least-thirty-two-characters";
let server: RunningServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

describe("server", () => {
  it("opens Pi Durable on SQLite and serves authenticated status", async () => {
    const dataDirectory = await mkdtemp(join(tmpdir(), "clef-server-"));
    server = await startServer({
      dataDirectory,
      host: "127.0.0.1",
      port: 0,
      token,
    });

    const unauthorized = await fetch(new URL("/v1/status", server.url));
    expect(unauthorized.status).toBe(401);

    const authorized = await fetch(new URL("/v1/status", server.url), {
      headers: {
        authorization: `Bearer ${token}`,
      },
    });
    expect(authorized.status).toBe(200);
    expect(statusResponseSchema.parse(await authorized.json())).toEqual({
      status: "ok",
      version: 1,
    });
    await expect(stat(join(dataDirectory, "agent.sqlite"))).resolves.toBeDefined();
  });
});
