import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../../../apps/server/src/index.ts";

test("Internet access defaults off and accepts only one authenticated Boolean setting", async () => {
  const directory = await mkdtemp(join(tmpdir(), "homeward-web-"));
  const token = randomUUID();
  const options = {
    dataDirectory: directory,
    host: "127.0.0.1",
    modelId: "ollama/example",
    token,
    port: 0,
  };
  let server = await startServer(options);
  const headers = {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
  };
  const request = (body?: unknown) =>
    fetch(new URL("/v1/permissions", server.url), {
      headers,
      method: body === undefined ? "GET" : "PATCH",
      body: JSON.stringify(body),
    });
  const off = {
    internet: false,
  };
  const on = {
    internet: true,
  };

  try {
    const unauthorized = await fetch(new URL("/v1/permissions", server.url), {
      method: "PATCH",
      body: JSON.stringify(on),
    });
    expect(unauthorized.status).toBe(401);
    expect(await (await request()).json()).toEqual(off);

    for (const body of [
      {
        webSearch: true,
      },
      {
        webRead: true,
      },
      {
        internet: 1,
      },
      {
        ...on,
        other: true,
      },
      null,
    ]) {
      expect((await request(body)).status).toBe(400);
    }

    expect(await (await request()).json()).toEqual(off);
    expect(await (await request(on)).json()).toEqual(on);
    await server.close();
    server = await startServer(options);
    expect(await (await request()).json()).toEqual(on);
    expect(await (await request(off)).json()).toEqual(off);
    expect(await (await request()).json()).toEqual(off);
  } finally {
    await server.close();
    await rm(directory, {
      recursive: true,
      force: true,
    });
  }
});
