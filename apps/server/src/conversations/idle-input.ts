import { randomUUID } from "node:crypto";
import type { Context } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  type Conversation,
  ConversationBusy,
  type ConversationHandle,
  type Harness,
  InboxDoc,
} from "@earendil-works/pi-durable";

export async function submitWhenIdle<T>(
  harness: Harness,
  conversation: ConversationHandle,
  submit: () => Promise<T>,
  context: Context,
): Promise<T> {
  for (;;) {
    await conversation.waitForIdle(context);
    const inbox = await harness.snapshot(InboxDoc, conversation.id, context);
    const pending = inbox?.items.findLast((item) => item.mode === "steer");
    if (pending) {
      const question = await harness.submission(pending.id, context);
      await question?.wait(context);
      continue;
    }

    try {
      return await submit();
    } catch (error) {
      if (!(error instanceof ConversationBusy)) throw error;
    }
  }
}

export function submitNote(
  harness: Harness,
  conversation: Conversation,
  key: string,
  content: () => string | undefined,
) {
  return submitWhenIdle(
    harness,
    conversation,
    async () => {
      const text = content();
      if (text === undefined) return;

      return conversation.submit(
        {
          type: "input",
          requestId: key + randomUUID(),
          whenBusy: "reject",
          content: text,
        },
        BACKGROUND_CONTEXT,
      );
    },
    BACKGROUND_CONTEXT,
  );
}
