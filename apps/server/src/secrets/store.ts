import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { lstatSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { HttpError } from "../http/index.ts";

type Entry = {
  id: string;
  agent?: string;
  collection: string;
  name: string;
  sealed: string;
};

type Change =
  | {
      agent: string;
      collection: string;
      name: string;
      value: string;
    }
  | {
      id: string;
      value?: string;
    };

const catalog = "clef.secrets.catalog.v1";
const maximumSecrets = 100;
const maximumCatalogBytes = 64 * 1024 * 1024;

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

function unseal(key: Buffer, domain: string, data: Uint8Array) {
  const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
  cipher.setAAD(Buffer.from(domain));
  cipher.setAuthTag(data.subarray(-16));
  return Buffer.concat([
    cipher.update(data.subarray(12, -16)),
    cipher.final(),
  ]).toString();
}

function readCatalog(db: DatabaseSync, key: Buffer): Entry[] {
  const rows = db
    .prepare(
      `SELECT CASE WHEN id = 1 AND length(data) <= ${maximumCatalogBytes} THEN data END AS data FROM secrets LIMIT 2`,
    )
    .all();
  const data = rows[0]?.data;
  if (rows.length !== 1 || !(data instanceof Uint8Array) || data.length < 28) {
    throw new Error("Invalid secret catalog");
  }

  return JSON.parse(unseal(key, catalog, data)) as Entry[];
}

export function secretChanged() {
  return new HttpError(409, "secret_changed", "Reload secrets before making changes");
}

function removeEntry(entries: Entry[], id: string) {
  const index = entries.findIndex((entry) => entry.id === id);
  const entry = entries[index];
  if (!entry) throw secretChanged();

  entries.splice(index, 1);
  return entry;
}

function sealedEntry(
  key: Buffer,
  { agent, collection, name }: Pick<Entry, "agent" | "collection" | "name">,
  value: string,
): Entry {
  const id = randomUUID();
  return {
    id,
    ...(agent && {
      agent,
    }),
    collection,
    name,
    sealed: seal(key, `clef.secrets.value.v1:${id}`, value).toString("base64"),
  };
}

function changeEntries(entries: Entry[], key: Buffer, change: Change) {
  const target = "id" in change ? removeEntry(entries, change.id) : change;
  const { agent, collection, name } = target;
  if (change.value === undefined) return agent;

  const owned = entries.filter((entry) => entry.agent === agent);
  if (owned.some((entry) => entry.collection === collection && entry.name === name)) {
    throw new HttpError(409, "duplicate_secret", "Choose another name in this collection");
  }
  if (owned.length >= maximumSecrets) {
    throw new HttpError(409, "secrets_full", `Store up to ${maximumSecrets} secrets`);
  }

  entries.push(sealedEntry(key, target, change.value));
  return agent;
}

function dividedEntries(entries: Entry[], key: Buffer, agents: string[]) {
  return entries.flatMap((entry) => {
    if (entry.agent) return agents.includes(entry.agent) ? entry : [];
    const value = openValue(key, entry);
    return agents.map((agent) =>
      sealedEntry(
        key,
        {
          ...entry,
          agent,
        },
        value,
      ),
    );
  });
}

function openValue(key: Buffer, { id, sealed }: Entry) {
  return unseal(key, `clef.secrets.value.v1:${id}`, Buffer.from(sealed, "base64"));
}

function variableName({ collection, name }: Pick<Entry, "collection" | "name">) {
  const variable = `${collection}_${name}`.replace(/[^a-z0-9]+/gi, "_").toUpperCase();
  return /^\d/.test(variable) ? `_${variable}` : variable;
}

function withVariables(entries: Entry[]) {
  const named = entries.map((entry) => ({
    entry,
    variable: variableName(entry),
  }));
  return named.filter(
    ({ variable }) => named.filter((other) => other.variable === variable).length === 1,
  );
}

function accessCatalog(path: string, key: Buffer, update?: (entries: Entry[]) => Entry[]) {
  const file = lstatSync(path, {
    throwIfNoEntry: false,
  });
  if (file && (!file.isFile() || file.nlink !== 1 || file.size === 0)) {
    throw new Error("Invalid secret database");
  }
  const first = file ? undefined : (update?.([]) ?? []);
  if (first) {
    if (!first.length) return [];
    writeFileSync(path, "", {
      flag: "wx",
      mode: 0o600,
    });
  }

  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA trusted_schema = OFF; PRAGMA secure_delete = ON; BEGIN IMMEDIATE");
    const saved = first ?? readCatalog(db, key);
    const entries = first || !update ? saved : update(saved);
    if (update) {
      if (first)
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
  const key = derivedKey("clef.secrets.v1");

  function derivedKey(purpose: string) {
    return providerKey && /^[a-f0-9]{64}$/i.test(providerKey)
      ? Buffer.from(hkdfSync("sha256", Buffer.from(providerKey, "hex"), "", purpose, 32))
      : undefined;
  }

  function vault(purpose: string) {
    const vaultKey = derivedKey(purpose);
    return (
      vaultKey && {
        seal: (domain: string, text: string) => seal(vaultKey, domain, text),
        open: (domain: string, data: Uint8Array) => unseal(vaultKey, domain, data),
      }
    );
  }

  function access(update?: (entries: Entry[], key: Buffer) => Entry[]) {
    if (!key) {
      throw new HttpError(503, "secrets_disabled", "Set HOMEWARD_PROVIDER_KEY to store secrets");
    }
    try {
      return accessCatalog(path, key, update && ((entries) => update(entries, key)));
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(
        503,
        "secrets_locked",
        "Check the secret database and HOMEWARD_PROVIDER_KEY",
      );
    }
  }

  function owned(agent: string) {
    return access().filter((entry) => entry.agent === agent);
  }

  function savedFor(agent: string, collection: string, name: string) {
    return owned(agent).some((entry) => entry.collection === collection && entry.name === name);
  }

  function available(agent: string) {
    return withVariables(owned(agent)).map(({ entry: { collection, name }, variable }) => ({
      collection,
      name,
      variable,
    }));
  }

  function forCommand(agent: string, command: string): Record<string, string> {
    if (!key) return {};
    const words = new Set(command.match(/\w+/g));
    try {
      return Object.fromEntries(
        withVariables(owned(agent))
          .filter(({ variable }) => words.has(variable))
          .map(({ entry, variable }) => [
            variable,
            openValue(key, entry),
          ]),
      );
    } catch {
      return {};
    }
  }

  function list(agent: string) {
    return owned(agent).map(({ id, collection, name }) => ({
      id,
      collection,
      name,
    }));
  }

  return {
    savedFor: key ? savedFor : undefined,
    available: key ? available : undefined,
    forCommand,
    vault,
    list,
    agentOf: (id: string) => access().find((entry) => entry.id === id)?.agent,
    change(change: Change) {
      let agent: string | undefined;
      access((entries, key) => {
        agent = changeEntries(entries, key, change);
        return entries;
      });
      return agent ? list(agent) : [];
    },
    divide(agents: string[]) {
      if (!key) return;
      const divided = access().every((entry) => entry.agent && agents.includes(entry.agent));
      if (!divided) access((entries, key) => dividedEntries(entries, key, agents));
    },
  };
}

export type SecretStore = ReturnType<typeof secretStore>;
