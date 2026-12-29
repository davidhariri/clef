import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const capabilities = [
  "location",
  "calendar",
  "reminders",
  "health",
] as const;
export type Capability = (typeof capabilities)[number];

export const deviceKinds = [
  "iPhone",
  "iPad",
  "Mac",
] as const;
export type DeviceKind = (typeof deviceKinds)[number];

export type Device = {
  installation: string;
  name: string;
  kind: DeviceKind;
};

const tables = `PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA trusted_schema = OFF;
CREATE TABLE IF NOT EXISTS devices (
  installation TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS grants (
  installation TEXT NOT NULL REFERENCES devices ON DELETE CASCADE,
  agent TEXT NOT NULL,
  capability TEXT NOT NULL,
  PRIMARY KEY (installation, agent, capability)
) STRICT;`;

export function deviceStore(directory: string) {
  const db = new DatabaseSync(join(directory, "devices.sqlite"));
  db.exec(tables);

  const save = db.prepare(`INSERT INTO devices (installation, name, kind) VALUES (?, ?, ?)
    ON CONFLICT (installation) DO UPDATE SET name = excluded.name, kind = excluded.kind`);
  const removeDevice = db.prepare("DELETE FROM devices WHERE installation = ?");
  const removeUnused = db.prepare(
    "DELETE FROM devices WHERE installation NOT IN (SELECT installation FROM grants)",
  );
  const grant = db.prepare("INSERT INTO grants (installation, agent, capability) VALUES (?, ?, ?)");
  const revoke = db.prepare("DELETE FROM grants WHERE installation = ? AND agent = ?");
  const revokeAgent = db.prepare("DELETE FROM grants WHERE agent = ?");
  const granted = db.prepare(
    "SELECT capability FROM grants WHERE installation = ? AND agent = ? ORDER BY rowid",
  );
  const agentGrants = db.prepare(`SELECT devices.installation, name, kind, capability
    FROM grants JOIN devices USING (installation) WHERE agent = ? ORDER BY grants.rowid`);

  function transaction(change: () => void) {
    db.exec("BEGIN IMMEDIATE");
    try {
      change();
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  return {
    allow(device: Device, agent: string, allowed: readonly Capability[]) {
      transaction(() => {
        save.run(device.installation, device.name, device.kind);
        revoke.run(device.installation, agent);
        for (const capability of allowed) grant.run(device.installation, agent, capability);
        removeUnused.run();
      });
    },
    allowed(installation: string, agent: string) {
      return granted.all(installation, agent).map(({ capability }) => capability as Capability);
    },
    granted(agent: string) {
      return agentGrants.all(agent) as (Device & {
        capability: Capability;
      })[];
    },
    remove(installation: string) {
      removeDevice.run(installation);
    },
    forget(agent: string) {
      transaction(() => {
        revokeAgent.run(agent);
        removeUnused.run();
      });
    },
    close() {
      db.close();
    },
  };
}
