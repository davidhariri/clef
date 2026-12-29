import type { Directory, Person, Right, Viewer } from "../people/index.ts";
import type { fileContent } from "./attachments.ts";
import type { Catalog, ConversationSummary, SettingsChange } from "./catalog.ts";
import type { installImageGeneration } from "./image-generation.ts";
import type { Selection } from "./mentions.ts";
import type { RoutineManager } from "./routines.ts";
import type { ConversationSnapshot, NerdMode } from "./snapshot.ts";

export type MessageInput = {
  text: string;
  utcOffsetMinutes: number;
  timeZone?: string;
  installation?: string;
  files: ReturnType<typeof fileContent>;
  replyTo?: string;
  selection?: Selection;
};

type StoredFile = {
  bytes: Buffer;
  type: string;
};

type Work = {
  attachment(id: string, entry: number, index: number): Promise<StoredFile | undefined>;
  picture(id: string, entry: number, link?: number): Promise<StoredFile | undefined>;
  icon(id: string, entry: number, host: string): Promise<StoredFile | undefined>;
  greet(id: string, utcOffsetMinutes: number): Promise<boolean>;
  stop(id: string): Promise<boolean>;
  generateImage: ReturnType<typeof installImageGeneration>;
};

export type ConversationWork = Work & {
  catalog: Catalog;
  people: Directory;
  separates: boolean;
  routines: Pick<RoutineManager, "list">;
  settings(id: string, change?: SettingsChange): ReturnType<Catalog["settings"]>;
  share(id: string, shared: boolean): Promise<void>;
  remove: Catalog["remove"];
  rename(id: string, title: string): Promise<void>;
  get(person: Person, id: string, nerd: NerdMode): Promise<ConversationSnapshot | undefined>;
  send(
    person: Person,
    id: string,
    input: MessageInput,
    requestId: string,
  ): Promise<string | undefined>;
  react(
    person: Person,
    id: string,
    entryId: string,
    reaction: string | null,
    installation?: string,
  ): Promise<void>;
  subscribe(
    person: Person,
    id: string,
    nerd: NerdMode,
    listener: (snapshot: ConversationSnapshot) => void | Promise<void>,
    onRemoved: () => void,
  ): Promise<(() => void) | undefined>;
};

type Personally<Method> = Method extends (person: Person, ...rest: infer Rest) => infer Result
  ? (...rest: Rest) => Result
  : never;

type PersonalSettings = Omit<Awaited<ReturnType<Catalog["settings"]>>, "creator"> & {
  creator: Pick<Person, "id" | "name">;
  canManage: boolean;
  canRemove: boolean;
  canShare: boolean;
  alerts: boolean;
};

export type PersonalConversations = Work & {
  routines: Pick<RoutineManager, "list">;
  create(key: string, title: string): Promise<ConversationSummary | undefined>;
  pin(ids: string[]): Promise<void>;
  read(id: string, through: number): Promise<boolean>;
  remove: Catalog["remove"];
  settings(
    id: string,
    change?: SettingsChange & {
      alerts?: boolean;
    },
  ): Promise<PersonalSettings>;
  rename(id: string, title: string): Promise<ConversationSummary | undefined>;
  get: Personally<ConversationWork["get"]>;
  has(id: string): boolean;
  list(): Promise<ConversationSummary[]>;
  send: Personally<ConversationWork["send"]>;
  react: Personally<ConversationWork["react"]>;
  subscribe: Personally<ConversationWork["subscribe"]>;
};

export function personalConversations(
  viewer: Viewer,
  work: ConversationWork,
): PersonalConversations {
  const { catalog, people } = work;
  const { person } = viewer;
  const has = (id: string) => viewer.can("chat", id);

  function allowed<Rest extends unknown[], Result>(
    right: Right,
    method: (id: string, ...rest: Rest) => Promise<Result>,
  ) {
    return async (id: string, ...rest: Rest) => {
      viewer.require(right, id);
      return method(id, ...rest);
    };
  }

  function summary(id: string) {
    const chat = has(id) ? catalog.find(id) : undefined;
    return chat && catalog.summary(chat, person.id);
  }

  async function settings(id: string): Promise<PersonalSettings> {
    const { creator, ...current } = await work.settings(id);
    return {
      ...current,
      creator: {
        id: creator,
        name: people.find(creator)?.name ?? "",
      },
      canManage: viewer.can("manage", id),
      canRemove: viewer.can("remove", id),
      canShare: work.separates && people.all().length > 1,
      alerts: !catalog.find(id)?.silent?.includes(person.id),
    };
  }

  return {
    routines: {
      list: async (id, change) => {
        viewer.require(change ? "manage" : "chat", id);
        return work.routines.list(id, change);
      },
    },
    generateImage: allowed("manage", work.generateImage),
    attachment: allowed("chat", work.attachment),
    picture: allowed("chat", work.picture),
    icon: allowed("chat", work.icon),
    greet: allowed("chat", work.greet),
    stop: allowed("chat", work.stop),
    remove: allowed("remove", work.remove),
    send: allowed("chat", (id, input, requestId) => work.send(person, id, input, requestId)),
    react: allowed("chat", (id, entry, reaction, installation) =>
      work.react(person, id, entry, reaction, installation),
    ),
    read: allowed("chat", (id, through: number) => catalog.read(person.id, id, through)),
    pin: (ids) => catalog.pin(person.id, ids),
    rename: allowed("manage", async (id, title: string) => {
      await work.rename(id, title);
      return summary(id);
    }),
    async create(key, title) {
      const chat = await catalog.create(person.id, key, title);
      return chat && catalog.summary(chat, person.id);
    },
    has,
    list: () =>
      Promise.all(catalog.visibleTo(person.id).map((chat) => catalog.summary(chat, person.id))),
    async get(id, nerd) {
      return has(id) ? work.get(person, id, nerd) : undefined;
    },
    async subscribe(id, ...rest) {
      return has(id) ? work.subscribe(person, id, ...rest) : undefined;
    },
    async settings(id, change = {}) {
      const { alerts, shared, ...changes } = change;
      const managed = Object.keys(changes).length > 0 || shared === true;
      viewer.require(managed ? "manage" : shared === false ? "remove" : "chat", id);
      if (shared !== undefined) await work.share(id, shared);
      if (Object.keys(changes).length) await work.settings(id, changes);
      if (alerts !== undefined) await catalog.setAlerts(person.id, id, alerts);
      viewer.require("chat", id);
      return settings(id);
    },
  };
}
