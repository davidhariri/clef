import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { type Conversation, createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { selectModel } from "./model.ts";
import { type ConversationSnapshot, createSnapshot } from "./snapshot.ts";

export type ConversationSummary = {
  id: string;
  status: ConversationSnapshot["status"];
};

export type Conversations = {
  close(): Promise<void>;
  get(id: string): Promise<ConversationSnapshot | undefined>;
  has(id: string): boolean;
  list(): Promise<ConversationSummary[]>;
  send(id: string, text: string, requestId: string): Promise<string | undefined>;
  stop(id: string): Promise<boolean>;
  subscribe(
    id: string,
    listener: (snapshot: ConversationSnapshot) => void | Promise<void>,
  ): Promise<(() => void) | undefined>;
};

export type ConversationOptions = {
  dataDirectory: string;
  modelId: string;
};

export async function openConversations(options: ConversationOptions): Promise<Conversations> {
  await mkdir(options.dataDirectory, {
    recursive: true,
    mode: 0o700,
  });

  const { models, model } = selectModel(options.modelId);
  const instructions = "You are Clef. Answer clearly and concisely.";

  const storage = await openNodeSqliteStorage(join(options.dataDirectory, "conversations.sqlite"));
  const harness = await Harness.open(
    storage,
    {
      models,
      registry: createRegistry(),
    },
    BACKGROUND_CONTEXT,
  );
  const agent = {
    model,
    instructions,
  };
  const root = await harness.root(BACKGROUND_CONTEXT, {
    agent,
  });
  const current = await root.agent(BACKGROUND_CONTEXT);

  if (
    current.model?.provider !== model.provider ||
    current.model.modelId !== model.modelId ||
    current.instructions !== instructions
  ) {
    await root.configure(agent, BACKGROUND_CONTEXT);
  }

  harness.resume();

  return createConversations(harness, root);
}

function createConversations(harness: Harness, root: Conversation): Conversations {
  const find = (id: string) => (id === String(root.id) ? root : undefined);

  return {
    async close() {
      await harness.close(BACKGROUND_CONTEXT);
    },
    async get(id) {
      const conversation = find(id);

      return conversation ? snapshot(conversation) : undefined;
    },
    has(id) {
      return find(id) !== undefined;
    },
    async list() {
      const current = await snapshot(root);

      return [
        {
          id: current.id,
          status: current.status,
        },
      ];
    },
    async send(id, text, requestId) {
      const conversation = find(id);

      if (conversation === undefined) {
        return undefined;
      }

      const submission = await conversation.submit(
        {
          type: "input",
          content: text,
          requestId,
        },
        BACKGROUND_CONTEXT,
      );

      return String(submission.id);
    },
    async stop(id) {
      const conversation = find(id);

      if (conversation === undefined) {
        return false;
      }

      await conversation.abort(BACKGROUND_CONTEXT);

      return true;
    },
    async subscribe(id, listener) {
      const conversation = find(id);

      if (conversation === undefined) {
        return undefined;
      }

      const state = await conversation.viewState(BACKGROUND_CONTEXT);
      const unsubscribe = state.subscribe(async (view) => {
        await listener(createSnapshot(view));
      });

      return () => {
        unsubscribe();
        state.dispose();
      };
    },
  };
}

async function snapshot(conversation: Conversation): Promise<ConversationSnapshot> {
  const state = await conversation.viewState(BACKGROUND_CONTEXT);

  try {
    return createSnapshot(state.value);
  } finally {
    state.dispose();
  }
}
