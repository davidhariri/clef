import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const token = randomUUID();
let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "clef-config-"));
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
        CLEF_HOME: directory,
        CLEF_PORT: "0",
        CLEF_TOKEN: token,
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

test("CLEF_MODELS adds only distinct file or environment choices after CLEF_MODEL", async () => {
  await writeFile(
    join(directory, "config.env"),
    "CLEF_MODEL=ollama/local\nCLEF_MODELS=ollama/local, ollama/extra:tag, ollama/extra:tag\n",
  );
  const local = {
    provider: "ollama",
    model: "local",
  };
  expect(await choices({})).toEqual({
    ...local,
    thinkingLevel: "off",
    tint: null,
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
        CLEF_MODELS: "gpt-4.1-mini,ollama/new",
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
        CLEF_MODELS: "",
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
      CLEF_MODEL: "ollama/local",
      CLEF_MODELS: "gpt-4.1-mini",
    },
    {
      CLEF_MODEL: "ollama/local",
      CLEF_MODELS: "ollama/",
    },
    {
      CLEF_MODEL: "ollama/local",
      CLEF_MODELS: "ollama/https://other",
    },
    {
      CLEF_MODEL: "ollama/local",
      CLEF_MODELS: "unknown/model",
      OPENAI_API_KEY: `sk-${randomUUID()}`,
    },
    {
      CLEF_MODEL: "ollama/local",
      CLEF_OLLAMA_HOST: "outside",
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
