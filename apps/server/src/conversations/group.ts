import { defineEntry, type EntryRecord, UserEntry } from "@earendil-works/pi-durable";
import type { Directory, Person } from "../people/index.ts";
import type { MessageState } from "./message-state.ts";
import { personal } from "./message-state.ts";
import type { ConversationMessage } from "./snapshot.ts";

export type PersonReference = Pick<Person, "id" | "name">;

export type GroupMessage = {
  from: PersonReference;
  mentions?: PersonReference[];
};

export type GroupReaction = {
  emoji: string;
  person?: PersonReference;
};

export type Group = {
  you: string;
  people: PersonReference[];
};

export const groupEntry = defineEntry<GroupMessage>("clef.group-message");

export function isFromPerson(entry: EntryRecord) {
  return UserEntry.is(entry) || groupEntry.is(entry);
}

export function senderOf(entry: EntryRecord) {
  return groupEntry.is(entry) ? entry.data.from : undefined;
}

export function groupOf(people: Directory, you: string): Group {
  return {
    you,
    people: people.members().map(({ id, name }) => ({
      id,
      name,
    })),
  };
}

export function groupRows(
  rows: ConversationMessage[],
  { you, people }: Group,
  creator: string,
  former: PersonReference | undefined,
  state: MessageState,
) {
  const names = new Map(
    people.map(({ id, name }) => [
      id,
      name,
    ]),
  );
  const reactions = people.map((person) => ({
    person,
    chosen: personal(state, creator, person.id).reactions,
  }));

  return rows.map((row): ConversationMessage => {
    if (row.role !== "user" && row.role !== "assistant") return row;

    const { reaction: byAgent, ...rest } = row;
    const own = personal(state, creator, you).reactions[row.id];
    const all: GroupReaction[] = [
      ...(byAgent
        ? [
            {
              emoji: byAgent,
            },
          ]
        : []),
      ...reactions.flatMap(({ person, chosen }) => {
        const emoji = chosen[row.id];
        return emoji
          ? {
              emoji,
              person,
            }
          : [];
      }),
    ];
    const shown = {
      ...rest,
      ...(own && {
        reaction: own,
      }),
      ...(all.length && {
        reactions: all,
      }),
    };
    if (shown.role !== "user") return shown;

    const { delivery: _, from, ...message } = shown;
    const sender = from ?? former;
    const id = sender?.id ?? creator;
    if (id === you) return message;
    return {
      ...message,
      from: {
        id,
        name: names.get(id) ?? sender?.name ?? "Someone",
      },
    };
  });
}
