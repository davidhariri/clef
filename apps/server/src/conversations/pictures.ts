import { createHash } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { PicturedLink, WebAccess, WebPicture } from "../web/index.ts";

export type Picture = {
  id: string;
  type: string;
  width: number;
  height: number;
  source: string;
};

export type FetchLinkPictures = (
  agent: string,
  links: readonly PicturedLink[],
  signal: AbortSignal,
) => Promise<(Picture | null)[]>;

export type FetchPicture = (agent: string, source: string, signal: AbortSignal) => Promise<Picture>;

export function earlierPicture(source: string): Picture {
  return {
    id: "",
    type: "image/webp",
    width: 16,
    height: 9,
    source,
  };
}

const storageLimit = 1024 * 1024 * 1024;

export function openPictures(
  directory: string,
  { picture: download, linkPictures }: Pick<WebAccess, "picture" | "linkPictures">,
) {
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

  function store(agent: string, { bytes, ...info }: WebPicture): Picture {
    const id = createHash("sha256").update(bytes).digest("hex");
    insert.run(agent, id, bytes);
    prune.run();
    return {
      id,
      ...info,
    };
  }

  const save: FetchPicture = async (agent, source, signal) =>
    store(agent, {
      ...(await download(agent, source, signal)),
      source,
    });

  const saveForLinks: FetchLinkPictures = async (agent, links, signal) =>
    (await linkPictures(agent, links, signal)).map((picture) => picture && store(agent, picture));

  return {
    save,
    saveForLinks,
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
