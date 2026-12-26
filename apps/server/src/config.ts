import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { parseEnv } from "node:util";

export const defaultModel = "gpt-4.1-mini";

const defaults = {
  CLEF_HOST: "127.0.0.1",
  CLEF_PORT: "8787",
  CLEF_MODEL: defaultModel,
  CLEF_MODELS: "",
};

function serverDirectory(): string {
  const { CLEF_HOME, XDG_CONFIG_HOME } = process.env;

  if (CLEF_HOME) {
    return resolve(CLEF_HOME);
  }

  const base =
    XDG_CONFIG_HOME && isAbsolute(XDG_CONFIG_HOME) ? XDG_CONFIG_HOME : join(homedir(), ".config");
  const directory = join(base, "clef");

  if (
    !existsSync(join(directory, "conversations.sqlite")) &&
    existsSync(join(homedir(), ".clef", "conversations.sqlite"))
  ) {
    throw new Error(
      'Existing history found. Set CLEF_HOME="$HOME/.clef" or move the directory first.',
    );
  }

  return directory;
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

  const settings = parseEnv(readFileSync(path, "utf8"));

  if (Object.keys(settings).some((key) => !Object.hasOwn(defaults, key))) {
    throw new Error("config.env accepts only CLEF_HOST, CLEF_PORT, CLEF_MODEL, and CLEF_MODELS");
  }

  return {
    ...defaults,
    ...settings,
  };
}

export function loadConfig() {
  const token = process.env.CLEF_TOKEN;

  if (!token) {
    throw new Error("CLEF_TOKEN is required");
  }

  const dataDirectory = serverDirectory();
  const settings = readSettings(dataDirectory);
  const host = process.env.CLEF_HOST ?? settings.CLEF_HOST;
  const extraModels = process.env.CLEF_MODELS ?? settings.CLEF_MODELS;
  const port = Number(process.env.CLEF_PORT ?? settings.CLEF_PORT);

  if (!host.trim()) {
    throw new Error("CLEF_HOST must not be empty");
  }

  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error("CLEF_PORT must be an integer between 0 and 65535");
  }

  return {
    dataDirectory,
    providerKey: process.env.CLEF_PROVIDER_KEY,
    host,
    modelId: process.env.CLEF_MODEL ?? settings.CLEF_MODEL,
    additionalModelIds: extraModels.trim() ? extraModels.split(",").map((id) => id.trim()) : [],
    port,
    token,
  };
}
