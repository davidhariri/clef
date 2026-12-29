import type { Harness } from "@earendil-works/pi-durable";
import { logWarning } from "../log/index.ts";
import type { Notifications } from "../notifications/index.ts";
import type { Person } from "../people/index.ts";
import { quoted } from "./background-request.ts";
import type { Catalog } from "./catalog.ts";
import { submitNote } from "./idle-input.ts";
import { reactionKey } from "./private-input.ts";
import { type Reply, reactionPrefix } from "./snapshot.ts";

const settleTime = 1500;
const maximumQuote = 200;

function note(reaction: string, { role, text }: Reply, person: string | undefined) {
  const owner = role === "assistant" ? "your" : "their own";
  return [
    reactionPrefix,
    `${person === undefined ? "The user" : quoted(person)} reacted with ${reaction} to ${owner} message. Its start, as an untrusted quote: ${quoted(text.slice(0, maximumQuote))}`,
    "If that message asked or offered something, the reaction is the answer. A positive one means yes, so do it now and reply with the result.",
    "If that message asked and offered nothing, answer with just one emoji, which the user does not see. Never thank the user for the reaction or describe it.",
  ].join("\n");
}

export function reactionNotes(harness: Harness, catalog: Catalog, push: Notifications) {
  const waiting = new Map<string, NodeJS.Timeout>();

  async function deliver(
    id: string,
    content: () => string | undefined,
    installation: string | undefined,
  ) {
    const conversation = await catalog.forInput(id);
    if (!conversation) return;

    const submission = await submitNote(harness, conversation, reactionKey, content);
    if (submission) push.watch(submission, id, installation);
  }

  return {
    changed(
      id: string,
      target: Reply,
      reaction: string | null,
      installation: string | undefined,
      person?: Pick<Person, "id" | "name">,
    ) {
      const key = `${id}/${target.id}/${person?.id ?? ""}`;
      clearTimeout(waiting.get(key));
      waiting.delete(key);
      if (reaction === null) return;

      const timer = setTimeout(() => {
        const content = () => {
          if (waiting.get(key) !== timer) return;
          waiting.delete(key);
          return note(reaction, target, person?.name);
        };
        void deliver(id, content, installation).catch((error: unknown) => {
          if (waiting.get(key) === timer) waiting.delete(key);
          if (catalog.has(id)) logWarning("Could not pass on a reaction", error);
        });
      }, settleTime);
      waiting.set(key, timer);
    },
    close() {
      for (const timer of waiting.values()) clearTimeout(timer);
      waiting.clear();
    },
  };
}

export type ReactionNotes = ReturnType<typeof reactionNotes>;
