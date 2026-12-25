import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Harness, Submission, SubmissionId } from "@earendil-works/pi-durable";
import { HttpError, readJson, sendEmpty } from "../http/index.ts";
import { encryptedPreview, type ReadPreview } from "./preview.ts";

const relay = "https://push-relay-production-23060c6a.up.railway.app/v1/notifications";
const installationPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export type Notifications = ReturnType<typeof notifications>;

export function notifications(
  directory: string,
  harness: Harness,
  hasConversation: (id: string) => boolean,
  readPreview: ReadPreview,
) {
  const db = new DatabaseSync(join(directory, "notifications.sqlite"));
  db.exec(`PRAGMA journal_mode=WAL;
  CREATE TABLE IF NOT EXISTS devices (
    installation TEXT PRIMARY KEY, handle TEXT NOT NULL, updated INTEGER NOT NULL DEFAULT (unixepoch())
  );
  CREATE TABLE IF NOT EXISTS deliveries (
    submission INTEGER PRIMARY KEY, installation TEXT, created INTEGER NOT NULL DEFAULT (unixepoch())
  );
  CREATE TABLE IF NOT EXISTS alerts (
    answer INTEGER NOT NULL, installation TEXT NOT NULL, created INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (answer, installation)
  );
  DELETE FROM alerts WHERE created < unixepoch() - 2592000;
  DELETE FROM devices WHERE updated < unixepoch() - 2592000;
  DELETE FROM deliveries WHERE created < unixepoch() - 2592000;`);

  if (!db.prepare("SELECT 1 FROM pragma_table_info('devices') WHERE name = 'previewKey'").get()) {
    db.exec("ALTER TABLE devices ADD COLUMN previewKey TEXT");
  }

  const track = db.prepare(
    "INSERT OR IGNORE INTO deliveries (submission, installation) VALUES (?, ?)",
  );
  const claim = db.prepare(
    "UPDATE deliveries SET installation = NULL WHERE submission = ? AND installation IS NOT NULL",
  );
  const target = db.prepare(
    "SELECT installation, handle, previewKey FROM devices JOIN deliveries USING (installation) WHERE submission = ?",
  );
  const claimAlert = db.prepare(
    "INSERT OR IGNORE INTO alerts (answer, installation) VALUES (?, ?)",
  );
  const registered = db.prepare("SELECT 1 FROM devices WHERE installation = ? AND handle = ?");
  const remove = db.prepare("DELETE FROM devices WHERE handle = ?");
  const save = db.prepare(
    "INSERT OR REPLACE INTO devices (installation, handle, previewKey) VALUES (?, ?, ?)",
  );
  const forget = db.prepare("DELETE FROM devices WHERE installation = ?");
  let closed = false;

  async function deliver(submission: Submission) {
    const result = await submission.wait(BACKGROUND_CONTEXT);
    if (closed) {
      return;
    }

    const conversationId = String(result.conversationId);
    const device = target.get(submission.id);
    const handle = device?.handle;
    const claimed = claim.run(submission.id).changes;
    if (
      !claimed ||
      result.status !== "done" ||
      result.type !== "input" ||
      typeof handle !== "string" ||
      typeof device?.installation !== "string" ||
      !hasConversation(conversationId) ||
      !claimAlert.run(result.answer, device.installation).changes
    ) {
      return;
    }

    const preview =
      typeof device?.previewKey === "string"
        ? await encryptedPreview(
            readPreview,
            result.conversationId,
            result.answer,
            device.previewKey,
          )
        : undefined;

    if (
      closed ||
      !hasConversation(conversationId) ||
      !registered.get(device.installation, handle)
    ) {
      return;
    }

    await send(handle, conversationId, preview);
  }

  async function send(handle: string, conversationId: string, preview: string | undefined) {
    const response = await fetch(relay, {
      method: "POST",
      headers: {
        authorization: `Bearer ${handle}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        conversationId,
        preview,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });

    await response.body?.cancel();
    if (!closed && (response.status === 401 || response.status === 410)) {
      remove.run(handle);
    }
  }

  async function resume(id: SubmissionId) {
    const submission = await harness.submission(id, BACKGROUND_CONTEXT);
    if (submission && !closed) {
      await deliver(submission);
    }
  }

  for (const row of db
    .prepare("SELECT submission FROM deliveries WHERE installation IS NOT NULL")
    .all()) {
    void resume(row.submission as SubmissionId).catch(report);
  }

  return {
    register(installation: string, handle: string | null, previewKey: string | null) {
      if (handle) {
        save.run(installation, handle, previewKey);
      } else {
        forget.run(installation);
      }
    },
    watch(submission: Submission, installation: string) {
      try {
        if (track.run(submission.id, installation).changes) {
          void deliver(submission).catch(report);
        }
      } catch {
        report();
      }
    },
    close() {
      closed = true;
      db.close();
    },
  };
}

function report() {
  console.warn("Reply notification unavailable");
}

export function installationID(value: unknown) {
  if (typeof value !== "string" || !installationPattern.test(value)) {
    throw new HttpError(400, "invalid_installation", "Expected an installation UUID");
  }

  return value;
}

export async function handleNotificationRequest(
  push: Notifications,
  request: IncomingMessage,
  response: ServerResponse,
) {
  if (request.url !== "/v1/notifications") {
    return false;
  }

  if (request.method !== "PUT") {
    throw new HttpError(405, "method_not_allowed", "Method is not allowed");
  }

  const body = await readJson(request);
  if (!body || typeof body !== "object" || !("installation" in body) || !("handle" in body)) {
    throw new HttpError(400, "invalid_subscription", "Expected an installation and push handle");
  }

  const { installation, handle } = body;
  if (handle !== null && (typeof handle !== "string" || !/^[A-Za-z0-9_-]{64,384}$/.test(handle))) {
    throw new HttpError(400, "invalid_handle", "Expected a push handle or null");
  }

  const key = "previewKey" in body ? body.previewKey : null;
  if (key !== null && (typeof key !== "string" || !/^[A-Za-z0-9+/]{43}=$/.test(key))) {
    throw new HttpError(400, "invalid_preview_key", "Expected a 32-byte preview key");
  }

  push.register(installationID(installation), handle, key);
  sendEmpty(response, 204);
  return true;
}
