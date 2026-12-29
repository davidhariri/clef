import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { HttpError } from "../http/index.ts";
import type { SecretStore } from "../secrets/index.ts";
import type { ConnectionClient } from "./input.ts";

export type ConnectionStatus = "ready" | "signIn" | "error";

export type SavedConnection = {
  id: string;
  agent?: string | undefined;
  name: string;
  url: string;
  headers: Record<string, string>;
  client?: ConnectionClient | undefined;
  status: ConnectionStatus;
  canSignIn: boolean;
  signedIn: boolean;
  signIn: string;
};

export type NewConnection = Omit<SavedConnection, "signedIn" | "signIn">;

const maximumConnections = 50;

const tables = `CREATE TABLE agent_connections (
  id TEXT PRIMARY KEY,
  agent TEXT,
  name TEXT NOT NULL COLLATE NOCASE,
  url TEXT NOT NULL,
  headers TEXT NOT NULL,
  client TEXT,
  status TEXT NOT NULL,
  can_sign_in INTEGER NOT NULL,
  sign_in TEXT NOT NULL,
  UNIQUE (agent, name)
) STRICT;
CREATE TABLE sign_ins (
  id TEXT PRIMARY KEY,
  signed_in INTEGER NOT NULL,
  credentials BLOB NOT NULL
) STRICT`;

const selection = `SELECT agent_connections.id, agent, name, url, headers, client, status, can_sign_in, sign_in,
  ifnull(signed_in, 0) AS signed_in
FROM agent_connections LEFT JOIN sign_ins ON sign_ins.id = sign_in`;

const insertion = `INSERT INTO agent_connections (id, agent, name, url, headers, client, status, can_sign_in, sign_in)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;

function hasTable(db: DatabaseSync, name: string) {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name);
}

function divideConnections(db: DatabaseSync, agents: string[], serverUrl: string) {
  if (!db.prepare("SELECT 1 FROM pragma_table_info('connections') WHERE name = 'client'").get())
    db.exec("ALTER TABLE connections ADD COLUMN client TEXT");
  db.exec(
    "INSERT INTO sign_ins SELECT id, signed_in, credentials FROM connections WHERE credentials IS NOT NULL",
  );
  const insert = db.prepare(insertion);
  for (const shared of db.prepare("SELECT * FROM connections").all()) {
    const owners =
      shared.url === serverUrl
        ? [
            null,
          ]
        : agents;
    for (const owner of owners) {
      const id = randomUUID();
      insert.run(
        id,
        owner,
        String(shared.name),
        String(shared.url),
        String(shared.headers),
        shared.client === null ? null : String(shared.client),
        String(shared.status),
        Number(shared.can_sign_in),
        shared.credentials === null ? id : String(shared.id),
      );
    }
  }
  db.exec("DROP TABLE connections");
}

function openTables(db: DatabaseSync, agents: string[], serverUrl: string) {
  db.exec("PRAGMA trusted_schema = OFF; PRAGMA secure_delete = ON; BEGIN IMMEDIATE");
  try {
    if (!hasTable(db, "agent_connections")) db.exec(tables);
    if (hasTable(db, "connections")) divideConnections(db, agents, serverUrl);
    db.exec("COMMIT");
  } catch (error) {
    db.close();
    throw error;
  }
}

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
    agent: row.agent === null ? undefined : String(row.agent),
    name: String(row.name),
    url: String(row.url),
    headers: JSON.parse(String(row.headers)),
    ...(row.client !== null && {
      client: JSON.parse(String(row.client)),
    }),
    status: row.status as ConnectionStatus,
    canSignIn: row.can_sign_in === 1,
    signedIn: row.signed_in === 1,
    signIn: String(row.sign_in),
  };
}

export function connectionStore(
  directory: string,
  vault: SecretStore["vault"],
  agents: string[],
  serverUrl: string,
) {
  const db = new DatabaseSync(join(directory, "connections.sqlite"));
  openTables(db, agents, serverUrl);
  const sealed = vault("clef.connections.v1");
  const domain = (signIn: string) => `clef.connections.credentials.v1:${signIn}`;

  function list(agent?: string) {
    return db
      .prepare(`${selection} WHERE agent IS ? ORDER BY name`)
      .all(agent ?? null)
      .map(fromRow);
  }

  function find(id: string) {
    const row = db.prepare(`${selection} WHERE agent_connections.id = ?`).get(id);
    return row && fromRow(row);
  }

  function checkName(agent: string | undefined, name: string, id?: string) {
    const taken = list(agent).some(
      (other) => other.id !== id && other.name.toLowerCase() === name.toLowerCase(),
    );
    if (taken) throw new HttpError(409, "duplicate_connection", "Choose another name");
  }

  function forgetSignIns() {
    db.exec("DELETE FROM sign_ins WHERE id NOT IN (SELECT sign_in FROM agent_connections)");
  }

  function clearCredentials(id: string) {
    db.prepare("UPDATE agent_connections SET sign_in = ? WHERE id = ?").run(randomUUID(), id);
    forgetSignIns();
  }

  function forget(agent: string) {
    db.prepare("DELETE FROM agent_connections WHERE agent = ?").run(agent);
    forgetSignIns();
  }

  for (const { agent } of db
    .prepare("SELECT DISTINCT agent FROM agent_connections WHERE agent IS NOT NULL")
    .all())
    if (!agents.includes(String(agent))) forget(String(agent));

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
      const { id, agent, name, url, headers, client, status, canSignIn } = connection;
      checkName(agent, name);
      if (list(agent).length >= maximumConnections)
        throw new HttpError(
          409,
          "connections_full",
          `Remove a connection first. An agent keeps up to ${maximumConnections}.`,
        );

      db.prepare(insertion).run(
        id,
        agent ?? null,
        name,
        url,
        JSON.stringify(headers),
        clientColumn(client),
        status,
        canSignIn ? 1 : 0,
        id,
      );
    },
    rename(id: string, name: string) {
      db.prepare("UPDATE agent_connections SET name = ? WHERE id = ?").run(name, id);
    },
    setStatus(id: string, status: ConnectionStatus) {
      db.prepare(
        "UPDATE agent_connections SET status = ? WHERE sign_in = (SELECT sign_in FROM agent_connections WHERE id = ?)",
      ).run(status, id);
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
        "UPDATE agent_connections SET url = ?, headers = ?, status = ?, can_sign_in = ?, client = ? WHERE id = ?",
      ).run(url, JSON.stringify(headers), status, canSignIn ? 1 : 0, clientColumn(client), id);
      clearCredentials(id);
    },
    remove(id: string) {
      db.prepare("DELETE FROM agent_connections WHERE id = ?").run(id);
      forgetSignIns();
    },
    forget,
    credentials<T>(signIn: string): T | undefined {
      const data = db
        .prepare("SELECT credentials FROM sign_ins WHERE id = ?")
        .get(signIn)?.credentials;
      if (!sealed || !(data instanceof Uint8Array)) return;
      try {
        return JSON.parse(sealed.open(domain(signIn), data));
      } catch {
        return;
      }
    },
    saveCredentials(signIn: string, value: object, signedIn: boolean) {
      const data = required().seal(domain(signIn), JSON.stringify(value));
      db.prepare(
        "INSERT OR REPLACE INTO sign_ins (id, signed_in, credentials) SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM agent_connections WHERE sign_in = ?1)",
      ).run(signIn, signedIn ? 1 : 0, data);
    },
    clearCredentials,
    close() {
      db.close();
    },
  };
}

export type ConnectionStore = ReturnType<typeof connectionStore>;
