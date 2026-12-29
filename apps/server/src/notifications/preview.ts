import { createCipheriv, randomBytes } from "node:crypto";
import type { ConversationId, EntryId, SubmissionId } from "@earendil-works/pi-durable";

export type Preview = {
  title: string;
  body: string;
  tint?: number | null | undefined;
  shape?: string | undefined;
  badge?: number;
};

export type ReadPreview = (
  conversation: ConversationId,
  answer: EntryId,
  submission: SubmissionId,
) => Promise<Preview | undefined>;

function excerpt(value: string, limit: number) {
  const text = value.trim().replace(/\s+/gu, " ");
  if (text.length <= limit) {
    return text;
  }

  return `${text
    .slice(0, limit - 1)
    .replace(/[\uD800-\uDBFF]$/, "")
    .trimEnd()}…`;
}

export function encryptedPreview(reply: Preview, conversation: ConversationId, key: string) {
  try {
    if (!reply.body.trim()) {
      return;
    }

    const plaintext = JSON.stringify({
      title: excerpt(reply.title, 72),
      body: excerpt(reply.body, 240),
      tint: reply.tint ?? undefined,
      shape: reply.shape,
      badge: reply.badge,
    });
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "base64"), nonce);
    cipher.setAAD(Buffer.from(String(conversation)));
    return Buffer.concat([
      nonce,
      cipher.update(plaintext),
      cipher.final(),
      cipher.getAuthTag(),
    ]).toString("base64");
  } catch {
    return;
  }
}
