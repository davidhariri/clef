import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type {
  Conversation,
  Cursor,
  EntryId,
  Harness,
  Storage,
  SubmissionRecord,
} from "@earendil-works/pi-durable";
import { messageState } from "./message-state.ts";
import { agentAnswerKey, reportKey } from "./private-input.ts";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export async function openTranscript(
  conversation: Conversation,
  harness: Harness,
  storage: Storage,
) {
  const conversationId = conversation.id;
  const requestIds = new Map<EntryId, string>();
  const state = await conversation.viewState(context);
  let answeredThrough = 0;

  function remember(submission: SubmissionRecord) {
    const { type, entry, requestId } = submission;
    if (entry === undefined) return;
    if (requestId?.startsWith(reportKey) || requestId?.startsWith(agentAnswerKey)) return;

    if (requestId && uuid.test(requestId)) requestIds.set(entry, requestId);
    if (type === "input" && submission.status === "done")
      answeredThrough = Math.max(answeredThrough, entry);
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

    const metadata = await harness.documentState(messageState, conversationId, context);
    if (!metadata) throw new Error("Missing message state");

    return {
      state,
      metadata,
      details() {
        const value = metadata.value;
        if (!value) throw new Error("Missing message state");

        return {
          requestIds,
          ...value,
          seenThrough: Math.max(value.seenThrough, answeredThrough),
        };
      },
      dispose() {
        metadata.dispose();
        dispose();
      },
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
