import {
  AssistantEntry,
  type ConversationId,
  type Cursor,
  type EntryId,
  ToolResultEntry,
  type Tx,
} from "@earendil-works/pi-durable";
import { HttpError } from "../http/index.ts";
import { fileList } from "./attachments.ts";
import { isFromPerson, senderOf } from "./group.ts";
import { agentReaction } from "./reactions.ts";
import { sentMessage, sentText } from "./send-message.ts";
import { isHiddenInput, isReactionNote, messageText, privateNote, type Reply } from "./snapshot.ts";

export function messageId(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^[1-9]\d*$/.test(value) ||
    !Number.isSafeInteger(Number(value))
  ) {
    throw new HttpError(400, "invalid_message_id", "Use a numeric message ID");
  }

  return value;
}

export async function messageTarget(
  tx: Tx,
  conversationId: ConversationId,
  id: string,
): Promise<Reply> {
  const missing = new HttpError(404, "not_found", "Message was not found");
  const entry = await tx.entry(Number(id) as EntryId);
  if (entry?.conversationId !== conversationId || entry.head !== undefined) throw missing;

  const head = (await tx.latestHeadMarker(conversationId))?.head;
  if (head !== undefined && entry.id < head) throw missing;

  const message = entry.model?.[0];
  const sent = sentMessage(message);
  if (sent && ToolResultEntry.is(entry))
    return {
      id,
      role: "assistant",
      text: sentText(sent),
    };

  if (message?.role === "user" && isFromPerson(entry) && !isHiddenInput(message)) {
    return {
      id,
      role: message.role,
      from: senderOf(entry)?.name,
      text:
        messageText(message) ||
        fileList(message)
          ?.map((file) => file.name)
          .join(", ") ||
        "",
    };
  }

  if (
    message?.role !== "assistant" ||
    !AssistantEntry.is(entry) ||
    (message.stopReason !== "stop" && message.stopReason !== "length") ||
    message.content.some((block) => block.type === "toolCall")
  ) {
    throw missing;
  }

  const text = messageText(message);
  if (
    !text.trim() ||
    (agentReaction(message, text) && (await answersUser(tx, conversationId, entry.id, head)))
  ) {
    throw missing;
  }

  return {
    id,
    role: message.role,
    text,
  };
}

async function answersUser(
  tx: Tx,
  conversationId: ConversationId,
  maxEntryId: EntryId,
  head?: EntryId,
) {
  let cursor: Cursor | undefined;
  do {
    const page = await tx.scanEntries(
      {
        conversationId,
        maxEntryId,
        ...(head
          ? {
              minEntryId: head,
            }
          : {}),
      },
      16,
      cursor,
    );
    const turn = page.items.find(
      (entry) => entry.kind !== privateNote && entry.model?.[0]?.role === "user",
    );
    const user = turn?.model?.[0];
    if (turn && user?.role === "user")
      return isFromPerson(turn) && (!isHiddenInput(user) || isReactionNote(user));
    cursor = page.next;
  } while (cursor);

  return false;
}
