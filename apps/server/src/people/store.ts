import { createHash, randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type Person = {
  id: string;
  name: string;
  owner: boolean;
};

export type SignedInDevice = {
  id: string;
  name: string;
  added: number;
  seen: number;
};

export type Code = {
  code: string;
  expires: number;
};

export type CodeKind = "person" | "device";

export const ownerId = "owner";
export const maximumPeople = 20;

const maximumDevices = 20;
const lifetimes: Record<CodeKind, number> = {
  person: 7 * 24 * 60 * 60,
  device: 10 * 60,
};
const seenInterval = 60 * 60;

const tables = `PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA trusted_schema = OFF;
CREATE TABLE IF NOT EXISTS people (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  person TEXT NOT NULL REFERENCES people ON DELETE CASCADE,
  name TEXT NOT NULL,
  token BLOB NOT NULL UNIQUE,
  added INTEGER NOT NULL DEFAULT (unixepoch()),
  seen INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE TABLE IF NOT EXISTS codes (
  person TEXT NOT NULL REFERENCES people ON DELETE CASCADE,
  kind TEXT NOT NULL,
  code BLOB NOT NULL UNIQUE,
  expires INTEGER NOT NULL,
  PRIMARY KEY (person, kind)
) STRICT;
INSERT OR IGNORE INTO people (id, name) VALUES ('${ownerId}', 'Owner');`;

function hash(value: string) {
  return createHash("sha256").update(value).digest();
}

function newKey() {
  return randomBytes(32).toString("base64url");
}

function now() {
  return Math.floor(Date.now() / 1000);
}

export function peopleStore(directory: string) {
  const db = new DatabaseSync(join(directory, "people.sqlite"));
  db.exec(tables);

  const everyone = db.prepare("SELECT id, name FROM people ORDER BY rowid");
  const insert = db.prepare("INSERT INTO people (id, name) VALUES (?, ?)");
  const rename = db.prepare("UPDATE people SET name = ? WHERE id = ?");
  const remove = db.prepare("DELETE FROM people WHERE id = ?");
  const devices = db.prepare(
    "SELECT id, name, added, seen FROM devices WHERE person = ? ORDER BY added, rowid",
  );
  const deviceByToken = db.prepare("SELECT id, person, seen FROM devices WHERE token = ?");
  const touch = db.prepare("UPDATE devices SET seen = unixepoch() WHERE id = ?");
  const insertDevice = db.prepare(
    "INSERT INTO devices (id, person, name, token) VALUES (?, ?, ?, ?)",
  );
  const removeDevice = db.prepare("DELETE FROM devices WHERE id = ? AND person = ?");
  const saveCode = db.prepare(
    "INSERT OR REPLACE INTO codes (person, kind, code, expires) VALUES (?, ?, ?, ?)",
  );
  const liveCode = db.prepare(
    "SELECT person, kind, expires FROM codes WHERE code = ? AND expires > unixepoch()",
  );
  const useCode = db.prepare(
    "DELETE FROM codes WHERE code = ? AND expires > unixepoch() RETURNING person",
  );
  const codeExpiry = db.prepare("SELECT expires FROM codes WHERE person = ? AND kind = ?");

  let people = load();

  function load() {
    return new Map<string, Person>(
      everyone.all().map(({ id, name }) => [
        String(id),
        {
          id: String(id),
          name: String(name),
          owner: id === ownerId,
        },
      ]),
    );
  }

  function refreshed<T>(result: T) {
    people = load();
    return result;
  }

  return {
    all: () => [
      ...people.values(),
    ],
    members: () =>
      [
        ...people.values(),
      ].filter((person) => person.owner || devices.get(person.id)),
    find: (id: string) => people.get(id),
    add(name: string) {
      const id = randomUUID();
      insert.run(id, name);
      return refreshed(id);
    },
    rename(id: string, name: string) {
      rename.run(name, id);
      refreshed(undefined);
    },
    remove(id: string) {
      remove.run(id);
      refreshed(undefined);
    },
    devices(person: string) {
      return devices.all(person) as SignedInDevice[];
    },
    removeDevice(person: string, id: string) {
      return removeDevice.run(id, person).changes > 0;
    },
    signedIn(token: string) {
      const device = deviceByToken.get(hash(token));
      const person = device && people.get(String(device.person));
      if (!device || !person) return;
      if (Number(device.seen) < now() - seenInterval) touch.run(String(device.id));
      return {
        person,
        device: String(device.id),
      };
    },
    newCode(person: string, kind: CodeKind): Code {
      const code = newKey();
      const expires = now() + lifetimes[kind];
      saveCode.run(person, kind, hash(code), expires);
      return {
        code,
        expires,
      };
    },
    codeExpiry(person: string, kind: CodeKind) {
      const expires = codeExpiry.get(person, kind)?.expires;
      return expires === undefined ? undefined : Number(expires);
    },
    invited(code: string) {
      const found = liveCode.get(hash(code));
      const person = found && people.get(String(found.person));
      return person
        ? {
            person,
            kind: found.kind as CodeKind,
          }
        : undefined;
    },
    join(code: string, deviceName: string) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const used = useCode.get(hash(code));
        const person = used && people.get(String(used.person));
        const full = person && devices.all(person.id).length >= maximumDevices;
        if (!person || full) {
          db.exec("ROLLBACK");
          return full ? ("full" as const) : undefined;
        }

        const token = newKey();
        insertDevice.run(randomUUID(), person.id, deviceName, hash(token));
        db.exec("COMMIT");
        return {
          person,
          token,
        };
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    close() {
      db.close();
    },
  };
}

export type People = ReturnType<typeof peopleStore>;
export type Directory = Pick<People, "all" | "find" | "members">;
