import { randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import type { ConnectionRequests } from "../connections/index.ts";
import { logWarning } from "../log/index.ts";
import type { Notifications } from "../notifications/index.ts";
import { quoted } from "./background-request.ts";
import type { Catalog } from "./catalog.ts";
import { submitWhenIdle } from "./idle-input.ts";
import { messageState } from "./message-state.ts";
import { connectedKey } from "./private-input.ts";
import { connectedPrefix } from "./snapshot.ts";

export function resumeConnected(
  harness: Harness,
  catalog: Catalog,
  push: Notifications,
): ConnectionRequests["resume"] {
  async function resume(id: string, name: string) {
    const conversation = await catalog.forInput(id);
    if (!conversation) return;

    const submission = await submitWhenIdle(
      harness,
      conversation,
      () =>
        conversation.submit(
          {
            type: "input",
            requestId: connectedKey + randomUUID(),
            whenBusy: "reject",
            content: [
              connectedPrefix,
              `The user tapped the button on your connection card, and ${quoted(name)} is ready to use.`,
              "Continue with what the user asked for in this chat, and use it for that. Do not greet, and do not explain the connection. If there is nothing left to do, say in one short sentence what you can do with it now.",
            ].join("\n"),
          },
          BACKGROUND_CONTEXT,
        ),
      BACKGROUND_CONTEXT,
    );
    const state = await harness.snapshot(messageState, conversation.id, BACKGROUND_CONTEXT);
    const installation = state?.device?.installation;
    if (installation) push.watch(submission, installation);
  }

  return (id, { name }) => {
    void resume(id, name).catch((error: unknown) => {
      if (catalog.has(id)) logWarning("Could not continue after connecting", error);
    });
  };
}
