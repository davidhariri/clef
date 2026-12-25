import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { type Conversation, createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { openWeb, type WebAccess } from "../web/index.ts";
import { type Catalog, type ConversationSummary, openCatalog } from "./catalog.ts";
import { selectModel } from "./model.ts";
import { automaticTitle, type ConversationSnapshot, createSnapshot } from "./snapshot.ts";

export type { ConversationSummary } from "./catalog.ts";

export type Conversations = {
  web: WebAccess;
  close(): Promise<void>;
  create(key: string): Promise<ConversationSummary>;
  rename(id: string, title: string): Promise<ConversationSummary | undefined>;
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
  const registry = createRegistry();
  const harness = await Harness.open(
    storage,
    {
      models,
      registry,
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
  const web = await openWeb(harness, registry);
  const catalog = await openCatalog(harness, root, agent);

  for (const chat of catalog.chats()) {
    const conversation = await catalog.get(String(chat.id));
    if (!conversation) {
      throw new Error("Conversation history is missing");
    }

    const current = await conversation.agent(BACKGROUND_CONTEXT);
    if (
      current.model?.provider !== model.provider ||
      current.model.modelId !== model.modelId ||
      current.instructions !== instructions
    ) {
      await conversation.configure(agent, BACKGROUND_CONTEXT);
    }
  }

  harness.resume();

  return createConversations(harness, catalog, web);
}

function createConversations(harness: Harness, catalog: Catalog, web: WebAccess): Conversations {
  return {
    web,
    async close() {
      web.close();
      catalog.state.dispose();
      await harness.close(BACKGROUND_CONTEXT);
    },
    async create(key) {
      return catalog.summary(await catalog.create(key));
    },
    async rename(id, title) {
      return (await catalog.setTitle(id, title)) ? catalog.summary(id) : undefined;
    },
    async get(id) {
      const conversation = await catalog.get(id);
      if (!conversation) {
        return undefined;
      }

      const state = await conversation.viewState(BACKGROUND_CONTEXT);
      try {
        return createSnapshot(state.value, catalog.find(id)?.title ?? "");
      } finally {
        state.dispose();
      }
    },
    has(id) {
      return catalog.find(id) !== undefined;
    },
    async list() {
      return Promise.all(catalog.chats().map((chat) => catalog.summary(String(chat.id))));
    },
    async send(id, text, requestId) {
      const conversation = await catalog.get(id);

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

      if (!catalog.find(id)?.title) {
        await catalog.setTitle(id, automaticTitle(text), true);
      }

      return String(submission.id);
    },
    async stop(id) {
      const conversation = await catalog.get(id);

      if (conversation === undefined) {
        return false;
      }

      await conversation.abort(BACKGROUND_CONTEXT);

      return true;
    },
    async subscribe(id, listener) {
      const conversation = await catalog.get(id);

      if (conversation === undefined) {
        return undefined;
      }

      return subscribe(conversation, catalog, listener);
    },
  };
}

async function subscribe(
  conversation: Conversation,
  catalog: Catalog,
  listener: (snapshot: ConversationSnapshot) => void | Promise<void>,
) {
  const state = await conversation.viewState(BACKGROUND_CONTEXT);
  const title = () => catalog.find(String(conversation.id))?.title ?? "";
  let current = title();
  const unsubscribe = state.subscribe((view) => listener(createSnapshot(view, current)));
  const unwatch = catalog.state.subscribe(async () => {
    if (current !== title()) {
      current = title();
      await listener(createSnapshot(state.value, current));
    }
  });

  return () => {
    unwatch();
    unsubscribe();
    state.dispose();
  };
}
