import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { parseEnv } from "node:util";

export const defaultModel = "gpt-4.1-mini";

const defaults = {
  HOMEWARD_HOST: "127.0.0.1",
  HOMEWARD_PORT: "8787",
  HOMEWARD_MODEL: defaultModel,
  HOMEWARD_MODELS: "",
};

function currentNames(values: NodeJS.Dict<string>): NodeJS.Dict<string> {
  const earlier = Object.entries(values).filter(([key]) => key.startsWith("CLEF_"));
  const current = Object.entries(values).filter(([key]) => !key.startsWith("CLEF_"));

  return Object.fromEntries([
    ...earlier.map(([key, value]) => [
      key.replace("CLEF_", "HOMEWARD_"),
      value,
    ]),
    ...current,
  ]);
}

function serverDirectory({ HOMEWARD_HOME, XDG_CONFIG_HOME }: NodeJS.Dict<string>): string {
  if (HOMEWARD_HOME) {
    return resolve(HOMEWARD_HOME);
  }

  const base =
    XDG_CONFIG_HOME && isAbsolute(XDG_CONFIG_HOME) ? XDG_CONFIG_HOME : join(homedir(), ".config");
  const directory = join(base, "homeward");
  const earlier = [
    join(base, "clef"),
    join(homedir(), ".clef"),
  ];

  return (
    [
      directory,
      ...earlier,
    ].find((path) => existsSync(join(path, "conversations.sqlite"))) ?? directory
  );
}

function readSettings(directory: string) {
  const path = join(directory, "config.env");

  if (!existsSync(path)) {
    mkdirSync(directory, {
      recursive: true,
      mode: 0o700,
    });

    const settings = Object.entries(defaults)
      .map(([key, value]) => `${key}=${value}\n`)
      .join("");

    writeFileSync(path, settings, {
      flag: "wx",
      mode: 0o600,
    });

    return defaults;
  }

  const settings = currentNames(parseEnv(readFileSync(path, "utf8")));

  if (Object.keys(settings).some((key) => !Object.hasOwn(defaults, key))) {
    throw new Error(
      "config.env accepts only HOMEWARD_HOST, HOMEWARD_PORT, HOMEWARD_MODEL, and HOMEWARD_MODELS",
    );
  }

  return {
    ...defaults,
    ...settings,
  };
}

export function loadConfig() {
  const environment = currentNames(process.env);
  const token = environment.HOMEWARD_TOKEN;

  if (!token) {
    throw new Error("HOMEWARD_TOKEN is required");
  }

  const dataDirectory = serverDirectory(environment);
  const settings = readSettings(dataDirectory);
  const host = environment.HOMEWARD_HOST ?? settings.HOMEWARD_HOST;
  const extraModels = environment.HOMEWARD_MODELS ?? settings.HOMEWARD_MODELS;
  const port = Number(environment.HOMEWARD_PORT ?? settings.HOMEWARD_PORT);

  if (!host.trim()) {
    throw new Error("HOMEWARD_HOST must not be empty");
  }

  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error("HOMEWARD_PORT must be an integer between 0 and 65535");
  }

  return {
    dataDirectory,
    providerKey: environment.HOMEWARD_PROVIDER_KEY,
    host,
    modelId: environment.HOMEWARD_MODEL ?? settings.HOMEWARD_MODEL,
    additionalModelIds: extraModels.trim() ? extraModels.split(",").map((id) => id.trim()) : [],
    port,
    token,
    separateAgents: environment.HOMEWARD_SEPARATE_AGENTS === "1",
    localModels: environment.HOMEWARD_ENGINE
      ? {
          engine: environment.HOMEWARD_ENGINE,
        }
      : undefined,
  };
}
