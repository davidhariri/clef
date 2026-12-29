import {
  type ConversationOptions,
  openConversations,
} from "../../../../apps/server/src/conversations/index.ts";
import { ownerId, peopleStore, viewer } from "../../../../apps/server/src/people/index.ts";

export async function openOwnerConversations(options: Omit<ConversationOptions, "people">) {
  const people = peopleStore(options.dataDirectory);
  const person = people.find(ownerId);
  if (!person) throw new Error("Missing owner");

  const conversations = await openConversations({
    ...options,
    people,
  });
  return {
    ...conversations,
    ...conversations.as(
      viewer(
        {
          person,
        },
        conversations.can,
      ),
    ),
    close: () => conversations.close().finally(people.close),
  };
}

export type OwnerConversations = Awaited<ReturnType<typeof openOwnerConversations>>;
