import type { Context } from "@earendil-works/chord";
import {
  type ConversationId,
  type DocumentReader,
  LiveDoc,
  type Storage,
  type SubmissionId,
} from "@earendil-works/pi-durable";

type InputArguments = [
  reader: DocumentReader,
  storage: Storage,
  conversationId: ConversationId,
  context: Context,
];

export async function currentInput(...[reader, storage, conversationId, context]: InputArguments) {
  const live = await reader.snapshot(LiveDoc, conversationId, context);
  const input = live?.run?.inputs.at(-1);
  if (input === undefined) return;

  const submission = await storage.submission(input, context);
  if (submission?.status !== "placed") return;
  return {
    input,
    entry: submission.entry,
    requestId: submission.requestId ?? "",
  };
}

export async function directInput(
  ...parameters: InputArguments
): Promise<SubmissionId | undefined> {
  const current = await currentInput(...parameters);
  return current?.requestId && !current.requestId.includes("\n") ? current.input : undefined;
}
