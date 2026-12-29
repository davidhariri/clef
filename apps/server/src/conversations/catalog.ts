import { randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai/models";
import {
  type AgentChange,
  AgentDoc,
  type Conversation,
  type ConversationId,
  type Cursor,
  configure,
  defineDoc,
  type EntryId,
  type EntryRecord,
  type Harness,
  InboxDoc,
  LiveDoc,
  type Storage,
  type Tx,
  UserEntry,
} from "@earendil-works/pi-durable";
import type { InstructionFiles } from "../custom-instructions/index.ts";
import { HttpError } from "../http/index.ts";
import { allAgentsHadInternet, offerWeb } from "../web/index.ts";
import { helperState } from "./helper-state.ts";
import { messageState } from "./message-state.ts";
import { type ModelChoice, modelRef } from "./model.ts";
import { imageModel } from "./openai-images.ts";
import { agentReaction } from "./reactions.ts";
import { routineState } from "./routine-state.ts";
import { sentMessage, sentText } from "./send-message.ts";
import {
  agentEntry,
  countUnread,
  isChatMessage,
  isHiddenInput,
  isQuietTurn,
  messageText,
  privateNote,
  routineEntry,
} from "./snapshot.ts";

export const agentShapes = [
  "home",
  "cloud",
  "suitcase",
  "mug",
] as const;

export type AgentShape = (typeof agentShapes)[number];

export const defaultShape: AgentShape = "home";

export type Chat = {
  id: number;
  key: string;
  cacheSessionId?: string;
  tint?: number | null;
  shape?: AgentShape;
  internet?: boolean;
  title: string;
};

const catalog = defineDoc<{
  chats: Chat[];
  pinned?: number[];
  deletedKeys?: string[];
  erasing?: number[];
}>({
  kind: "clef.chats",
  version: 1,
  scope: "session",
  checkpointWhen: ({ erasing }) => Boolean(erasing?.length),
  initial: () => ({
    chats: [],
  }),
});

export async function agentsToErase(storage: Storage) {
  const record = await storage.findDocument(
    {
      kind: catalog.definition.kind,
      scope: {
        kind: "session",
      },
    },
    "current",
    context,
  );
  const saved = record && (await storage.document(record.id, "current", context));
  const { erasing = [] } = (saved?.value ?? {}) as {
    erasing?: number[];
  };
  return erasing;
}

export type ConversationSummary = {
  id: string;
  title: string;
  tint: number | null;
  shape: AgentShape;
  activity: number;
  lastMessage: string;
  status: "idle" | "responding";
  unread: number;
  pinned: number | null;
};

const unreadPage = 128;
const maximumUnreadEntries = 512;

function withoutPin(pinned: number[] = [], id: number) {
  return pinned.filter((item) => item !== id);
}

async function latestEntry(tx: Tx, conversationId: ConversationId) {
  const page = await tx.scanEntries(
    {
      conversationId,
    },
    1,
  );
  return page.items[0]?.id ?? 0;
}

function startsUnread(entry: EntryRecord, readThrough: number) {
  const message = entry.model?.[0];
  if (message?.role !== "user" || entry.kind === privateNote) return false;
  return entry.id <= readThrough || (UserEntry.is(entry) && !isHiddenInput(message));
}

async function unreadEntries(conversation: Conversation, readThrough: number) {
  const entries: EntryRecord[] = [];
  let cursor: Cursor | undefined;
  do {
    const page = await conversation.entries({}, unreadPage, cursor, context);
    const start = page.items.findIndex((entry) => startsUnread(entry, readThrough));
    if (start >= 0) return entries.concat(page.items.slice(0, start + 1));

    entries.push(...page.items);
    cursor = page.next;
  } while (cursor && entries.length < maximumUnreadEntries);

  return entries;
}

async function useInternet(tx: Tx, agent: ConversationId, internet: boolean) {
  const { helpers } = await tx.doc(helperState, agent);
  for (const id of [
    agent,
    ...helpers.map(({ conversation }) => conversation),
  ]) {
    await offerWeb(tx, id, internet);
  }
}

async function initializeCatalog(
  harness: Harness,
  agent: () => AgentChange,
  files: InstructionFiles,
) {
  const current = await harness.snapshot(catalog, context);
  if (current) {
    const hadInternet = await allAgentsHadInternet(harness);
    await harness.commit(async (tx) => {
      for (const chat of (await tx.doc(catalog)).chats) {
        chat.cacheSessionId ??= randomUUID();
        files.prepare(chat.id, "existing");
        const id = chat.id as ConversationId;
        const state = await tx.doc(messageState, id);
        state.readThrough ??= await latestEntry(tx, id);
        if (chat.internet === undefined) {
          chat.internet = hadInternet;
          await useInternet(tx, id, hadInternet);
        }
      }
    }, context);
    return;
  }

  const root = await harness.root(context, {
    agent: agent(),
  });
  files.prepare(root.id, "new");

  await root.commit(async (tx) => {
    (await tx.doc(messageState, root.id)).readThrough = 0;
    await useInternet(tx, root.id, false);
    (await tx.doc(catalog)).chats.push({
      id: root.id,
      cacheSessionId: randomUUID(),
      key: "",
      internet: false,
      title: "Chief",
    });
  }, context);
}

export type SettingsChange = {
  tint?: number | null;
  shape?: AgentShape;
  internet?: boolean;
  selection?: ModelChoice;
  thinkingLevel?: string;
};

export async function busy(tx: Tx, id: ConversationId, includeCompactions = false) {
  const live = await tx.doc(LiveDoc, id);
  const inbox = await tx.doc(InboxDoc, id);
  return Boolean(
    live.run || inbox.items.length || (includeCompactions && live.compactions?.length),
  );
}

async function changeModel(
  tx: Tx,
  id: ConversationId,
  change: SettingsChange,
  options: ModelChoice[],
) {
  const { model, thinkingLevel = "off" } = await tx.doc(AgentDoc, id);
  const provider = change.selection?.provider ?? model?.provider;
  const name = change.selection?.model ?? model?.modelId;
  const choice = options.find((item) => item.provider === provider && item.model === name);
  if (!choice || choice.supportsTools === false)
    throw new HttpError(400, "invalid_model", "Choose an available model with tool support");

  const switching = model?.provider !== provider || model?.modelId !== name;
  const requested = change.thinkingLevel ?? (switching ? "off" : thinkingLevel);
  const level =
    requested === "off" ? "off" : choice.thinkingLevels?.find((item) => item === requested);
  if (!level) throw new HttpError(400, "invalid_thinking", "Choose an available thinking level");
  if (!switching && level === thinkingLevel) return;

  if ((await busy(tx, id, true)) || (await tx.doc(messageState, id)).helpers) {
    throw new HttpError(
      409,
      "conversation_busy",
      "Wait for the reply before changing the model or thinking level",
    );
  }

  await configure(tx, id, {
    model: modelRef(choice),
    thinkingLevel: level,
  });
}

export async function openCatalog(
  harness: Harness,
  agent: () => AgentChange,
  files: InstructionFiles,
  choices: () => Promise<ModelChoice[]>,
  models: Models,
) {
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

  function approved(selection: ModelChoice) {
    return models.getModel(selection.provider, selection.model);
  }

  async function currentModel(id: ConversationId) {
    const agent = await harness.snapshot(AgentDoc, id, context);
    if (!agent?.model) throw new Error("Missing agent model");

    return {
      provider: agent.model.provider,
      model: agent.model.modelId,
      thinkingLevel: agent.thinkingLevel ?? "off",
    };
  }

  async function forInput(id: string) {
    const conversation = await get(id);
    if (conversation && !approved(await currentModel(conversation.id))) {
      throw new HttpError(409, "model_unavailable", "Choose an available model in Agent Settings");
    }

    return conversation;
  }

  async function changeChat(tx: Tx, chat: Chat, { tint, shape, internet }: SettingsChange) {
    if (tint !== undefined) chat.tint = tint;
    if (shape) chat.shape = shape;
    if (internet === undefined) return;

    chat.internet = internet;
    await useInternet(tx, chat.id as ConversationId, internet);
  }

  function changeSettings(id: string, change: SettingsChange, options: ModelChoice[]) {
    return harness.commit(async (tx) => {
      const chat = (await tx.doc(catalog)).chats.find((item) => String(item.id) === id);
      if (!chat) throw new HttpError(404, "not_found", "Conversation was not found");

      await changeChat(tx, chat, change);
      if (change.selection || change.thinkingLevel !== undefined) {
        await changeModel(tx, chat.id as ConversationId, change, options.filter(approved));
      }
    }, context);
  }

  const image = models.getModelOfType("image", imageModel.provider, imageModel.id);

  function imageFor(selection: ModelChoice) {
    return image && selection.provider === image.provider && approved(selection)
      ? image.id
      : undefined;
  }

  async function settings(id: string, change?: SettingsChange) {
    if (!has(id)) throw new HttpError(404, "not_found", "Conversation was not found");

    const changesModel = change?.selection || change?.thinkingLevel !== undefined;
    if (change && !changesModel) await changeSettings(id, change, []);
    const options = await choices();
    if (change && changesModel) await changeSettings(id, change, options);

    const chat = find(id);
    if (!chat) throw new HttpError(404, "not_found", "Conversation was not found");

    const selection = await currentModel(chat.id as ConversationId);
    return {
      ...selection,
      imageModel: imageFor(selection),
      tint: chat.tint ?? null,
      shape: chat.shape ?? defaultShape,
      internet: chat.internet === true,
      models: options,
    };
  }

  async function canGenerateImage(tx: Tx, id: ConversationId) {
    const { model } = await tx.doc(AgentDoc, id);
    return (
      model &&
      imageFor({
        provider: model.provider,
        model: model.modelId,
      }) &&
      (await tx.doc(catalog)).chats.some((chat) => chat.id === id)
    );
  }

  function setTitle(id: string, title: string) {
    return harness.commit(async (tx) => {
      const chat = (await tx.doc(catalog)).chats.find((item) => String(item.id) === id);
      if (chat) {
        chat.title = title;
      }
    }, context);
  }

  async function newChat(tx: Tx, key: string, title: string, internet: boolean): Promise<Chat> {
    const chat = await tx.createConversation({
      ownership: {
        kind: "ownerless",
      },
    });
    await configure(tx, chat.id, agent());
    await useInternet(tx, chat.id, internet);
    (await tx.doc(messageState, chat.id)).readThrough = 0;
    files.prepare(chat.id, "new");

    return {
      id: chat.id,
      cacheSessionId: randomUUID(),
      key,
      internet,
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

      const chat = await newChat(
        tx,
        key,
        title,
        index.chats.some(({ internet }) => internet),
      );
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
      if (
        (await busy(tx, conversationId)) ||
        (await tx.doc(messageState, conversationId)).helpers
      ) {
        return "busy";
      }

      if (chat.key) {
        index.deletedKeys ??= [];
        index.deletedKeys.push(chat.key);
      }

      index.erasing ??= [];
      index.erasing.push(chat.id);

      const routines = await tx.doc(routineState);
      routines.items = routines.items.filter((item) => item.agent !== id);
      index.chats.splice(position, 1);
      index.pinned = withoutPin(index.pinned, chat.id);
      if (!index.chats.length) {
        index.chats.push(await newChat(tx, "", "Chief", chat.internet === true));
      }

      unreadCounts.delete(conversationId);
      return "removed";
    }, context);
  }

  function pin(ids: string[]) {
    return harness.commit(async (tx) => {
      const index = await tx.doc(catalog);
      index.pinned = ids.flatMap((id) => {
        const chat = index.chats.find((item) => String(item.id) === id);
        return chat
          ? [
              chat.id,
            ]
          : [];
      });
    }, context);
  }

  function pinPosition(id: number) {
    const position = state?.value?.pinned?.indexOf(id) ?? -1;
    return position < 0 ? null : position;
  }

  function forgetErased(erased: number[]) {
    return harness.commit(async (tx) => {
      const index = await tx.doc(catalog);
      index.erasing = (index.erasing ?? []).filter((id) => !erased.includes(id));
    }, context);
  }

  const unreadCounts = new Map<
    number,
    {
      latest: EntryId;
      readThrough: number;
      count: number;
    }
  >();

  async function unread(conversation: Conversation, latest: EntryId | undefined) {
    const state = await harness.snapshot(messageState, conversation.id, context);
    const readThrough = state?.readThrough ?? 0;
    if (latest === undefined || latest <= readThrough) return 0;

    const known = unreadCounts.get(conversation.id);
    if (known?.latest === latest && known.readThrough === readThrough) return known.count;

    const count = countUnread(await unreadEntries(conversation, readThrough), readThrough);
    unreadCounts.set(conversation.id, {
      latest,
      readThrough,
      count,
    });
    return count;
  }

  async function totalUnread() {
    const counts = await Promise.all(
      chats().map(async (chat) => {
        const conversation = await harness.conversation(chat.id as ConversationId, context);
        const latest = await conversation?.entries({}, 1, undefined, context);
        return conversation ? unread(conversation, latest?.items[0]?.id) : 0;
      }),
    );
    return counts.reduce((total, count) => total + count, 0);
  }

  function read(id: string, through: number) {
    return harness.commit(async (tx) => {
      const chat = (await tx.doc(catalog)).chats.find((item) => String(item.id) === id);
      if (!chat) return false;

      const conversationId = chat.id as ConversationId;
      const latest = Math.min(through, await latestEntry(tx, conversationId));
      const state = await tx.doc(messageState, conversationId);
      if (latest > (state.readThrough ?? 0)) state.readThrough = latest;
      return true;
    }, context);
  }

  async function summary(chat: Chat): Promise<ConversationSummary> {
    const conversation = await harness.conversation(chat.id as ConversationId, context);
    if (!conversation) {
      throw new Error("Missing conversation");
    }

    const live = await harness.snapshot(LiveDoc, conversation.id, context);
    const latest = await conversation.entries({}, 12, undefined, context);
    const unprompted = new Set(
      latest.items
        .filter((entry) => routineEntry.is(entry) || agentEntry.is(entry))
        .map((entry) => entry.model?.[0]),
    );
    const messages = latest.items
      .filter(({ kind }) => kind !== privateNote)
      .map((entry) => entry.model?.[0]);
    const last = messages.find((message, index) => {
      const turn = messages.slice(index + 1).find((earlier) => earlier?.role === "user");
      if (unprompted.has(message)) return false;
      if (!isChatMessage(message, turn)) return !!sentMessage(message);
      if (message.role !== "assistant" || !turn || isHiddenInput(turn) || unprompted.has(turn))
        return true;
      return !agentReaction(message, messageText(message));
    });

    const sent = sentMessage(last);
    return {
      id: String(chat.id),
      title: chat.title,
      tint: chat.tint ?? null,
      shape: chat.shape ?? defaultShape,
      activity: latest.items[0]?.id ?? conversation.id,
      lastMessage: last ? (sent ? sentText(sent) : messageText(last)).slice(0, 180) : "",
      status: live?.run && !isQuietTurn(messages) ? "responding" : "idle",
      unread: await unread(conversation, latest.items[0]?.id),
      pinned: pinPosition(chat.id),
    };
  }

  return {
    chats,
    find,
    has,
    get,
    forInput,
    canGenerateImage,
    settings,
    create,
    remove,
    forgetErased,
    setTitle,
    pin,
    read,
    totalUnread,
    summary,
    state,
  };
}

export type Catalog = Awaited<ReturnType<typeof openCatalog>>;
