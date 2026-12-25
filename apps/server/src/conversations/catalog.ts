import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
  type AgentChange,
  type Conversation,
  type ConversationId,
  configure,
  defineDoc,
  type Harness,
  LiveDoc,
} from "@earendil-works/pi-durable";
import { automaticTitle, isChatMessage, messageText } from "./snapshot.ts";

type Chat = {
  id: number;
  key: string;
  title: string;
};

const catalog = defineDoc<{
  chats: Chat[];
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

async function firstTitle(conversation: Conversation) {
  const state = await conversation.viewState(context);

  try {
    const first = state.value.entries.find((entry) => entry.model?.[0]?.role === "user")
      ?.model?.[0];
    return first ? automaticTitle(messageText(first)) : "";
  } finally {
    state.dispose();
  }
}

export async function openCatalog(harness: Harness, root: Conversation, agent: AgentChange) {
  if (!(await harness.snapshot(catalog, context))) {
    const title = await firstTitle(root);
    await root.commit(async (tx) => {
      const index = await tx.doc(catalog);
      index.chats.push({
        id: root.id,
        key: "",
        title,
      });
    }, context);
  }

  const state = await harness.documentState(catalog, context);
  if (!state?.value) {
    throw new Error("Conversation catalog is unavailable");
  }

  const chats = () => state.value?.chats ?? [];
  const find = (id: string) => chats().find((chat) => String(chat.id) === id);
  const get = async (id: string) => {
    const chat = find(id);
    return chat && harness.conversation(chat.id as ConversationId, context);
  };

  async function setTitle(id: string, title: string, automatic = false) {
    return harness.commit(async (tx) => {
      const chat = (await tx.doc(catalog)).chats.find((item) => String(item.id) === id);
      if (!chat) {
        return false;
      }

      if (!automatic || !chat.title) {
        chat.title = title;
      }

      return true;
    }, context);
  }

  async function create(key: string) {
    const id = await harness.commit(async (tx) => {
      const index = await tx.doc(catalog);
      const existing = index.chats.find((chat) => chat.key === key);
      if (existing) {
        return existing.id;
      }

      const chat = await tx.createConversation({
        ownership: {
          kind: "ownerless",
        },
      });
      await configure(tx, chat.id, agent);
      index.chats.push({
        id: chat.id,
        key,
        title: "",
      });
      return chat.id;
    }, context);

    return String(id);
  }

  async function summary(id: string): Promise<ConversationSummary> {
    const conversation = await get(id);
    if (!conversation) {
      throw new Error("Missing conversation");
    }

    const live = await harness.snapshot(LiveDoc, conversation.id, context);
    const latest = await conversation.entries({}, 12, undefined, context);
    const last = latest.items.map((entry) => entry.model?.[0]).find(isChatMessage);

    return {
      id,
      title: find(id)?.title || "New Chat",
      activity: latest.items[0]?.id ?? conversation.id,
      lastMessage: last ? messageText(last).slice(0, 180) : "",
      status: live?.run ? "responding" : "idle",
    };
  }

  return {
    chats,
    find,
    get,
    create,
    setTitle,
    summary,
    state,
  };
}

export type Catalog = Awaited<ReturnType<typeof openCatalog>>;
