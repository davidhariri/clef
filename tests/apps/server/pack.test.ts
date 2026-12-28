import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const token = randomUUID();
let directory: string;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "homeward-pack-"));
  const pack = Bun.spawn(
    [
      process.execPath,
      "run",
      "pack",
      join(directory, "server"),
    ],
    {
      cwd: join(import.meta.dir, "../../.."),
      stdout: "ignore",
      stderr: "ignore",
    },
  );
  expect(await pack.exited).toBe(0);
});

afterAll(() =>
  rm(directory, {
    recursive: true,
    force: true,
  }),
);

test("the packed server runs without its source or packages", async () => {
  const server = Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
      "--no-install",
      join(directory, "server/main.js"),
    ],
    {
      cwd: directory,
      env: {
        HOMEWARD_HOME: join(directory, "home"),
        HOMEWARD_PORT: "0",
        HOMEWARD_TOKEN: token,
        HOMEWARD_MODEL: "ollama/local",
      },
      stdout: "pipe",
      stderr: "inherit",
    },
  );

  try {
    const output = await server.stdout.getReader().read();
    const line = new TextDecoder().decode(output.value);
    expect(line).toMatch(/^\d{4}-\d\d-\d\dT\S+Z info Homeward \d\S+ listening at http/);
    const url = line.split(" at ")[1]?.trim();
    const response = await fetch(`${url}v1/conversations`, {
      headers: {
        authorization: `Bearer ${token}`,
      },
    });
    expect((await response.json()).conversations).toMatchObject([
      {
        title: "Chief",
      },
    ]);
  } finally {
    server.kill();
    expect(await server.exited).toBe(0);
  }
});

test("the packed server runs restricted code from its own worker", async () => {
  const worker = Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
      "--no-install",
      join(directory, "server/worker"),
    ],
    {
      cwd: directory,
      env: {},
      stdin: new Blob([
        JSON.stringify({
          code: "return 6 * 7",
        }),
      ]),
      stdout: "pipe",
    },
  );
  expect(await new Response(worker.stdout).text()).toBe("42");
});
