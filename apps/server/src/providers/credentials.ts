import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Credential, CredentialStore, OAuthCredential } from "@earendil-works/pi-ai";

export type Subscription = OAuthCredential & {
  clientId: string;
  subject: string;
  email: string | undefined;
  models: {
    id: string;
    name: string;
  }[];
};

function seal(key: Buffer, value: Subscription) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from("clef.openai.v1"));
  return Buffer.concat([
    nonce,
    cipher.update(JSON.stringify(value)),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
}

function unseal(key: Buffer, value: Uint8Array) {
  const cipher = createDecipheriv("aes-256-gcm", key, value.subarray(0, 12));
  cipher.setAAD(Buffer.from("clef.openai.v1"));
  cipher.setAuthTag(value.subarray(-16));
  const data = Buffer.concat([
    cipher.update(value.subarray(12, -16)),
    cipher.final(),
  ]);
  return JSON.parse(data.toString()) as Subscription;
}

export function openCredentials(directory: string, secret: string) {
  if (!/^[a-f0-9]{64}$/i.test(secret))
    throw new Error("HOMEWARD_PROVIDER_KEY must be 32 hex-encoded bytes");
  const key = Buffer.from(secret, "hex");
  const db = new DatabaseSync(join(directory, "providers.sqlite"));
  db.exec(`PRAGMA locking_mode = EXCLUSIVE;
    BEGIN EXCLUSIVE;
    CREATE TABLE IF NOT EXISTS openai (host TEXT PRIMARY KEY, session BLOB);
    COMMIT`);
  const row = db.prepare("SELECT host, session FROM openai").get();
  const host = row ? String(row.host) : randomUUID();
  if (!row) db.prepare("INSERT INTO openai (host) VALUES (?)").run(host);

  let current: Subscription | undefined;
  try {
    if (row?.session != null) {
      if (!(row.session instanceof Uint8Array)) throw new Error("Invalid provider data");
      current = unseal(key, row.session);
    }
  } catch {
    db.close();
    throw new Error("Cannot open saved OpenAI connection. Check HOMEWARD_PROVIDER_KEY.");
  }

  const write = db.prepare("UPDATE openai SET session = ? WHERE host = ?");
  function save(next: Subscription | undefined) {
    write.run(next ? seal(key, next) : null, host);
    current = next;
  }

  let pending = Promise.resolve();
  function serialize<T>(operation: () => Promise<T>) {
    const result = pending.then(operation);
    pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  const credentials: CredentialStore = {
    async read(id) {
      return id === "openai" ? current : undefined;
    },
    async list() {
      return current
        ? [
            {
              providerId: "openai",
              type: "oauth",
            },
          ]
        : [];
    },
    modify(id, update, options) {
      return serialize(async () => {
        options?.signal?.throwIfAborted();
        if (id !== "openai") throw new Error("Unsupported provider");
        const next: Credential | undefined = await update(current);
        if (next) {
          if (next.type !== "oauth" || !current) throw new Error("Missing OpenAI connection");
          save({
            ...current,
            ...next,
          });
        }
        return current;
      });
    },
    delete(id) {
      return serialize(async () => {
        if (id === "openai") save(undefined);
      });
    },
  };

  return {
    host,
    credentials,
    get session() {
      return current;
    },
    connect(value: Subscription) {
      if (current) throw new Error("Already connected");
      save(value);
    },
    updateModels(access: string, models: Subscription["models"]) {
      return serialize(async () => {
        if (!current || current.access !== access) return;
        if (JSON.stringify(current.models) !== JSON.stringify(models))
          save({
            ...current,
            models,
          });
      });
    },
    disconnect() {
      return serialize(async () => {
        const session = current;
        save(undefined);
        return session;
      });
    },
    async close() {
      await pending;
      db.close();
    },
  };
}
