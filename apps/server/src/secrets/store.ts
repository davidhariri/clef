import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { lstatSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { HttpError } from "../http/index.ts";

type Entry = {
  id: string;
  collection: string;
  name: string;
  sealed: string;
  requestedBy?: string;
};

type Change =
  | {
      collection: string;
      name: string;
      requestedBy?: string;
      value: string;
    }
  | {
      id: string;
      value?: string;
    };

const catalog = "clef.secrets.catalog.v1";

function seal(key: Buffer, domain: string, text: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(domain));
  return Buffer.concat([
    nonce,
    cipher.update(text),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
}

function readCatalog(db: DatabaseSync, key: Buffer): Entry[] {
  const rows = db
    .prepare(
      "SELECT CASE WHEN id = 1 AND length(data) <= 1048576 THEN data END AS data FROM secrets LIMIT 2",
    )
    .all();
  const data = rows[0]?.data;
  if (rows.length !== 1 || !(data instanceof Uint8Array) || data.length < 28) {
    throw new Error("Invalid secret catalog");
  }

  const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
  cipher.setAAD(Buffer.from(catalog));
  cipher.setAuthTag(data.subarray(-16));
  const plaintext = Buffer.concat([
    cipher.update(data.subarray(12, -16)),
    cipher.final(),
  ]);
  return JSON.parse(plaintext.toString()) as Entry[];
}

function removeEntry(entries: Entry[], id: string) {
  const index = entries.findIndex((entry) => entry.id === id);
  const entry = entries[index];
  if (!entry) throw new HttpError(409, "secret_changed", "Reload secrets before making changes");

  entries.splice(index, 1);
  return entry;
}

function changeEntries(entries: Entry[], key: Buffer, change: Change) {
  const { collection, name, requestedBy } =
    "id" in change ? removeEntry(entries, change.id) : change;
  if (change.value === undefined) return;
  if (entries.some((entry) => entry.collection === collection && entry.name === name)) {
    throw new HttpError(409, "duplicate_secret", "Choose another name in this collection");
  }
  if (entries.length >= 100) {
    throw new HttpError(409, "secrets_full", "Store up to 100 secrets");
  }

  const id = randomUUID();
  entries.push({
    id,
    collection,
    name,
    ...(requestedBy && {
      requestedBy,
    }),
    sealed: seal(key, `clef.secrets.value.v1:${id}`, change.value).toString("base64"),
  });
}

function accessCatalog(path: string, key: Buffer, change?: Change) {
  const file = lstatSync(path, {
    throwIfNoEntry: false,
  });
  if (file && (!file.isFile() || file.nlink !== 1 || file.size === 0)) {
    throw new Error("Invalid secret database");
  }
  if (!file) {
    if (!change) return [];
    if ("id" in change)
      throw new HttpError(409, "secret_changed", "Reload secrets before making changes");
    writeFileSync(path, "", {
      flag: "wx",
      mode: 0o600,
    });
  }

  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA trusted_schema = OFF; PRAGMA secure_delete = ON; BEGIN IMMEDIATE");
    const entries = file ? readCatalog(db, key) : [];
    if (change) {
      changeEntries(entries, key, change);
      if (!file)
        db.exec("CREATE TABLE secrets (id INTEGER PRIMARY KEY CHECK(id = 1), data BLOB NOT NULL)");
      db.prepare("INSERT OR REPLACE INTO secrets VALUES (1, ?)").run(
        seal(key, catalog, JSON.stringify(entries)),
      );
    }
    db.exec("COMMIT");
    return entries;
  } finally {
    db.close();
  }
}

export function secretStore(directory: string, providerKey?: string) {
  const path = join(directory, "secrets.sqlite");
  const key =
    providerKey && /^[a-f0-9]{64}$/i.test(providerKey)
      ? Buffer.from(hkdfSync("sha256", Buffer.from(providerKey, "hex"), "", "clef.secrets.v1", 32))
      : undefined;

  function entries(change?: Change) {
    if (!key) {
      throw new HttpError(503, "secrets_disabled", "Set CLEF_PROVIDER_KEY to store secrets");
    }
    try {
      return accessCatalog(path, key, change);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(503, "secrets_locked", "Check the secret database and CLEF_PROVIDER_KEY");
    }
  }

  function savedFor(agent: string, collection: string, name: string) {
    return entries().some(
      (entry) =>
        entry.requestedBy === agent && entry.collection === collection && entry.name === name,
    );
  }

  return {
    savedFor: key ? savedFor : undefined,
    manage(change?: Change) {
      return entries(change).map(({ id, collection, name }) => ({
        id,
        collection,
        name,
      }));
    },
  };
}

export type SecretStore = ReturnType<typeof secretStore>;
