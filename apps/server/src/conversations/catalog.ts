import { randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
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
import { type Directory, ownerId, type Right } from "../people/index.ts";
import { allAgentsHadInternet, codeModeName } from "../web/index.ts";
import { groupEntry, type PersonReference, senderOf } from "./group.ts";
import { helperState } from "./helper-state.ts";
import { changePersonal, type MessageState, messageState, personal } from "./message-state.ts";
import { type ModelChoice, modelRef } from "./model.ts";
import { imageModel } from "./openai-images.ts";
import { listAgentsName, messageAgentName } from "./private-input.ts";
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
  creator?: string;
  shared?: boolean;
  silent?: string[];
  former?: PersonReference;
};

export function creatorOf({ creator }: Pick<Partial<Chat>, "creator">) {
  return creator ?? ownerId;
}

type Index = {
  chats: Chat[];
  pinned?: number[];
  pinnedBy?: Record<string, number[]>;
  deletedKeys?: string[];
  erasing?: number[];
};

const catalog = defineDoc<Index>({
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
  shared?: true;
  sender?: string;
  alerts?: boolean;
  canManage?: boolean;
  canRemove?: boolean;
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

function lastChatEntry(items: readonly EntryRecord[]) {
  const visible = items.filter(({ kind }) => kind !== privateNote);
  return visible.find((entry, index) => {
    const message = entry.model?.[0];
    const turn = visible.slice(index + 1).find((earlier) => earlier.model?.[0]?.role === "user");
    const found = turn?.model?.[0];
    const user = found?.role === "user" ? found : undefined;
    if (isUnprompted(entry)) return false;
    if (!isChatMessage(message, user)) return !!sentMessage(message);
    if (message.role !== "assistant" || !turn || !user || isHiddenInput(user) || isUnprompted(turn))
      return true;
    return !agentReaction(message, messageText(message));
  });
}

function isUnprompted(entry: EntryRecord) {
  return routineEntry.is(entry) || agentEntry.is(entry);
}

function previewText(message: Message | undefined) {
  const sent = sentMessage(message);
  const text = sent ? sentText(sent) : isChatMessage(message) ? messageText(message) : "";
  return text.slice(0, 180);
}

function startsUnread(entry: EntryRecord, readThrough: number, person: string) {
  if (groupEntry.is(entry)) return entry.id <= readThrough || entry.data.from.id === person;

  const message = entry.model?.[0];
  if (message?.role !== "user" || entry.kind === privateNote) return false;
  return entry.id <= readThrough || (UserEntry.is(entry) && !isHiddenInput(message));
}

async function unreadEntries(conversation: Conversation, readThrough: number, person: string) {
  const entries: EntryRecord[] = [];
  let cursor: Cursor | undefined;
  do {
    const page = await conversation.entries({}, unreadPage, cursor, context);
    const start = page.items.findIndex((entry) => startsUnread(entry, readThrough, person));
    if (start >= 0) return entries.concat(page.items.slice(0, start + 1));

    entries.push(...page.items);
    cursor = page.next;
  } while (cursor && entries.length < maximumUnreadEntries);

  return entries;
}

async function offerTools(tx: Tx, chat: Pick<Chat, "id" | "internet" | "shared">) {
  const remove = [
    ...(chat.internet
      ? []
      : [
          codeModeName,
        ]),
    ...(chat.shared
      ? [
          listAgentsName,
          messageAgentName,
        ]
      : []),
  ];
  const agent = chat.id as ConversationId;
  const { helpers } = await tx.doc(helperState, agent);
  for (const id of [
    agent,
    ...helpers.map(({ conversation }) => conversation),
  ]) {
    const settings = await tx.doc(AgentDoc, id);
    if (remove.length)
      settings.modelTools = {
        remove,
      };
    else delete settings.modelTools;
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
          await offerTools(tx, chat);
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
    await offerTools(tx, root);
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
  shared?: boolean;
};

function removePins(index: Index, id: number) {
  index.pinned = withoutPin(index.pinned, id);
  if (!index.pinnedBy) return;
  for (const [person, pins] of Object.entries(index.pinnedBy))
    index.pinnedBy[person] = withoutPin(pins, id);
}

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
  people: Directory,
) {
  await initializeCatalog(harness, agent, files);
  const state = await harness.documentState(catalog, context);
  if (!state?.value) {
    throw new Error("Conversation catalog is unavailable");
  }

  const chats = () => state.value?.chats ?? [];
  const find = (id: string) => chats().find((chat) => String(chat.id) === id);
  const has = (id: string) => find(id) !== undefined;
  const visibleTo = (person: string) =>
    chats().filter((chat) => chat.shared || creatorOf(chat) === person);

  function can(person: string, right: Right, id: string) {
    const chat = find(id);
    if (!chat) return false;
    if (creatorOf(chat) === person) return true;
    return chat.shared === true && (right === "chat" || (right === "remove" && person === ownerId));
  }

  function audience(id: string) {
    const chat = find(id);
    if (!chat) return [];
    return chat.shared
      ? people.all().map((person) => person.id)
      : [
          creatorOf(chat),
        ];
  }

  function alerted(id: string, mentioned: string[] = []) {
    const silent = find(id)?.silent ?? [];
    return audience(id).filter((person) => !silent.includes(person) || mentioned.includes(person));
  }

  function peers(id: string) {
    const chat = find(id);
    if (!chat || chat.shared) return [];
    return chats().filter(
      (other) => other !== chat && !other.shared && creatorOf(other) === creatorOf(chat),
    );
  }

  function peer(id: string, target: string) {
    return peers(id).find((other) => String(other.id) === target);
  }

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
    await offerTools(tx, chat);
  }

  async function changeSharing(tx: Tx, chat: Chat, shared: boolean) {
    if (Boolean(chat.shared) === shared) return;

    const id = chat.id as ConversationId;
    const state = await tx.doc(messageState, id);
    if ((await busy(tx, id, true)) || state.helpers || state.waiting?.length)
      throw new HttpError(
        409,
        "conversation_busy",
        "Wait until the agent has finished before changing who can see it",
      );

    delete chat.silent;
    delete state.others;
    if (shared) {
      chat.shared = true;
      const latest = await latestEntry(tx, id);
      for (const person of people.all())
        if (person.id !== creatorOf(chat)) catchUp(state, chat, person.id, latest);
    } else delete chat.shared;
    await offerTools(tx, chat);
  }

  function catchUp(state: MessageState, chat: Chat, person: string, latest: number) {
    changePersonal(state, creatorOf(chat), person, (own) => {
      own.readThrough = latest;
    });
  }

  function changeSettings(id: string, change: SettingsChange, options: ModelChoice[]) {
    return harness.commit(async (tx) => {
      const chat = (await tx.doc(catalog)).chats.find((item) => String(item.id) === id);
      if (!chat) throw new HttpError(404, "not_found", "Conversation was not found");

      await changeChat(tx, chat, change);
      if (change.shared !== undefined) await changeSharing(tx, chat, change.shared);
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
      shared: chat.shared === true,
      creator: creatorOf(chat),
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

  async function newChat(
    tx: Tx,
    key: string,
    title: string,
    internet: boolean,
    creator: string,
  ): Promise<Chat> {
    const conversation = await tx.createConversation({
      ownership: {
        kind: "ownerless",
      },
    });
    const chat: Chat = {
      id: conversation.id,
      cacheSessionId: randomUUID(),
      key,
      internet,
      title,
      ...(creator !== ownerId && {
        creator,
      }),
    };
    await configure(tx, conversation.id, agent());
    await offerTools(tx, chat);
    (await tx.doc(messageState, conversation.id)).readThrough = 0;
    files.prepare(conversation.id, "new");
    return chat;
  }

  function ownedBy(chats: Chat[], person: string) {
    return chats.filter((chat) => creatorOf(chat) === person);
  }

  async function giveFirstChat(tx: Tx, chats: Chat[], person: string, internet: boolean) {
    if (!ownedBy(chats, person).length)
      chats.push(await newChat(tx, "", "Chief", internet, person));
  }

  function join(person: string) {
    return harness.commit(async (tx) => {
      const { chats } = await tx.doc(catalog);
      await giveFirstChat(tx, chats, person, false);
      for (const chat of chats) {
        if (!chat.shared || creatorOf(chat) === person) continue;
        const id = chat.id as ConversationId;
        const state = await tx.doc(messageState, id);
        if (!state.others?.[person]) catchUp(state, chat, person, await latestEntry(tx, id));
      }
    }, context);
  }

  async function forgetPerson(tx: Tx, chat: Chat, { id, name }: PersonReference) {
    if (!chat.shared) return;
    if (chat.silent) chat.silent = chat.silent.filter((silent) => silent !== id);

    const state = await tx.doc(messageState, chat.id as ConversationId);
    if (creatorOf(chat) !== id) {
      if (state.others) delete state.others[id];
      return;
    }

    const { readThrough = 0, reactions } = personal(state, id, ownerId);
    state.readThrough = readThrough;
    state.reactions = {
      ...reactions,
    };
    if (state.others) delete state.others[ownerId];
    delete chat.creator;
    chat.former = {
      id,
      name,
    };
  }

  function leave(person: PersonReference) {
    return harness.commit(async (tx) => {
      const index = await tx.doc(catalog);
      if (index.pinnedBy) delete index.pinnedBy[person.id];
      for (const chat of index.chats) await forgetPerson(tx, chat, person);
    }, context);
  }

  async function create(person: string, key: string, title: string) {
    const id = await harness.commit(async (tx) => {
      const index = await tx.doc(catalog);
      const existing = index.chats.find((chat) => chat.key === key && creatorOf(chat) === person);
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
        ownedBy(index.chats, person).some(({ internet }) => internet),
        person,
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
      removePins(index, chat.id);
      const creator = creatorOf(chat);
      if (people.find(creator))
        await giveFirstChat(tx, index.chats, creator, chat.internet === true);

      return "removed";
    }, context);
  }

  function pin(person: string, ids: string[]) {
    return harness.commit(async (tx) => {
      const index = await tx.doc(catalog);
      const pinned = ids.flatMap((id) => {
        const chat = can(person, "chat", id)
          ? index.chats.find((item) => String(item.id) === id)
          : undefined;
        return chat
          ? [
              chat.id,
            ]
          : [];
      });
      if (person === ownerId) index.pinned = pinned;
      else {
        index.pinnedBy ??= {};
        index.pinnedBy[person] = pinned;
      }
    }, context);
  }

  function setAlerts(person: string, id: string, enabled: boolean) {
    return harness.commit(async (tx) => {
      const chat = (await tx.doc(catalog)).chats.find((item) => String(item.id) === id);
      if (!chat) return;
      const silent = (chat.silent ?? []).filter((item) => item !== person);
      chat.silent = enabled
        ? silent
        : [
            ...silent,
            person,
          ];
    }, context);
  }

  function pinPosition(person: string, id: number) {
    const { pinned, pinnedBy } = state?.value ?? {};
    const position = (person === ownerId ? pinned : pinnedBy?.[person])?.indexOf(id) ?? -1;
    return position < 0 ? null : position;
  }

  function forgetErased(erased: number[]) {
    return harness.commit(async (tx) => {
      const index = await tx.doc(catalog);
      index.erasing = (index.erasing ?? []).filter((id) => !erased.includes(id));
    }, context);
  }

  const unreadCounts = new Map<
    string,
    {
      latest: EntryId;
      readThrough: number;
      count: number;
    }
  >();

  async function unread(
    chat: Chat,
    person: string,
    conversation: Conversation,
    latest: EntryId | undefined,
  ) {
    const state = await harness.snapshot(messageState, conversation.id, context);
    const readThrough = state ? (personal(state, creatorOf(chat), person).readThrough ?? 0) : 0;
    if (latest === undefined || latest <= readThrough) return 0;

    const key = `${conversation.id}/${person}`;
    const known = unreadCounts.get(key);
    if (known?.latest === latest && known.readThrough === readThrough) return known.count;

    const count = countUnread(
      await unreadEntries(conversation, readThrough, person),
      readThrough,
      person,
    );
    unreadCounts.set(key, {
      latest,
      readThrough,
      count,
    });
    return count;
  }

  async function totalUnread(person: string) {
    const counts = await Promise.all(
      visibleTo(person).map(async (chat) => {
        const conversation = await harness.conversation(chat.id as ConversationId, context);
        const latest = await conversation?.entries({}, 1, undefined, context);
        return conversation ? unread(chat, person, conversation, latest?.items[0]?.id) : 0;
      }),
    );
    return counts.reduce((total, count) => total + count, 0);
  }

  function read(person: string, id: string, through: number) {
    return harness.commit(async (tx) => {
      const chat = (await tx.doc(catalog)).chats.find((item) => String(item.id) === id);
      if (!chat) return false;

      const conversationId = chat.id as ConversationId;
      const latest = Math.min(through, await latestEntry(tx, conversationId));
      changePersonal(await tx.doc(messageState, conversationId), creatorOf(chat), person, (own) => {
        if (latest > (own.readThrough ?? 0)) own.readThrough = latest;
      });
      return true;
    }, context);
  }

  function nameOf({ id, name }: PersonReference) {
    return people.find(id)?.name ?? name;
  }

  function sharing(chat: Chat, person: string, sender: PersonReference | undefined) {
    if (!chat.shared) return {};
    return {
      shared: true as const,
      alerts: !chat.silent?.includes(person),
      canManage: can(person, "manage", String(chat.id)),
      canRemove: can(person, "remove", String(chat.id)),
      ...(sender && {
        sender: sender.id === person ? "You" : nameOf(sender),
      }),
    };
  }

  async function summary(chat: Chat, person: string): Promise<ConversationSummary> {
    const conversation = await harness.conversation(chat.id as ConversationId, context);
    if (!conversation) {
      throw new Error("Missing conversation");
    }

    const live = await harness.snapshot(LiveDoc, conversation.id, context);
    const latest = await conversation.entries({}, 12, undefined, context);
    const messages = latest.items
      .filter(({ kind }) => kind !== privateNote)
      .map((entry) => entry.model?.[0]);
    const last = lastChatEntry(latest.items);
    const message = last?.model?.[0];
    return {
      id: String(chat.id),
      title: chat.title,
      tint: chat.tint ?? null,
      shape: chat.shape ?? defaultShape,
      activity: latest.items[0]?.id ?? conversation.id,
      lastMessage: previewText(message),
      status: live?.run && !isQuietTurn(messages) ? "responding" : "idle",
      unread: await unread(chat, person, conversation, latest.items[0]?.id),
      pinned: pinPosition(person, chat.id),
      ...sharing(chat, person, last && senderOf(last)),
    };
  }

  return {
    chats,
    visibleTo,
    can,
    alerted,
    peers,
    peer,
    join,
    leave,
    setAlerts,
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
