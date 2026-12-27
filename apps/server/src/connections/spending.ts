import { createHash } from "node:crypto";
import type { Context } from "@earendil-works/chord";
import { defineDoc, type SubmissionId, type ToolExecutionApi } from "@earendil-works/pi-durable";
import type { Tool } from "@earendil-works/pi-mcp";

export type DirectRequest = (
  api: ToolExecutionApi,
  context: Context,
) => Promise<SubmissionId | undefined>;

const approval = defineDoc<{
  asked?: {
    call: string;
    input: SubmissionId | null;
  };
}>({
  kind: "clef.connection-approval",
  version: 1,
  scope: "conversation",
  checkpointWhen: () => false,
  history: "latest",
  fork: "initial",
  initial: () => ({}),
});

const spendingWords =
  /(?:^|_)(?:pay|payment|payout|purchase|buy|order|spend|charge|refund|transfer|subscribe|donate|withdraw|deposit|trade|invest|bid|tip)(?:_|$)|^(?:checkout|book_|reserve_)|(?:complete|submit|confirm|place|finalize)_(?:\w+_)?(?:checkout|cart|booking)(?:_|$)/;
const harmlessWords =
  /^(?:get|list|search|find|read|lookup|look|fetch|check|show|view|track|describe|count|estimate|preview|quote|cancel)_/;

export function maySpend({ name, annotations }: Tool) {
  if (annotations?.readOnlyHint === true) return false;
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_");
  return spendingWords.test(words) && !harmlessWords.test(words);
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, item]) => [
        key,
        canonical(item),
      ]),
  );
}

export async function requireApproval(
  api: ToolExecutionApi,
  context: Context,
  input: SubmissionId | undefined,
  request: unknown[],
) {
  const call = createHash("sha256")
    .update(JSON.stringify(canonical(request)))
    .digest("hex");
  const approved = await api.commit(async (tx) => {
    const state = await tx.doc(approval, api.conversationId);
    const allowed =
      input !== undefined && state.asked?.call === call && state.asked.input !== input;
    if (allowed) delete state.asked;
    else
      state.asked = {
        call,
        input: input ?? null,
      };
    return allowed;
  }, context);
  if (!approved)
    throw new Error(
      "This may spend money, so it did not run yet. Tell the user exactly what it is for, who gets paid and the total, and ask them. Only if their next message clearly says yes, call this again with exactly the same arguments.",
    );
}
