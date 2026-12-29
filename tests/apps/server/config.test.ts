import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ownAgentSettings } from "./fixtures/settings.ts";

const token = randomUUID();
let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "homeward-config-"));
});

afterEach(async () => {
  await rm(directory, {
    recursive: true,
    force: true,
  });
});

function launch(env: Record<string, string>) {
  return Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
      join(import.meta.dir, "../../../apps/server/src/main.ts"),
    ],
    {
      env: {
        HOMEWARD_HOME: directory,
        HOMEWARD_PORT: "0",
        HOMEWARD_TOKEN: token,
        ...env,
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
}

async function choices(env: Record<string, string>) {
  const server = launch(env);
  try {
    const output = await server.stdout.getReader().read();
    const url = new URL(new TextDecoder().decode(output.value).split(" at ")[1].trim());
    const get = async (path: string) => {
      const response = await fetch(new URL(path, url), {
        headers: {
          authorization: `Bearer ${token}`,
        },
      });
      expect(response.status).toBe(200);
      return response.json();
    };
    const [{ id }] = (await get("/v1/conversations")).conversations;
    return await get(`/v1/conversations/${id}/settings`);
  } finally {
    server.kill();
    await server.exited;
  }
}

test("HOMEWARD_MODELS adds only distinct file or environment choices after HOMEWARD_MODEL", async () => {
  await writeFile(
    join(directory, "config.env"),
    "HOMEWARD_MODEL=ollama/local\nHOMEWARD_MODELS=ollama/local, ollama/extra:tag, ollama/extra:tag\n",
  );
  const local = {
    provider: "ollama",
    model: "local",
  };
  expect(await choices({})).toEqual({
    ...local,
    thinkingLevel: "off",
    tint: null,
    shape: "home",
    ...ownAgentSettings,
    internet: false,
    models: [
      local,
      {
        provider: "ollama",
        model: "extra:tag",
      },
    ],
  });
  expect(
    (
      await choices({
        HOMEWARD_MODELS: "gpt-4.1-mini,ollama/new",
        OPENAI_API_KEY: `sk-${randomUUID()}`,
      })
    ).models,
  ).toEqual([
    local,
    {
      provider: "openai",
      model: "gpt-4.1-mini",
    },
    {
      provider: "ollama",
      model: "new",
    },
  ]);
  expect(
    (
      await choices({
        HOMEWARD_MODELS: "",
      })
    ).models,
  ).toEqual([
    local,
  ]);
});

test("invalid model configuration, nonlocal Ollama and missing OpenAI keys fail before serving", async () => {
  for (const env of [
    {},
    {
      HOMEWARD_MODEL: "ollama/local",
      HOMEWARD_MODELS: "gpt-4.1-mini",
    },
    {
      HOMEWARD_MODEL: "ollama/local",
      HOMEWARD_MODELS: "ollama/",
    },
    {
      HOMEWARD_MODEL: "ollama/local",
      HOMEWARD_MODELS: "ollama/https://other",
    },
    {
      HOMEWARD_MODEL: "ollama/local",
      HOMEWARD_MODELS: "unknown/model",
      OPENAI_API_KEY: `sk-${randomUUID()}`,
    },
    {
      HOMEWARD_MODEL: "ollama/local",
      HOMEWARD_OLLAMA_HOST: "outside",
    },
  ]) {
    const server = launch(env);
    try {
      const output = await server.stdout.getReader().read();
      expect(output.done).toBe(true);
      expect(await server.exited).not.toBe(0);
      const error = await new Response(server.stderr).text();
      expect(error).toMatch(
        /OPENAI_API_KEY is required|Ollama must run on the local host|Invalid Ollama model|Unknown OpenAI model/,
      );
      expect(error).not.toContain(token);
    } finally {
      server.kill();
    }
  }
});

test("settings and history saved under the earlier name still work", async () => {
  const home = join(directory, "home");
  const earlier = join(home, ".config", "clef");
  await mkdir(earlier, {
    recursive: true,
  });
  await writeFile(join(earlier, "config.env"), "CLEF_MODEL=ollama/local\n");
  await writeFile(join(earlier, "conversations.sqlite"), "");

  const start = (env: Record<string, string>) =>
    Bun.spawn(
      [
        process.execPath,
        "--no-env-file",
        join(import.meta.dir, "../../../apps/server/src/main.ts"),
      ],
      {
        env: {
          HOME: home,
          CLEF_TOKEN: token,
          ...env,
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
  const server = start({
    CLEF_PORT: "0",
  });
  try {
    const output = await server.stdout.getReader().read();
    expect(new TextDecoder().decode(output.value)).toContain(" at http://127.0.0.1:");
  } finally {
    server.kill();
    await server.exited;
  }
  expect(existsSync(join(home, ".config", "homeward"))).toBe(false);

  const invalid = start({
    CLEF_PORT: "0",
    HOMEWARD_PORT: "invalid",
  });
  expect(await invalid.exited).not.toBe(0);
  expect(await new Response(invalid.stderr).text()).toContain("HOMEWARD_PORT must be an integer");
});
