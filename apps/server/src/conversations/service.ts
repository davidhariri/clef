import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { type Conversation, createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { type CustomInstructions, openCustomInstructions } from "../custom-instructions/index.ts";
import { type Notifications, notifications } from "../notifications/index.ts";
import { openWeb, type WebAccess } from "../web/index.ts";
import { type Catalog, type ConversationSummary, openCatalog } from "./catalog.ts";
import { selectModel } from "./model.ts";
import {
  automaticTitle,
  type ConversationSnapshot,
  createSnapshot,
  messageText,
  type NerdMode,
  userContent,
} from "./snapshot.ts";

export type { ConversationSummary } from "./catalog.ts";

export type Conversations = {
  customInstructions: CustomInstructions;
  web: WebAccess;
  push: Notifications;
  close(): Promise<void>;
  create(key: string): Promise<ConversationSummary>;
  rename(id: string, title: string): Promise<ConversationSummary | undefined>;
  get(id: string, nerd: NerdMode): Promise<ConversationSnapshot | undefined>;
  has(id: string): boolean;
  list(): Promise<ConversationSummary[]>;
  send(
    id: string,
    input: {
      text: string;
      utcOffsetMinutes: number;
      installation?: string;
    },
    requestId: string,
  ): Promise<string | undefined>;
  stop(id: string): Promise<boolean>;
  subscribe(
    id: string,
    nerd: NerdMode,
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
  const customInstructions = openCustomInstructions(options.dataDirectory, registry);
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

  const push = notifications(options.dataDirectory, harness, async (id, answer) => {
    const record = await storage.entry(id, answer, BACKGROUND_CONTEXT);
    const message = record?.entry.model?.[0];
    if (message?.role !== "assistant" || message.stopReason === "toolUse") {
      return;
    }

    return {
      title: catalog.find(String(id))?.title || "New Chat",
      body: messageText(message),
    };
  });

  return createConversations(harness, catalog, customInstructions, web, push);
}

function createConversations(
  harness: Harness,
  catalog: Catalog,
  customInstructions: CustomInstructions,
  web: WebAccess,
  push: Notifications,
): Conversations {
  return {
    customInstructions,
    web,
    push,
    async close() {
      push.close();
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
    async get(id, nerd) {
      const conversation = await catalog.get(id);
      if (!conversation) {
        return undefined;
      }

      const state = await conversation.viewState(BACKGROUND_CONTEXT);
      try {
        return createSnapshot(state.value, catalog.find(id)?.title ?? "", nerd);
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
    async send(id, { text, utcOffsetMinutes, installation }, requestId) {
      const conversation = await catalog.get(id);

      if (conversation === undefined) {
        return undefined;
      }

      const submission = await conversation.submit(
        {
          type: "input",
          content: userContent(text, utcOffsetMinutes),
          requestId,
        },
        BACKGROUND_CONTEXT,
      );

      if (installation) {
        push.watch(submission, installation);
      }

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
    async subscribe(id, nerd, listener) {
      const conversation = await catalog.get(id);

      if (conversation === undefined) {
        return undefined;
      }

      return subscribe(conversation, catalog, nerd, listener);
    },
  };
}

async function subscribe(
  conversation: Conversation,
  catalog: Catalog,
  nerd: NerdMode,
  listener: (snapshot: ConversationSnapshot) => void | Promise<void>,
) {
  const state = await conversation.viewState(BACKGROUND_CONTEXT);
  const title = () => catalog.find(String(conversation.id))?.title ?? "";
  let current = title();
  let lastEntry: number | undefined;
  let responding: boolean | undefined;
  const unsubscribe = state.subscribe((view) => {
    if (nerd) {
      const entry = view.entries.at(-1)?.id;
      const active = Boolean(view.docs["pi.live"]?.run);
      if (entry === lastEntry && active === responding) {
        return;
      }

      lastEntry = entry;
      responding = active;
    }

    return listener(createSnapshot(view, current, nerd));
  });
  const unwatch = catalog.state.subscribe(async () => {
    if (current !== title()) {
      current = title();
      await listener(createSnapshot(state.value, current, nerd));
    }
  });

  return () => {
    unwatch();
    unsubscribe();
    state.dispose();
  };
}
