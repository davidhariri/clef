import type { Context } from "@earendil-works/chord";
import {
  type ConversationId,
  type DocumentReader,
  LiveDoc,
  type Storage,
  type SubmissionId,
} from "@earendil-works/pi-durable";

export async function directInput(
  reader: DocumentReader,
  storage: Storage,
  conversationId: ConversationId,
  context: Context,
): Promise<SubmissionId | undefined> {
  const live = await reader.snapshot(LiveDoc, conversationId, context);
  const input = live?.run?.inputs.at(-1);
  if (input === undefined) return;

  const submission = await storage.submission(input, context);
  const direct =
    submission?.status === "placed" && submission.requestId && !submission.requestId.includes("\n");
  return direct ? input : undefined;
}
