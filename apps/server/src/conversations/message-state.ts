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

export type Personal = {
  readThrough?: number;
  reactions: Record<string, string | null>;
};

export type MessageState = Personal & {
  others?: Record<string, Personal>;
  device?: Device;
  helpers?: HelperProgress;
  waiting?: (AgentReference & {
    job: number;
  })[];
  seenThrough: number;
};

export function personal(state: MessageState, creator: string, person: string): Personal {
  if (person === creator) return state;
  return (
    state.others?.[person] ?? {
      reactions: {},
    }
  );
}

export function changePersonal(
  state: MessageState,
  creator: string,
  person: string,
  change: (own: Personal) => void,
) {
  if (person === creator) return change(state);

  state.others ??= {};
  state.others[person] ??= {
    reactions: {},
  };
  change(state.others[person]);
}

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
