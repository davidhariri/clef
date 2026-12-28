import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import type { ConnectionRequests, SavedConnection } from "../connections/index.ts";
import { logWarning } from "../log/index.ts";
import type { Notifications } from "../notifications/index.ts";
import { searchAccount } from "../web/index.ts";
import { quoted } from "./background-request.ts";
import type { Catalog } from "./catalog.ts";
import { submitNote } from "./idle-input.ts";
import { messageState } from "./message-state.ts";
import { connectedKey } from "./private-input.ts";
import { connectedPrefix } from "./snapshot.ts";

export function resumeConnected(
  harness: Harness,
  catalog: Catalog,
  push: Notifications,
): ConnectionRequests["resume"] {
  async function resume(id: string, { name, url }: SavedConnection) {
    const conversation = await catalog.forInput(id);
    if (!conversation) return;

    const submission = await submitNote(harness, conversation, connectedKey, () =>
      [
        connectedPrefix,
        `The user tapped the button on your connection card, and ${quoted(name)} is ready to use.`,
        url === searchAccount.url
          ? "Your web searches now use this account. Continue with what the user asked for in this chat, and search with codemode again."
          : "Continue with what the user asked for in this chat, and use it for that.",
        "Do not greet, and do not explain the connection. If there is nothing left to do, say in one short sentence what you can do with it now.",
      ].join("\n"),
    );
    const state = await harness.snapshot(messageState, conversation.id, BACKGROUND_CONTEXT);
    const installation = state?.device?.installation;
    if (submission && installation) push.watch(submission, installation);
  }

  return (id, connection) => {
    void resume(id, connection).catch((error: unknown) => {
      if (catalog.has(id)) logWarning("Could not continue after connecting", error);
    });
  };
}
