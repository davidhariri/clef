import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { cp, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const token = randomUUID();
let directory: string;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "clef-pack-"));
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
        CLEF_HOME: join(directory, "home"),
        CLEF_PORT: "0",
        CLEF_TOKEN: token,
        CLEF_MODEL: "ollama/local",
      },
      stdout: "pipe",
      stderr: "inherit",
    },
  );

  try {
    const output = await server.stdout.getReader().read();
    const line = new TextDecoder().decode(output.value);
    expect(line).toMatch(/^\d{4}-\d\d-\d\dT\S+Z info Clef \d\S+ listening at http/);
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

test("the included server stops when an update replaces it", async () => {
  const installed = join(directory, "installed");
  const update = join(directory, "update");
  await cp(join(directory, "server"), installed, {
    recursive: true,
  });
  await cp(join(directory, "server"), update, {
    recursive: true,
  });
  const server = Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
      "--no-install",
      join(installed, "main.js"),
    ],
    {
      cwd: installed,
      env: {
        CLEF_HOME: join(directory, "updated-home"),
        CLEF_PORT: "0",
        CLEF_TOKEN: token,
        CLEF_MODEL: "ollama/local",
        CLEF_STOP_WHEN_REPLACED: "1",
      },
      stdout: "pipe",
      stderr: "inherit",
    },
  );

  try {
    const output = server.stdout.getReader();
    await output.read();
    await rename(installed, join(directory, "previous"));
    await Bun.sleep(3_000);
    expect(server.exitCode).toBeNull();

    await rename(update, installed);
    expect(await server.exited).toBe(0);
  } finally {
    server.kill();
  }
}, 15_000);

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
