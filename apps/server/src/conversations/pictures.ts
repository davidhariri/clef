import { createHash } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { WebAccess } from "../web/index.ts";

export type Picture = {
  id: string;
  type: string;
  width: number;
  height: number;
  source: string;
};

export type FetchPicture = (agent: string, source: string, signal: AbortSignal) => Promise<Picture>;

const storageLimit = 1024 * 1024 * 1024;

export function openPictures(directory: string, download: WebAccess["picture"]) {
  const db = new DatabaseSync(join(directory, "pictures.sqlite"));
  db.exec(`PRAGMA journal_mode=WAL;
  PRAGMA secure_delete=ON;
  CREATE TABLE IF NOT EXISTS pictures (
    saved INTEGER PRIMARY KEY, agent TEXT NOT NULL, id TEXT NOT NULL, data BLOB NOT NULL,
    UNIQUE (agent, id)
  );`);

  const insert = db.prepare("INSERT OR REPLACE INTO pictures (agent, id, data) VALUES (?, ?, ?)");
  const prune = db.prepare(`DELETE FROM pictures WHERE saved IN (
    SELECT saved FROM (SELECT saved, sum(length(data)) OVER (ORDER BY saved DESC) AS total FROM pictures)
    WHERE total > ${storageLimit})`);
  const select = db.prepare("SELECT data FROM pictures WHERE agent = ? AND id = ?");
  const forget = db.prepare("DELETE FROM pictures WHERE agent = ?");

  const save: FetchPicture = async (agent, source, signal) => {
    const { bytes, ...info } = await download(source, signal);
    const id = createHash("sha256").update(bytes).digest("hex");
    insert.run(agent, id, bytes);
    prune.run();
    return {
      id,
      ...info,
      source,
    };
  };

  return {
    save,
    read(agent: string, id: string) {
      const data = select.get(agent, id)?.data;
      return data instanceof Uint8Array ? Buffer.from(data) : undefined;
    },
    remove(agent: string) {
      forget.run(agent);
    },
    close() {
      db.close();
    },
  };
}

export type Pictures = ReturnType<typeof openPictures>;
