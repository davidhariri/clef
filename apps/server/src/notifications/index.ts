import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Harness, Submission, SubmissionId } from "@earendil-works/pi-durable";
import { HttpError, readJson, sendEmpty } from "../http/index.ts";
import { logWarning } from "../log/index.ts";
import { encryptedPreview, type ReadPreview } from "./preview.ts";

const relay = "https://push-relay-production-23060c6a.up.railway.app/v1/notifications";
const installationPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

const everyDevice = "*";

export type Notifications = ReturnType<typeof notifications>;

type Device = {
  installation: string;
  handle: string;
  previewKey: string | null;
};

export function notifications(
  directory: string,
  harness: Pick<Harness, "submission">,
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

  if (!db.prepare("SELECT 1 FROM pragma_table_info('deliveries') WHERE name = 'claimed'").get()) {
    db.exec("ALTER TABLE deliveries ADD COLUMN claimed INTEGER NOT NULL DEFAULT 0");
  }

  const track = db.prepare(
    "INSERT OR IGNORE INTO deliveries (submission, installation) VALUES (?, ?)",
  );
  const trackFollowUp = db.prepare(`INSERT OR IGNORE INTO deliveries (submission, installation)
    SELECT ?, installation FROM deliveries WHERE submission = ? AND installation IS NOT NULL`);
  const claim = db.prepare(
    "UPDATE deliveries SET claimed = 1 WHERE submission = ? AND claimed = 0",
  );
  const targets = db.prepare(
    `SELECT devices.installation, handle, previewKey FROM devices JOIN deliveries
    ON deliveries.installation IN (devices.installation, '${everyDevice}') WHERE submission = ?`,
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
    const devices = targets.all(submission.id) as Device[];
    const claimed = claim.run(submission.id).changes;
    if (
      !claimed ||
      result.status !== "done" ||
      result.type !== "input" ||
      !hasConversation(conversationId)
    ) {
      return;
    }

    const unalerted = devices.filter(
      ({ installation }) => claimAlert.run(result.answer, installation).changes,
    );
    if (!unalerted.length) return;

    const reply = await readPreview(result.conversationId, result.answer, submission.id).catch(
      () => null,
    );
    if (reply === undefined) return;

    await Promise.all(
      unalerted.map(async ({ installation, handle, previewKey }) => {
        const preview =
          reply && previewKey
            ? encryptedPreview(reply, result.conversationId, previewKey)
            : undefined;
        if (closed || !hasConversation(conversationId) || !registered.get(installation, handle)) {
          return;
        }

        await send(handle, conversationId, preview).catch(report);
      }),
    );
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

  function report() {
    if (!closed) logWarning("Reply notification unavailable");
  }

  function watchDelivery(submission: Submission, source: string | SubmissionId) {
    try {
      const followUp = typeof source === "number";
      const insert = followUp ? trackFollowUp : track;
      if (insert.run(submission.id, source).changes) {
        const delivery = followUp ? resume(submission.id) : deliver(submission);
        void delivery.catch(report);
      }
    } catch {
      report();
    }
  }

  for (const row of db
    .prepare("SELECT submission FROM deliveries WHERE claimed = 0 AND installation IS NOT NULL")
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
      watchDelivery(submission, installation);
    },
    watchForEveryDevice(submission: Submission) {
      watchDelivery(submission, everyDevice);
    },
    watchFollowUp(submission: Submission, originatingSubmissionId: SubmissionId) {
      watchDelivery(submission, originatingSubmissionId);
    },
    close() {
      closed = true;
      db.close();
    },
  };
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
