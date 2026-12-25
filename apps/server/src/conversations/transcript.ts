import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type {
  Conversation,
  Cursor,
  EntryId,
  Harness,
  Storage,
  SubmissionRecord,
} from "@earendil-works/pi-durable";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export async function openTranscript(
  conversation: Conversation,
  harness: Harness,
  storage: Storage,
) {
  const conversationId = conversation.id;
  const requestIds = new Map<EntryId, string>();
  const state = await conversation.viewState(context);

  function remember({ type, entry, requestId }: SubmissionRecord) {
    if (type === "input" && entry !== undefined && requestId && uuid.test(requestId)) {
      requestIds.set(entry, requestId);
    }
  }

  const unsubscribe = harness.subscribeCommits(({ changes }) => {
    for (const change of changes) {
      if (change.type === "submission" && change.value.conversationId === conversationId) {
        remember(change.value);
      }
    }
  });

  function dispose() {
    unsubscribe();
    state.dispose();
  }

  try {
    let cursor: Cursor | undefined;
    do {
      const page = await storage.scanSubmissions(
        {
          conversationId,
        },
        256,
        cursor,
        context,
      );
      for (const submission of page.items) remember(submission);
      cursor = page.next;
    } while (cursor);

    return {
      state,
      requestIds,
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
