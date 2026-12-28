import {
  defineDoc,
  defineExtension,
  GenerationTask,
  type Harness,
  hook,
  LiveDoc,
  type Storage,
} from "@earendil-works/pi-durable";
import { type AgentReference, isHiddenInput } from "./snapshot.ts";

export type HelperProgress = {
  remaining: number;
  total: number;
};

export type Device = {
  installation?: string;
  timeZone?: string;
};

export type MessageState = {
  device?: Device;
  helpers?: HelperProgress;
  waiting?: (AgentReference & {
    job: number;
  })[];
  readThrough?: number;
  seenThrough: number;
  reactions: Record<string, string | null>;
};

export const messageState = defineDoc<MessageState>({
  kind: "clef.messages",
  version: 1,
  scope: "conversation",
  checkpointWhen: () => false,
  history: "latest",
  fork: "initial",
  initial: () => ({
    seenThrough: 0,
    reactions: {},
  }),
});

export function receiptExtension(harness: Harness, storage: Storage) {
  return defineExtension({
    name: "receipts",
    hooks: [
      hook(GenerationTask, {
        async beforeRequest({ messages }, api, context) {
          const user = messages.findLast((message) => message.role === "user");
          if (!user || isHiddenInput(user)) return;

          const live = await api.snapshot(LiveDoc, api.conversationId, context);
          const input = live?.run?.inputs.at(-1);
          if (input === undefined) return;

          const placed = await storage.submission(input, context);
          if (placed?.status !== "placed") return;

          await harness.commit(async (tx) => {
            const state = await tx.doc(messageState, api.conversationId);
            if (placed.entry > state.seenThrough) state.seenThrough = placed.entry;
          }, context);
          return undefined;
        },
      }),
    ],
  });
}
