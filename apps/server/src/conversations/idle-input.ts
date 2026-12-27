import type { Context } from "@earendil-works/chord";
import {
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
