import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { HttpError } from "../http/index.ts";
import type { SecretStore } from "../secrets/index.ts";
import type { ConnectionClient } from "./input.ts";

export type ConnectionStatus = "ready" | "signIn" | "error";

export type SavedConnection = {
  id: string;
  name: string;
  url: string;
  headers: Record<string, string>;
  client?: ConnectionClient | undefined;
  addedBy: string | undefined;
  status: ConnectionStatus;
  canSignIn: boolean;
  signedIn: boolean;
};

export type NewConnection = Omit<SavedConnection, "signedIn">;

const maximumConnections = 50;

const table = `CREATE TABLE IF NOT EXISTS connections (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  url TEXT NOT NULL,
  headers TEXT NOT NULL,
  added_by TEXT,
  status TEXT NOT NULL,
  can_sign_in INTEGER NOT NULL,
  signed_in INTEGER NOT NULL DEFAULT 0,
  credentials BLOB,
  client TEXT
) STRICT`;

export function signInDisabled() {
  return new HttpError(
    503,
    "sign_in_disabled",
    "Set HOMEWARD_PROVIDER_KEY to sign in to connections",
  );
}

function clientColumn(client: ConnectionClient | undefined) {
  return client ? JSON.stringify(client) : null;
}

function fromRow(row: Record<string, unknown>): SavedConnection {
  return {
    id: String(row.id),
    name: String(row.name),
    url: String(row.url),
    headers: JSON.parse(String(row.headers)),
    ...(row.client !== null && {
      client: JSON.parse(String(row.client)),
    }),
    addedBy: row.added_by === null ? undefined : String(row.added_by),
    status: row.status as ConnectionStatus,
    canSignIn: row.can_sign_in === 1,
    signedIn: row.signed_in === 1,
  };
}

export function connectionStore(directory: string, vault: SecretStore["vault"]) {
  const db = new DatabaseSync(join(directory, "connections.sqlite"));
  db.exec("PRAGMA trusted_schema = OFF; PRAGMA secure_delete = ON");
  db.exec(table);
  if (!db.prepare("SELECT 1 FROM pragma_table_info('connections') WHERE name = 'client'").get())
    db.exec("ALTER TABLE connections ADD COLUMN client TEXT");
  const sealed = vault("clef.connections.v1");
  const domain = (id: string) => `clef.connections.credentials.v1:${id}`;

  function list() {
    return db
      .prepare(
        "SELECT id, name, url, headers, added_by, status, can_sign_in, signed_in, client FROM connections ORDER BY name",
      )
      .all()
      .map(fromRow);
  }

  function find(id: string) {
    return list().find((connection) => connection.id === id);
  }

  function checkName(name: string, id?: string) {
    const taken = list().some(
      (other) => other.id !== id && other.name.toLowerCase() === name.toLowerCase(),
    );
    if (taken) throw new HttpError(409, "duplicate_connection", "Choose another name");
  }

  function required() {
    if (!sealed) throw signInDisabled();
    return sealed;
  }

  return {
    list,
    find,
    checkName,
    canSeal: sealed !== undefined,
    add(connection: NewConnection) {
      checkName(connection.name);
      if (list().length >= maximumConnections)
        throw new HttpError(
          409,
          "connections_full",
          `Remove a connection first. This server keeps up to ${maximumConnections}.`,
        );

      db.prepare(
        "INSERT INTO connections (id, name, url, headers, added_by, status, can_sign_in, client) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(
        connection.id,
        connection.name,
        connection.url,
        JSON.stringify(connection.headers),
        connection.addedBy ?? null,
        connection.status,
        connection.canSignIn ? 1 : 0,
        clientColumn(connection.client),
      );
    },
    rename(id: string, name: string) {
      checkName(name, id);
      db.prepare("UPDATE connections SET name = ? WHERE id = ?").run(name, id);
    },
    setStatus(id: string, status: ConnectionStatus) {
      db.prepare("UPDATE connections SET status = ? WHERE id = ?").run(status, id);
    },
    setEndpoint(
      id: string,
      {
        url,
        headers,
        status,
        canSignIn,
        client,
      }: Pick<NewConnection, "url" | "headers" | "status" | "canSignIn" | "client">,
    ) {
      db.prepare(
        "UPDATE connections SET url = ?, headers = ?, status = ?, can_sign_in = ?, client = ?, signed_in = 0, credentials = NULL WHERE id = ?",
      ).run(url, JSON.stringify(headers), status, canSignIn ? 1 : 0, clientColumn(client), id);
    },
    remove(id: string) {
      db.prepare("DELETE FROM connections WHERE id = ?").run(id);
    },
    credentials<T>(id: string): T | undefined {
      const data = db
        .prepare("SELECT credentials FROM connections WHERE id = ?")
        .get(id)?.credentials;
      if (!sealed || !(data instanceof Uint8Array)) return;
      try {
        return JSON.parse(sealed.open(domain(id), data));
      } catch {
        return;
      }
    },
    saveCredentials(id: string, value: object, signedIn: boolean) {
      db.prepare("UPDATE connections SET credentials = ?, signed_in = ? WHERE id = ?").run(
        required().seal(domain(id), JSON.stringify(value)),
        signedIn ? 1 : 0,
        id,
      );
    },
    clearCredentials(id: string) {
      db.prepare("UPDATE connections SET credentials = NULL, signed_in = 0 WHERE id = ?").run(id);
    },
    close() {
      db.close();
    },
  };
}

export type ConnectionStore = ReturnType<typeof connectionStore>;
