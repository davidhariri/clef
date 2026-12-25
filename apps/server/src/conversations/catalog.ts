import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
  type AgentChange,
  type ConversationId,
  configure,
  defineDoc,
  type Harness,
  InboxDoc,
  LiveDoc,
  type Tx,
} from "@earendil-works/pi-durable";
import type { InstructionFiles } from "../custom-instructions/index.ts";
import { isChatMessage, messageText } from "./snapshot.ts";

export type Chat = {
  id: number;
  key: string;
  title: string;
};

const catalog = defineDoc<{
  chats: Chat[];
  deletedKeys?: string[];
}>({
  kind: "clef.chats",
  version: 1,
  scope: "session",
  initial: () => ({
    chats: [],
  }),
});

export type ConversationSummary = {
  id: string;
  title: string;
  activity: number;
  lastMessage: string;
  status: "idle" | "responding";
};

async function initializeCatalog(harness: Harness, agent: AgentChange, files: InstructionFiles) {
  const current = await harness.snapshot(catalog, context);
  if (current) {
    for (const chat of current.chats) {
      files.prepare(chat.id, "existing");
    }
    return;
  }

  const root = await harness.root(context, {
    agent,
  });
  files.prepare(root.id, "new");

  await root.commit(async (tx) => {
    (await tx.doc(catalog)).chats.push({
      id: root.id,
      key: "",
      title: "Chief",
    });
  }, context);
}

export async function openCatalog(harness: Harness, agent: AgentChange, files: InstructionFiles) {
  await initializeCatalog(harness, agent, files);
  const state = await harness.documentState(catalog, context);
  if (!state?.value) {
    throw new Error("Conversation catalog is unavailable");
  }

  const chats = () => state.value?.chats ?? [];
  const find = (id: string) => chats().find((chat) => String(chat.id) === id);
  const has = (id: string) => find(id) !== undefined;
  const get = async (id: string) => {
    const chat = find(id);
    return chat && harness.conversation(chat.id as ConversationId, context);
  };

  function setTitle(id: string, title: string) {
    return harness.commit(async (tx) => {
      const chat = (await tx.doc(catalog)).chats.find((item) => String(item.id) === id);
      if (chat) {
        chat.title = title;
      }
    }, context);
  }

  async function newChat(tx: Tx, key: string, title: string): Promise<Chat> {
    const chat = await tx.createConversation({
      ownership: {
        kind: "ownerless",
      },
    });
    await configure(tx, chat.id, agent);
    files.prepare(chat.id, "new");

    return {
      id: chat.id,
      key,
      title,
    };
  }

  async function create(key: string, title: string) {
    const id = await harness.commit(async (tx) => {
      const index = await tx.doc(catalog);
      const existing = index.chats.find((chat) => chat.key === key);
      if (existing) {
        return existing.id;
      }

      if (index.deletedKeys?.includes(key)) {
        return undefined;
      }

      const chat = await newChat(tx, key, title);
      index.chats.push(chat);
      return chat.id;
    }, context);

    return id === undefined ? undefined : find(String(id));
  }

  function remove(id: string) {
    return harness.commit<"removed" | "missing" | "busy">(async (tx) => {
      const index = await tx.doc(catalog);
      const position = index.chats.findIndex((item) => String(item.id) === id);
      const chat = index.chats[position];
      if (!chat) {
        return "missing";
      }

      const conversationId = chat.id as ConversationId;
      const live = await tx.doc(LiveDoc, conversationId);
      const inbox = await tx.doc(InboxDoc, conversationId);
      if (live.run || inbox.items.length) {
        return "busy";
      }

      if (chat.key) {
        index.deletedKeys ??= [];
        index.deletedKeys.push(chat.key);
      }

      index.chats.splice(position, 1);
      if (!index.chats.length) {
        index.chats.push(await newChat(tx, "", "Chief"));
      }

      return "removed";
    }, context);
  }

  async function summary(chat: Chat): Promise<ConversationSummary> {
    const conversation = await harness.conversation(chat.id as ConversationId, context);
    if (!conversation) {
      throw new Error("Missing conversation");
    }

    const live = await harness.snapshot(LiveDoc, conversation.id, context);
    const latest = await conversation.entries({}, 12, undefined, context);
    const messages = latest.items.map((entry) => entry.model?.[0]);
    const turn = messages.find((message) => message?.role === "user");
    const last = messages.find((message) => isChatMessage(message, turn));

    return {
      id: String(chat.id),
      title: chat.title,
      activity: latest.items[0]?.id ?? conversation.id,
      lastMessage: last ? messageText(last).slice(0, 180) : "",
      status: live?.run ? "responding" : "idle",
    };
  }

  return {
    chats,
    find,
    has,
    get,
    create,
    remove,
    setTitle,
    summary,
    state,
  };
}

export type Catalog = Awaited<ReturnType<typeof openCatalog>>;
