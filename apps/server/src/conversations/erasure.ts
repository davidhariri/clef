import { rm } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { ConversationId, Harness } from "@earendil-works/pi-durable";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { openNodeSqliteDatabase } from "@earendil-works/pi-durable/storage/sqlite/node";
import { logWarning } from "../log/index.ts";
import type { Wall } from "../wall/index.ts";
import { agentsToErase } from "./catalog.ts";
import { helperOwner } from "./helper-state.ts";

const members = `WITH members AS (
  SELECT id FROM conversations WHERE id = ?1
  UNION
  SELECT documents.owner_id FROM documents JOIN document_revisions ON document_id = documents.id
  WHERE documents.kind = ?2 AND scope_kind = 'conversation'
    AND document_revisions.kind = 'base' AND json_extract(content, '$.agent') = ?1
)`;

const taskDocuments = `SELECT id FROM documents WHERE scope_kind = 'task' AND owner_id IN (
  SELECT id FROM tasks WHERE conversation_id IN members)`;

const historyStatements = [
  `DELETE FROM document_revisions WHERE document_id IN (${taskDocuments})`,
  `DELETE FROM documents WHERE id IN (${taskDocuments})`,
  "DELETE FROM entries WHERE conversation_id IN members",
  "DELETE FROM submissions WHERE conversation_id IN members",
  "DELETE FROM tasks WHERE conversation_id IN members",
];

const conversationDocuments =
  "SELECT id FROM documents WHERE scope_kind = 'conversation' AND owner_id IN members";

const documentStatements = [
  `DELETE FROM document_revisions WHERE document_id IN (${conversationDocuments})
    AND document_id NOT IN (SELECT id FROM documents WHERE kind = ?2)`,
  `DELETE FROM documents WHERE id IN (${conversationDocuments}) AND kind <> ?2`,
];

export async function openStorage(directory: string, wall: Wall) {
  const db = await openNodeSqliteDatabase(join(directory, "conversations.sqlite"));
  await db.exec("PRAGMA secure_delete=ON");
  const storage = await SqliteStorage.open(db);
  const helperKind = JSON.stringify(helperOwner.definition.kind);

  async function eraseRecords(agent: number, statements: string[]) {
    await db.transaction(async (transaction) => {
      for (const statement of statements)
        await transaction.run(`${members} ${statement}`, agent, helperKind);
    });
    await db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  }

  async function eraseFiles(agent: number) {
    await wall.leave(String(agent));
    await rm(join(directory, "agents", String(agent)), {
      recursive: true,
      force: true,
    });
  }

  async function settle(harness: Harness, agent: number) {
    const rows = await db.all<{
      id: number;
    }>(`${members} SELECT id FROM members`, agent, helperKind);
    const conversations = new Set(rows.map(({ id }) => id as ConversationId));
    const { tasks } = await harness.inspect(context);
    const running = tasks.filter(({ record }) => conversations.has(record.conversationId));
    await Promise.all(running.map(({ record }) => harness.abortTask(record.id, context)));
    await Promise.all(running.map(({ record }) => harness.waitForTask(record.id, context)));
  }

  return {
    storage,
    async erase(harness: Harness, agent: number) {
      await settle(harness, agent);
      await eraseRecords(agent, historyStatements);
      await eraseFiles(agent);
    },
    async finishErasing() {
      const erased: number[] = [];
      for (const agent of await agentsToErase(storage)) {
        try {
          await eraseRecords(agent, [
            ...historyStatements,
            ...documentStatements,
          ]);
          await eraseFiles(agent);
          erased.push(agent);
        } catch (error) {
          logWarning("Could not erase a deleted agent", error);
        }
      }
      return erased;
    },
  };
}
