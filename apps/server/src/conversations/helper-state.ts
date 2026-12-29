import type { Context } from "@earendil-works/chord";
import {
  type ConversationId,
  type DocumentReader,
  defineDoc,
  type EntryId,
  type TaskId,
  type Tx,
} from "@earendil-works/pi-durable";
import { messageState } from "./message-state.ts";

export type HelperRecord = {
  name: string;
  conversation: ConversationId;
  jobs: TaskId<null>[];
  reported: EntryId[];
};

export const helperState = defineDoc<{
  helpers: HelperRecord[];
}>({
  kind: "clef.helpers",
  version: 1,
  scope: "conversation",
  checkpointWhen: (_, __, { deltasSinceBase }) => deltasSinceBase >= 256,
  history: "latest",
  fork: "initial",
  initial: () => ({
    helpers: [],
  }),
});

export const helperOwner = defineDoc<{
  agent?: ConversationId;
}>({
  kind: "clef.helper-owner",
  version: 1,
  scope: "conversation",
  checkpointWhen: () => false,
  history: "latest",
  fork: "initial",
  initial: () => ({}),
});

export async function agentOf(
  read: Pick<DocumentReader, "snapshot">,
  conversation: ConversationId,
  context: Context,
) {
  const owner = await read.snapshot(helperOwner, conversation, context);
  return String(owner?.agent ?? conversation);
}

export type AgentOf = typeof agentOf;

export function isWorking(helper: HelperRecord) {
  return helper.jobs.length > 0;
}

export async function showProgress(tx: Tx, agent: ConversationId) {
  const working = (await tx.doc(helperState, agent)).helpers.filter(isWorking).length;
  const messages = await tx.doc(messageState, agent);
  if (working)
    messages.helpers = {
      remaining: working,
      total: working,
    };
  else delete messages.helpers;
}

export async function endJobs(
  tx: Tx,
  agent: ConversationId,
  ended: (job: TaskId<null>) => boolean,
) {
  for (const helper of (await tx.doc(helperState, agent)).helpers) {
    helper.jobs = helper.jobs.filter((job) => !ended(job));
    if (!isWorking(helper)) helper.reported = [];
  }
  await showProgress(tx, agent);
}
