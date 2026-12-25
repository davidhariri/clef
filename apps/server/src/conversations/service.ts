import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { type Conversation, createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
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

  const models = createModels();
  models.setProvider(openaiProvider());

  if (models.getModel("openai", options.modelId) === undefined) {
    throw new Error(`Unknown OpenAI model: ${options.modelId}`);
  }

  const storage = await openNodeSqliteStorage(join(options.dataDirectory, "conversations.sqlite"));
  const harness = await Harness.open(
    storage,
    {
      models,
      registry: createRegistry(),
    },
    BACKGROUND_CONTEXT,
  );
  const root = await harness.root(BACKGROUND_CONTEXT, {
    agent: {
      model: {
        provider: "openai",
        modelId: options.modelId,
      },
    },
  });
  const agent = await root.agent(BACKGROUND_CONTEXT);

  if (agent.model?.provider !== "openai" || agent.model.modelId !== options.modelId) {
    await root.configure(
      {
        model: {
          provider: "openai",
          modelId: options.modelId,
        },
      },
      BACKGROUND_CONTEXT,
    );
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
