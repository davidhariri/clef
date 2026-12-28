import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ApiKeyCredential } from "@earendil-works/pi-ai";
import { HttpError } from "../http/index.ts";
import { type KeyProvider, keyModels, keyProviders, type ListedModel } from "./key-models.ts";

type SavedKey = {
  key: string;
  models: ListedModel[];
};

const catalogLifetime = 5 * 60_000;
const retryDelay = 30_000;

function domain(provider: KeyProvider) {
  return Buffer.from(`homeward.provider-key.v1:${provider}`);
}

function seal(secret: Buffer, provider: KeyProvider, value: SavedKey) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secret, nonce);
  cipher.setAAD(domain(provider));
  return Buffer.concat([
    nonce,
    cipher.update(JSON.stringify(value)),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
}

function unseal(secret: Buffer, provider: KeyProvider, data: Uint8Array): SavedKey | undefined {
  try {
    const cipher = createDecipheriv("aes-256-gcm", secret, data.subarray(0, 12));
    cipher.setAAD(domain(provider));
    cipher.setAuthTag(data.subarray(-16));
    const text = Buffer.concat([
      cipher.update(data.subarray(12, -16)),
      cipher.final(),
    ]);
    return JSON.parse(text.toString());
  } catch {
    return undefined;
  }
}

function keyFrom(body: unknown) {
  const key = body && typeof body === "object" && "key" in body ? body.key : undefined;
  const value = typeof key === "string" ? key.trim() : "";
  const planToken = value.startsWith("sk-ant-oat");
  if (planToken || !/^[\x21-\x7e]{16,512}$/.test(value))
    throw new HttpError(400, "invalid_key", "Enter an API key");
  return value;
}

export function openKeys(directory: string, providerKey: string) {
  const secret = Buffer.from(
    hkdfSync("sha256", Buffer.from(providerKey, "hex"), "", "homeward.provider-keys.v1", 32),
  );
  const db = new DatabaseSync(join(directory, "provider-keys.sqlite"));
  db.exec("CREATE TABLE IF NOT EXISTS keys (provider TEXT PRIMARY KEY, data BLOB NOT NULL)");
  const saved = new Map<KeyProvider, SavedKey>();
  const checkAfter = new Map<KeyProvider, number>();

  for (const provider of keyProviders) {
    const data = db.prepare("SELECT data FROM keys WHERE provider = ?").get(provider)?.data;
    const value = data instanceof Uint8Array ? unseal(secret, provider, data) : undefined;
    if (value) saved.set(provider, value);
  }

  function save(provider: KeyProvider, value: SavedKey) {
    db.prepare("INSERT OR REPLACE INTO keys (provider, data) VALUES (?, ?)").run(
      provider,
      seal(secret, provider, value),
    );
    saved.set(provider, value);
    checkAfter.set(provider, Date.now() + catalogLifetime);
  }

  async function refresh(provider: KeyProvider) {
    const current = saved.get(provider);
    if (!current || Date.now() < (checkAfter.get(provider) ?? 0)) return;
    checkAfter.set(provider, Date.now() + retryDelay);

    const models = await keyModels(provider, current.key, AbortSignal.timeout(1500)).catch(
      () => undefined,
    );
    if (models && saved.get(provider) === current)
      save(provider, {
        ...current,
        models,
      });
  }

  let checking: Promise<unknown> | undefined;

  return {
    credential(provider: KeyProvider): ApiKeyCredential | undefined {
      const key = saved.get(provider)?.key;
      return key
        ? {
            type: "api_key",
            key,
          }
        : undefined;
    },
    models(provider: KeyProvider) {
      return saved.get(provider)?.models ?? [];
    },
    async connect(provider: KeyProvider, body: unknown) {
      const key = keyFrom(body);
      const models = await keyModels(provider, key, AbortSignal.timeout(10_000));
      if (!models.length) throw new HttpError(422, "no_models", "No compatible models");
      save(provider, {
        key,
        models,
      });
    },
    disconnect(provider: KeyProvider) {
      db.prepare("DELETE FROM keys WHERE provider = ?").run(provider);
      saved.delete(provider);
      checkAfter.delete(provider);
    },
    async refreshModels() {
      checking ??= Promise.all(keyProviders.map(refresh)).finally(() => {
        checking = undefined;
      });
      await checking;
    },
    async close() {
      await checking;
      db.close();
    },
  };
}
